import {
  BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource, Output,
  type InputAudioTrack, type InputVideoTrack,
} from 'mediabunny';
import { createFormat, openVideo } from './video-fast';
import { AudioSplicer, startsIndependently, type CopySpec } from './video-copy-plan';
import type { VideoRunResult } from './video-runner';

export interface CopyRequest {
  /** 規格已經確認相同，見 `describeCopyProblem`。 */
  files: readonly File[];
  extension: CopySpec['extension'];
  keepAudio: boolean;
  onProgress: (percent: number) => void;
  registerAbort: (stop: () => void) => void;
}

const VIDEO_CODECS = { mp4: ['avc', 'hevc', 'vp9', 'av1'], webm: ['vp8', 'vp9', 'av1'] };
const AUDIO_CODECS = { mp4: ['aac', 'mp3', 'opus'], webm: ['opus', 'vorbis'] };

/** 聲音比畫面短超過這麼多，接起來會有空隙，有些播放器會因此讓聲音越來越早。 */
const MAX_AUDIO_GAP_SEC = 0.1;

const toBytes = (source: AllowSharedBufferSource) =>
  (ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source));

/** 解碼設定完全相同時，得到的文字也相同。 */
const fingerprint = (config: VideoDecoderConfig | AudioDecoderConfig, ...rest: unknown[]) =>
  JSON.stringify([{ ...config, description: config.description && [...toBytes(config.description)] }, ...rest]);

/** 這部影片的影像要符合什麼規格才能直接接；不能接時回傳 null。 */
export async function readCopySpec(file: File): Promise<CopySpec | null> {
  const input = openVideo(file);
  try {
    const [format, video, audio] = await Promise.all([input.getFormat(), input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack()]);
    if (!video) return null;
    const extension = ['MP4', 'QuickTime File Format'].includes(format.name) || ['avc', 'hevc'].includes(video.codec ?? '') ? 'mp4' : 'webm';
    const spec = await readVideoSpec(video, extension);
    if (!spec) return null;
    return { extension, video: spec, audio: audio && await readAudioSpec(audio, video, extension) };
  } finally {
    input.dispose();
  }
}

async function readVideoSpec(track: InputVideoTrack, extension: CopySpec['extension']): Promise<string | null> {
  const [codec, config] = await Promise.all([track.getCodec(), track.getDecoderConfig()]);
  if (!codec || !config || !VIDEO_CODECS[extension].includes(codec)) return null;
  const first = await new EncodedPacketSink(track).getFirstPacket({ verifyKeyPackets: true });
  // 時間在 0 以前的是在別的軟體剪掉、但還留在檔案裡的畫面。
  if (!first || first.type !== 'key' || first.timestamp < -0.001) return null;
  if (codec === 'avc' || codec === 'hevc') {
    if (!config.description || !startsIndependently(codec, toBytes(config.description), first.data)) return null;
  }
  return fingerprint(config, ...await Promise.all([track.getTransformationMatrix(), track.getPixelAspectRatio(), track.getColorSpace()]));
}

async function readAudioSpec(track: InputAudioTrack, video: InputVideoTrack, extension: CopySpec['extension']): Promise<string | null> {
  const [codec, config, canDecode] = await Promise.all([track.getCodec(), track.getDecoderConfig(), track.canDecode()]);
  if (!codec || !config || !canDecode || !AUDIO_CODECS[extension].includes(codec)) return null;
  const [start, end, videoStart, videoEnd] = await Promise.all([
    track.getFirstTimestamp(), track.computeDuration(), video.getFirstTimestamp(), video.computeDuration(),
  ]);
  if (start - videoStart > MAX_AUDIO_GAP_SEC || videoEnd - end > MAX_AUDIO_GAP_SEC) return null;
  return fingerprint(config);
}

/** 規格相同的影片不解碼，把壓縮好的資料依序接起來，畫質不變。取消時回傳 null。 */
export async function joinVideos(req: CopyRequest): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  const inputs = req.files.map(openVideo);
  let output: Output | null = null;
  let stopped = false;
  let cancelled = false;
  req.registerAbort(() => {
    cancelled = stopped = true;
    void output?.cancel().catch(() => undefined);
  });

  try {
    const { extension } = req;
    const clips = await Promise.all(inputs.map(async (input) => {
      const [video, audio] = await Promise.all([input.getPrimaryVideoTrack(), req.keepAudio ? input.getPrimaryAudioTrack() : null]);
      const tracks = audio ? [video!, audio] : [video!];
      const start = Math.max(0, await input.getFirstTimestamp(tracks));
      const ends = await Promise.all(tracks.map((track) => track.computeDuration()));
      return { video: video!, audio, start, length: Math.max(...ends) - start };
    }));
    const total = clips.reduce((sum, { length }) => sum + length, 0);
    const [first] = clips;
    const videoMeta = { decoderConfig: (await first!.video.getDecoderConfig())! };
    const audioMeta = first!.audio && { decoderConfig: (await first!.audio.getDecoderConfig())! };

    const target = new BufferTarget();
    output = new Output({ format: createFormat(extension), target });
    const videoSource = new EncodedVideoPacketSource((await first!.video.getCodec())!);
    output.addVideoTrack(videoSource, { transformationMatrix: await first!.video.getTransformationMatrix() });
    const audioSource = first!.audio && new EncodedAudioPacketSource((await first!.audio.getCodec())!);
    if (audioSource) output.addAudioTrack(audioSource);
    if (stopped) return null;
    await output.start();

    const splicer = new AudioSplicer();
    let offset = 0;
    for (const { video, audio, start, length } of clips) {
      const clipOffset = offset;
      const addVideo = async () => {
        let isFirst = true;
        for await (const packet of new EncodedPacketSink(video).packets(undefined, undefined, { verifyKeyPackets: true })) {
          if (stopped) return;
          // 每部的第一格從接合處開始。
          const at = isFirst ? 0 : packet.timestamp - start;
          await videoSource.add(packet.clone({ timestamp: clipOffset + at, sideData: {} }), videoMeta);
          isFirst = false;
          if (!stopped) req.onProgress(Math.min(99, Math.round(((clipOffset + at) / total) * 100)));
        }
      };
      const addAudio = async () => {
        if (!audio || !audioSource) return;
        splicer.begin();
        for await (const packet of new EncodedPacketSink(audio).packets()) {
          if (stopped) return;
          const timestamp = splicer.place(clipOffset + packet.timestamp - start, packet.duration);
          if (timestamp !== null) await audioSource.add(packet.clone({ timestamp }), audioMeta!);
        }
      };
      // 畫面與聲音同時進行；一邊失敗時讓另一邊也停下來，再回報原因。
      const stopOnError = (error: unknown) => {
        stopped = true;
        throw error;
      };
      const results = await Promise.allSettled([addVideo().catch(stopOnError), addAudio().catch(stopOnError)]);
      if (cancelled) return null;
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
      offset += length;
    }

    videoSource.close();
    audioSource?.close();
    await output.finalize();
    if (cancelled || !target.buffer) return null;
    req.onProgress(100);

    const mimeType = `video/${extension}`;
    const blob = new Blob([target.buffer], { type: mimeType });
    return {
      blob,
      url: URL.createObjectURL(blob),
      fileName: `${req.files[0]!.name.replace(/\.[^.]+$/, '') || 'video'}-merged.${extension}`,
      byteLength: blob.size,
      mimeType,
      durationMs: Math.max(1, Math.round(performance.now() - startTime)),
      outputWidth: await first!.video.getDisplayWidth(),
      outputHeight: await first!.video.getDisplayHeight(),
    };
  } catch (error) {
    if (cancelled) return null;
    await output?.cancel().catch(() => undefined);
    throw error;
  } finally {
    for (const input of inputs) input.dispose();
  }
}
