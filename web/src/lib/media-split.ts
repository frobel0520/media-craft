import {
  ADTS, AdtsOutputFormat, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource, FLAC, FlacOutputFormat,
  Input, MATROSKA, MkvOutputFormat, MovOutputFormat, MP3, Mp3OutputFormat, MP4, Mp4OutputFormat, OGG, OggOutputFormat, Output, QTFF, WAVE,
  WavOutputFormat, WEBM, WebMOutputFormat, type InputAudioTrack, type InputVideoTrack, type OutputFormat,
} from 'mediabunny';
import { lastAtMost, partName, type SplitPart, type SplitPoints } from './media-split-plan';
import { AudioSplicer, startsIndependently } from './video-copy-plan';

type Container = 'mp4' | 'mov' | 'webm' | 'mkv' | 'm4a' | 'mp3' | 'wav' | 'ogg' | 'flac' | 'aac';

export interface SplitSource {
  container: Container;
  /** 檔案裡第一格或第一段聲音的時間；`points` 從這裡算起。 */
  startSec: number;
  points: SplitPoints;
  /** 沒有聲音的影片是 false。 */
  hasAudio: boolean;
  /** 不能直接切、一定要重新壓縮的原因；可以直接切時是空字串。 */
  problem: string;
}

export interface SplitRequest {
  file: File;
  kind: 'video' | 'audio';
  container: Container;
  parts: readonly SplitPart[];
  onPart: (file: File, index: number) => void;
  /** 0–100。 */
  onProgress: (percent: number) => void;
  signal: AbortSignal;
}

const FORMATS: Record<Container, { mimeType: string; create: () => OutputFormat }> = {
  mp4: { mimeType: 'video/mp4', create: () => new Mp4OutputFormat({ fastStart: 'in-memory' }) },
  mov: { mimeType: 'video/quicktime', create: () => new MovOutputFormat({ fastStart: 'in-memory' }) },
  webm: { mimeType: 'video/webm', create: () => new WebMOutputFormat() },
  mkv: { mimeType: 'video/x-matroska', create: () => new MkvOutputFormat() },
  m4a: { mimeType: 'audio/mp4', create: () => new Mp4OutputFormat({ fastStart: 'in-memory' }) },
  mp3: { mimeType: 'audio/mpeg', create: () => new Mp3OutputFormat() },
  wav: { mimeType: 'audio/wav', create: () => new WavOutputFormat() },
  ogg: { mimeType: 'audio/ogg', create: () => new OggOutputFormat() },
  flac: { mimeType: 'audio/flac', create: () => new FlacOutputFormat() },
  aac: { mimeType: 'audio/aac', create: () => new AdtsOutputFormat() },
};

/** 各種檔案記錄一段資料的位置要用掉的大小，寧可多算，切出來才不會超過上限。 */
const OVERHEAD: Record<Container, { video: number; audio: number }> = {
  mp4: { video: 28, audio: 10 }, mov: { video: 28, audio: 10 }, m4a: { video: 0, audio: 10 },
  webm: { video: 16, audio: 16 }, mkv: { video: 16, audio: 16 }, ogg: { video: 0, audio: 4 },
  mp3: { video: 0, audio: 0 }, wav: { video: 0, audio: 0 }, flac: { video: 0, audio: 0 }, aac: { video: 0, audio: 7 },
};
/** 檔頭與描述資料，每一段都要有一份。 */
export const PART_HEADER_BYTES = 6000;

const openMedia = (file: File) => new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM, MATROSKA, MP3, WAVE, OGG, ADTS, FLAC] });

const toBytes = (source: AllowSharedBufferSource) =>
  (ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source));

/** 維持原本的格式；MOV 與 MKV 的內容放得進 MP4 時改用 MP4，比較多地方能播放。 */
async function pickContainer(input: Input, video: InputVideoTrack | null, audio: InputAudioTrack | null): Promise<Container> {
  const [format, videoCodec, audioCodec] = await Promise.all([input.getFormat(), video?.getCodec(), audio?.getCodec()]);
  if (video && !videoCodec) throw new Error('認不得這部影片的影像格式，不能直接切');
  if (audio && !audioCodec) throw new Error(video ? '認不得這部影片的聲音格式，不能直接切' : '認不得這段音訊的格式，請先用「剪輯音訊」轉成 M4A');
  const { name } = format;
  if (video) {
    if (name === 'WebM') return 'webm';
    if (audioCodec === undefined || ['aac', 'mp3', 'opus'].includes(audioCodec!)) return videoCodec === 'vp8' || videoCodec === 'prores' ? (name === 'Matroska' ? 'mkv' : 'mov') : 'mp4';
    return name === 'Matroska' ? 'mkv' : 'mov';
  }
  if (name === 'MP3') return 'mp3';
  if (name === 'WAVE') return 'wav';
  if (name === 'FLAC') return 'flac';
  if (name === 'ADTS') return 'aac';
  if (audioCodec === 'opus' || audioCodec === 'vorbis') return 'ogg';
  if (audioCodec === 'mp3') return 'mp3';
  if (audioCodec === 'flac') return 'flac';
  if (audioCodec === 'aac') return 'm4a';
  throw new Error('這種音訊不能直接切，請先用「剪輯音訊」轉成 M4A 或 WAV');
}

const readTracks = async (input: Input, kind: SplitRequest['kind']) => {
  const [video, audio] = await Promise.all([kind === 'video' ? input.getPrimaryVideoTrack() : null, input.getPrimaryAudioTrack()]);
  if (kind === 'video' && !video) throw new Error('這個檔案沒有影像，請改用「音訊切成好幾段」');
  if (kind === 'audio' && !audio) throw new Error('這個檔案沒有聲音');
  const tracks = [video, audio].filter((track) => track !== null);
  const start = Math.max(0, await input.getFirstTimestamp(tracks));
  return { video, audio, tracks, start };
};

/** 完整畫面分成兩種，有一種還會用到前一段的內容，不能當作開頭。抽幾個確認。 */
async function hasUsableKeyFrames(video: InputVideoTrack, times: readonly number[]): Promise<boolean> {
  const [codec, config] = await Promise.all([video.getCodec(), video.getDecoderConfig()]);
  if (codec !== 'avc' && codec !== 'hevc') return true;
  if (!config?.description) return false;
  const sink = new EncodedPacketSink(video);
  const picked = new Set([1, 2, Math.floor(times.length / 2), times.length - 1].filter((index) => index > 0 && index < times.length));
  for (const index of picked) {
    const packet = await sink.getKeyPacket(times[index]!);
    if (packet && !startsIndependently(codec, toBytes(config.description), packet.data)) return false;
  }
  return true;
}

/** 讀出可以分開的地方。只讀位置，不解碼。 */
export async function readSplitSource(file: File, kind: SplitRequest['kind'], signal: AbortSignal): Promise<SplitSource> {
  const input = openMedia(file);
  try {
    const { video, audio, tracks, start } = await readTracks(input, kind);
    const container = await pickContainer(input, video, audio);
    const overhead = OVERHEAD[container];
    const audioTimes: number[] = [];
    const audioBytes: number[] = [];
    let audioTotal = 0;
    const readAudio = async () => {
      if (!audio) return;
      for await (const packet of new EncodedPacketSink(audio).packets(undefined, undefined, { metadataOnly: true })) {
        signal.throwIfAborted();
        audioTimes.push(packet.timestamp - start);
        audioBytes.push(audioTotal);
        audioTotal += packet.byteLength + overhead.audio;
      }
    };
    const times: number[] = [];
    const bytes: number[] = [];
    let videoTotal = 0;
    const readVideo = async () => {
      if (!video) return;
      for await (const packet of new EncodedPacketSink(video).packets(undefined, undefined, { metadataOnly: true })) {
        signal.throwIfAborted();
        if (packet.type === 'key') {
          times.push(packet.timestamp - start);
          bytes.push(videoTotal);
        }
        videoTotal += packet.byteLength + overhead.video;
      }
    };
    await Promise.all([readAudio(), readVideo()]);
    const durationSec = Math.max(...await Promise.all(tracks.map((track) => track.computeDuration()))) - start;
    let problem = '';
    if (video) {
      if (times.length < 2) problem = '這部影片只能從頭開始播放';
      else if (!await hasUsableKeyFrames(video, times.map((time) => time + start))) problem = '這部影片每一段都要靠前面的畫面才能播放';
      for (const [index, time] of times.entries()) bytes[index]! += index === 0 ? 0 : audioBytes[Math.max(0, lastAtMost(audioTimes, time))] ?? 0;
    }
    const points = video ? { times, bytes } : { times: audioTimes, bytes: audioBytes };
    // 第一段一定從檔案開頭開始。
    return { container, startSec: start, hasAudio: audio !== null, problem, points: { ...points, times: [0, ...points.times.slice(1)], durationSec, totalBytes: videoTotal + audioTotal } };
  } finally {
    input.dispose();
  }
}

/** 不解碼，把壓縮好的資料照範圍分別存成檔案，品質不變。每做好一段就交出去；取消時丟出 AbortError。 */
export async function splitMedia({ file, kind, container, parts, onPart, onProgress, signal }: SplitRequest): Promise<void> {
  const input = openMedia(file);
  let output: Output | null = null;
  const stop = () => {
    void output?.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', stop);
  try {
    const { video, audio, start } = await readTracks(input, kind);
    const total = parts.at(-1)!.endSec;
    const { mimeType, create } = FORMATS[container];
    const videoSink = video && new EncodedPacketSink(video);
    const audioSink = audio && new EncodedPacketSink(audio);
    const [videoCodec, videoConfig, transformationMatrix, audioCodec, audioConfig] = await Promise.all([
      video?.getCodec(), video?.getDecoderConfig(), video?.getTransformationMatrix(), audio?.getCodec(), audio?.getDecoderConfig(),
    ]);
    for (const [index, { startSec, endSec, title }] of parts.entries()) {
      signal.throwIfAborted();
      const from = start + startSec;
      const isLast = index === parts.length - 1;
      const target = new BufferTarget();
      output = new Output({ format: create(), target });
      const videoSource = video && new EncodedVideoPacketSource(videoCodec!);
      const audioSource = audio && new EncodedAudioPacketSource(audioCodec!);
      if (videoSource) output.addVideoTrack(videoSource, { transformationMatrix });
      if (audioSource) output.addAudioTrack(audioSource);
      await output.start();

      const addVideo = async () => {
        if (!videoSource) return;
        const first = index === 0 ? await videoSink!.getFirstPacket() : await videoSink!.getKeyPacket(from + 0.0005);
        const next = isLast ? undefined : await videoSink!.getKeyPacket(start + endSec + 0.0005);
        for await (const packet of videoSink!.packets(first!, next ?? undefined)) {
          signal.throwIfAborted();
          const at = packet.timestamp - from;
          // 有些影片在完整畫面後面放了幾格時間更早的畫面，那些屬於前一段。
          if (at < -0.0005) continue;
          await videoSource.add(packet.clone({ timestamp: Math.max(0, at), sideData: {} }), { decoderConfig: videoConfig! });
          onProgress(Math.min(99, Math.floor(((startSec + at) / total) * 100)));
        }
        videoSource.close();
      };
      const addAudio = async () => {
        if (!audioSource) return;
        const splicer = new AudioSplicer();
        splicer.begin();
        const first = index === 0 ? await audioSink!.getFirstPacket() : await audioSink!.getPacket(from) ?? await audioSink!.getFirstPacket();
        for await (const packet of audioSink!.packets(first!)) {
          signal.throwIfAborted();
          const middle = packet.timestamp + packet.duration / 2 - start;
          // 一小段聲音歸給中間點所在的那一段，兩段之間才不會重複或少掉。
          if (index > 0 && middle < startSec) continue;
          if (!isLast && middle >= endSec) break;
          const timestamp = splicer.place(packet.timestamp - from, packet.duration);
          if (timestamp !== null) await audioSource.add(packet.clone({ timestamp, sideData: {} }), { decoderConfig: audioConfig! });
          if (!video) onProgress(Math.min(99, Math.floor((middle / total) * 100)));
        }
        audioSource.close();
      };
      const results = await Promise.allSettled([addVideo(), addAudio()]);
      signal.throwIfAborted();
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
      await output.finalize();
      signal.throwIfAborted();
      onPart(new File([target.buffer!], partName(file.name, index, parts.length, title, container), { type: mimeType }), index);
    }
    onProgress(100);
  } catch (error) {
    signal.throwIfAborted();
    await output?.cancel().catch(() => undefined);
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
    input.dispose();
  }
}
