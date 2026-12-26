import {
  AudioSampleSource, BufferTarget, canEncodeAudio, canEncodeVideo, EncodedAudioPacketSource, type EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource,
  NullTarget, Output, Quality, VideoSample, VideoSampleSource,
} from 'mediabunny';
import { AudioJoiner, FixedBlocks, type Stereo } from './audio-join';
import { openAudio, readSound } from './audio-merge';
import type { AudioInfo } from './audio-merge-plan';
import { packetFrames } from './audio-packets';
import { packSample } from './audio-sample';
import { AudioVideoPainter, type AudioVideoLook } from './audio-video-draw';
import { AUDIO_VIDEO_FPS as FPS, audioVideoName, BarMeter, LOOP_FRAMES, pickSound, planLoop, type Bars } from './audio-video-plan';
import { MUSIC_RATE } from './music-track';
import { getVideoFormatSpec, type VideoOutputFormatId } from './video-compress';
import { CODECS, createFormat } from './video-fast';
import type { VideoRunResult } from './video-runner';

export interface AudioVideoRequest {
  file: File;
  info: AudioInfo;
  look: AudioVideoLook;
  formatId: VideoOutputFormatId;
  width: number;
  height: number;
  videoBitsPerSecond: number;
  audioBitsPerSecond: number;
  onProgress: (percent: number) => void;
  registerAbort: (stop: () => void) => void;
}

/** 讀出長度與規格。舊版 Safari 不能逐段解碼，但可以直接複製，或一次解開整段。 */
export async function inspectSound(file: File): Promise<AudioInfo> {
  const input = openAudio(file);
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw new Error('檔案裡沒有聲音');
    if (typeof AudioDecoder !== 'undefined' && !(await track.canDecode())) throw new Error('這個瀏覽器不支援它的格式');
    const start = Math.max(0, await track.getFirstTimestamp());
    const [end, sampleRate, channels] = await Promise.all([track.computeDuration(), track.getSampleRate(), track.getNumberOfChannels()]);
    if (!(end > start)) throw new Error('檔案裡沒有聲音');
    return { durationSec: end - start, sampleRate, channels };
  } finally {
    input.dispose();
  }
}

/** 把整段聲音聽過一遍，算出每一格的長條高度。取消時回傳 null。 */
export async function measureBars(file: File, info: AudioInfo, onProgress: (percent: number) => void, signal: AbortSignal): Promise<Bars | null> {
  let meter: BarMeter | null = null;
  const joiner = new AudioJoiner(info.sampleRate);
  joiner.begin(info.durationSec);
  const add = (pieces: Iterable<Stereo>) => {
    for (const piece of pieces) (meter ??= new BarMeter(info.sampleRate)).push(piece);
  };
  for await (const { planes, sampleRate, timestamp } of readSound(file, info)) {
    if (signal.aborted) return null;
    add(joiner.push(planes, sampleRate, timestamp));
    onProgress(Math.min(99, Math.floor((timestamp / info.durationSec) * 100)));
  }
  add(joiner.end());
  return (meter ?? new BarMeter(info.sampleRate)).finish();
}

/** 把聲音配上一張不動的畫面，或加上跟著聲音跳動的長條。取消時回傳 null。 */
export async function buildAudioVideo(req: AudioVideoRequest): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  const { file, info, look, width, height } = req;
  const spec = getVideoFormatSpec(req.formatId);
  const codec = CODECS[req.formatId];
  const quality = new Quality({ bitrate: req.videoBitsPerSecond });
  const frames = Math.max(1, Math.ceil(info.durationSec * FPS - 1e-3));
  const opened: Output[] = [];
  let cancelled = false;
  let stopped = false;
  req.registerAbort(() => {
    cancelled = stopped = true;
    for (const output of opened) void output.cancel().catch(() => undefined);
  });
  if (!(await canEncodeVideo(codec, { width, height, quality }))) throw new Error('這個瀏覽器無法輸出這個尺寸，請改選較小的尺寸或其他格式');

  const input = openAudio(file);
  try {
    const track = (await input.getPrimaryAudioTrack())!;
    const soundQuality = new Quality({ bitrate: req.audioBitsPerSecond });
    const usable = new Map<string, boolean>();
    for (const each of ['aac', 'opus'] as const) {
      usable.set(each, await canEncodeAudio(each, { numberOfChannels: 2, sampleRate: MUSIC_RATE, quality: soundQuality }));
    }
    const sound = pickSound((await track.getCodec()) ?? '', spec.extension as 'mp4' | 'webm', (each) => usable.get(each)!);
    if (!sound) throw new Error('這個瀏覽器無法壓縮聲音，請改用其他瀏覽器');

    const painter = new AudioVideoPainter(look, width, height);
    await painter.prepare();
    if (cancelled) return null;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { alpha: false })!;
    const painted = (frame: number) => {
      painter.draw(context, frame / FPS);
      return new VideoSample(canvas, { timestamp: frame / FPS, duration: 1 / FPS });
    };
    const encoding = { codec, quality, onEncoderConfig: (config: VideoEncoderConfig) => { config.framerate = FPS; } };

    // 不動的畫面壓縮一段就好，和處理聲音各算一半。
    const done = { picture: 0, sound: 0 };
    const share = look.bars ? 0.9 : 0.5;
    const report = (part: keyof typeof done, ratio: number) => {
      done[part] = Math.min(1, ratio);
      if (!stopped) req.onProgress(Math.min(99, Math.floor((done.picture * share + done.sound * (1 - share)) * 100)));
    };

    /** 壓縮一段不動的畫面；第一格是完整的，後面幾乎都是「和前一格一樣」。 */
    const encodeLoop = async () => {
      const packets: EncodedPacket[] = [];
      let meta: EncodedVideoChunkMetadata | undefined;
      const scratch = new Output({ format: createFormat(spec.extension), target: new NullTarget() });
      opened.push(scratch);
      const source = new VideoSampleSource({
        ...encoding, keyFrameInterval: LOOP_FRAMES,
        onEncodedPacket: (packet, details) => {
          packets.push(packet);
          meta ??= details?.decoderConfig && details;
        },
      });
      scratch.addVideoTrack(source);
      await scratch.start();
      const count = Math.min(frames, LOOP_FRAMES);
      painter.draw(context, 0);
      for (let frame = 0; frame < count; frame++) {
        if (stopped) return null;
        const sample = new VideoSample(canvas, { timestamp: frame / FPS, duration: 1 / FPS });
        try {
          await source.add(sample);
        } finally {
          sample.close();
        }
        report('picture', frame / count);
      }
      source.close();
      await scratch.finalize();
      const steps = packets.length === count && packets[0]!.type === 'key' && planLoop(packets.map(({ timestamp }) => Math.round(timestamp * FPS)), frames);
      return meta && steps ? { packets, meta, steps } : null;
    };

    const loop = look.bars ? null : await encodeLoop();
    if (cancelled) return null;

    const target = new BufferTarget();
    const output = new Output({ format: createFormat(spec.extension), target });
    opened.push(output);
    const loopSource = loop && new EncodedVideoPacketSource(codec);
    const frameSource = loop ? null : new VideoSampleSource({ ...encoding, keyFrameInterval: 5 });
    output.addVideoTrack((loopSource ?? frameSource)!, { frameRate: FPS });
    const copied = sound.copy ? new EncodedAudioPacketSource(sound.codec) : null;
    const encoded = copied ? null : new AudioSampleSource({ codec: sound.codec, quality: soundQuality });
    output.addAudioTrack((copied ?? encoded)!);
    await output.start();

    const addPicture = async () => {
      for (const { packet, frame, hold } of loop?.steps ?? []) {
        if (stopped) return;
        await loopSource!.add(loop!.packets[packet]!.clone({ timestamp: frame / FPS, duration: hold / FPS }), loop!.meta);
      }
      for (let frame = 0; !loop && frame < frames; frame++) {
        if (stopped) return;
        const sample = painted(frame);
        try {
          await frameSource!.add(sample);
        } finally {
          sample.close();
        }
        if (frame % FPS === 0) report('picture', frame / frames);
      }
      (loopSource ?? frameSource)!.close();
      report('picture', 1);
    };

    const copySound = async () => {
      const start = Math.max(0, await track.getFirstTimestamp());
      const meta = { decoderConfig: (await track.getDecoderConfig())! };
      for await (const packet of new EncodedPacketSink(track).packets()) {
        if (stopped) return;
        await copied!.add(packet.clone({ timestamp: packet.timestamp - start, sideData: {} }), meta);
        report('sound', (packet.timestamp - start) / info.durationSec);
      }
      copied!.close();
    };

    const encodeSound = async () => {
      const joiner = new AudioJoiner(MUSIC_RATE);
      const blocks = new FixedBlocks(packetFrames(sound.codec as 'aac' | 'opus' | 'mp3', MUSIC_RATE));
      let written = 0;
      const send = async (pieces: Iterable<Stereo>) => {
        for (const piece of pieces) {
          if (stopped) return;
          const sample = packSample(piece, 2, MUSIC_RATE, written);
          written += piece[0].length;
          try {
            await encoded!.add(sample);
          } finally {
            sample.close();
          }
        }
        report('sound', written / MUSIC_RATE / info.durationSec);
      };
      const add = async (pieces: Iterable<Stereo>) => {
        for (const piece of pieces) await send(blocks.push(piece));
      };
      joiner.begin(info.durationSec);
      for await (const { planes, sampleRate, timestamp } of readSound(file, info)) {
        if (stopped) return;
        await add(joiner.push(planes, sampleRate, timestamp));
      }
      await add(joiner.end());
      await send(blocks.end());
      encoded!.close();
    };

    // 畫面與聲音同時進行；一邊失敗時讓另一邊也停下來，再回報原因。
    const stopOnError = (error: unknown) => {
      stopped = true;
      throw error;
    };
    const results = await Promise.allSettled([addPicture().catch(stopOnError), (copied ? copySound() : encodeSound()).catch(stopOnError)]);
    if (cancelled) return null;
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    await output.finalize();
    if (cancelled || !target.buffer) return null;
    req.onProgress(100);

    const blob = new Blob([target.buffer], { type: spec.blobMime });
    return {
      blob, url: URL.createObjectURL(blob), fileName: audioVideoName(file.name, spec.extension), byteLength: blob.size, mimeType: spec.blobMime,
      durationMs: Math.max(1, Math.round(performance.now() - startTime)), outputWidth: width, outputHeight: height,
    };
  } catch (error) {
    if (cancelled) return null;
    for (const output of opened) await output.cancel().catch(() => undefined);
    throw error;
  } finally {
    input.dispose();
  }
}
