import {
  AudioSampleSink, AudioSampleSource, BufferTarget, canEncodeAudio, canEncodeVideo, Output, Quality, VideoSample, VideoSampleSource,
} from 'mediabunny';
import { AudioJoiner, FixedBlocks, type Stereo } from './audio-join';
import { packetFrames } from './audio-packets';
import { packSample, takePlanes } from './audio-sample';
import type { Size } from './crop-box';
import { Limiter } from './music-mix';
import { getVideoFormatSpec, type VideoOutputFormatId } from './video-compress';
import { CODECS, createFormat, openVideo } from './video-fast';
import { FrameReader } from './video-frames';
import { layoutBitrates, layoutFps } from './video-layout-plan';
import { readClip, type OpenClip } from './video-merge';
import type { ClipTrim, MergeQuality } from './video-merge-plan';
import type { VideoRunResult } from './video-runner';

export interface ComposeClip {
  file: File;
  trim: ClipTrim | null;
  /** 0 是不要這部的聲音，1 是照原樣。 */
  volume: number;
  /** 比整部影片短時從頭重複。 */
  loops?: boolean;
}

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** 這一刻的畫面；大小是轉正後的。 */
export interface ComposeFrame extends Size {
  /** 這一格在原本影片的第幾秒；圖片沒有。 */
  seconds?: number;
  /** 現在比這一格的時間晚幾秒；每格的間隔不一樣時，不會剛好是 0。會重複的影片沒有。 */
  late?: number;
  draw: (context: Context, x: number, y: number, width: number, height: number) => void;
}

export interface ComposeRequest {
  clips: readonly ComposeClip[];
  size: Size;
  /** 依每部的長度決定整部多長。 */
  secondsOf: (lengths: readonly number[]) => number;
  /** 畫出第 `at` 秒的畫面；依時間順序，一次一格。 */
  paint: (context: Context, frames: readonly ComposeFrame[], at: number, lengths: readonly number[]) => void | Promise<void>;
  /** 保留透明的地方；只有 WebM 可以。 */
  transparent?: boolean;
  /** 檔名結尾，例如「-combined」。 */
  suffix: string;
  formatId: VideoOutputFormatId;
  quality: MergeQuality;
  onProgress: (percent: number) => void;
  registerAbort: (stop: () => void) => void;
}

/** 依時間拿畫面；要重複的影片播完後從頭再讀一次。 */
class ClipFrames {
  private reader: FrameReader;
  private round = 0;

  constructor(private readonly clip: OpenClip, private readonly loops: boolean) {
    this.reader = new FrameReader(clip);
  }

  start() {
    return this.reader.start();
  }

  async at(seconds: number, tolerance: number) {
    const round = this.loops ? Math.floor((seconds + tolerance) / this.clip.length) : 0;
    if (round > this.round) {
      this.round = round;
      await this.reader.stop();
      this.reader = new FrameReader(this.clip);
      await this.reader.start();
    }
    return this.reader.at(Math.max(0, seconds - round * this.clip.length), tolerance);
  }

  stop() {
    return this.reader.stop();
  }
}

/** 一部影片的聲音，切成一樣長的小塊，總長剛好是 `seconds`。 */
async function* soundBlocks({ sound, start, end, length }: OpenClip, seconds: number, loops: boolean, sampleRate: number, blockFrames: number): AsyncGenerator<Stereo> {
  const joiner = new AudioJoiner(sampleRate);
  const blocks = new FixedBlocks(blockFrames);
  const step = loops ? length : seconds;
  for (let from = 0; from < seconds; from += step) {
    const part = Math.min(step, seconds - from);
    joiner.begin(part);
    for await (const sample of new AudioSampleSink(sound!).samples(start, Math.min(end, start + part))) {
      const { sampleRate: sourceRate, timestamp } = sample;
      const planes = takePlanes(sample);
      for (const piece of joiner.push(planes, sourceRate, timestamp - start)) yield* blocks.push(piece);
    }
    for (const piece of joiner.end()) yield* blocks.push(piece);
  }
  yield* blocks.end();
}

/** 照各自的音量加在一起；每一塊都一樣長。 */
export function mixSounds(parts: ReadonlyArray<{ sound: Stereo; volume: number }>): Stereo {
  const length = parts[0]!.sound[0].length;
  const mixed: Stereo = [new Float32Array(length), new Float32Array(length)];
  for (const { sound, volume } of parts) {
    for (const channel of [0, 1] as const) {
      const [from, to] = [sound[channel], mixed[channel]];
      for (let frame = 0; frame < length; frame++) to[frame]! += from[frame]! * volume;
    }
  }
  return mixed;
}

/** 好幾部影片一格一格畫在同一個畫面，聲音混在一起。取消時回傳 null。 */
export async function composeVideos(req: ComposeRequest): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  const { size: { width, height }, clips: wanted, transparent = false } = req;
  const spec = getVideoFormatSpec(req.formatId);
  const inputs = wanted.map(({ file }) => openVideo(file));
  const readers: ClipFrames[] = [];
  let output: Output | null = null;
  let stopped = false;
  let cancelled = false;
  req.registerAbort(() => {
    cancelled = stopped = true;
    void output?.cancel().catch(() => undefined);
  });

  try {
    const clips = await Promise.all(inputs.map((input, index) => readClip(input, wanted[index]!.trim, wanted[index]!.volume > 0)));
    const lengths = clips.map(({ length }) => length);
    const seconds = req.secondsOf(lengths);
    const fps = layoutFps(clips.map((clip) => clip.fps));
    const { videoBitsPerSecond, audioBitsPerSecond } = layoutBitrates(req.size, fps,
      wanted.map(({ file }, index) => ({ bytes: file.size, durationSec: clips[index]!.fileSeconds })), req.quality);
    const codec = CODECS[req.formatId];
    const quality = new Quality({ bitrate: videoBitsPerSecond });
    if (!(await canEncodeVideo(codec, { width, height, quality }))) {
      throw new Error('這個瀏覽器無法輸出這個尺寸，請改選較小的尺寸或其他格式');
    }
    const audioQuality = new Quality({ bitrate: audioBitsPerSecond });
    // 例如 Linux 沒有 AAC 編碼器，改用 Opus。
    const audioCodec = spec.extension === 'mp4' && (await canEncodeAudio('aac', { quality: audioQuality })) ? 'aac' : 'opus';
    const sampleRate = 48_000;

    const target = new BufferTarget();
    output = new Output({ format: createFormat(spec.extension), target });
    const videoSource = new VideoSampleSource({ codec, quality, alpha: transparent ? 'keep' : 'discard', onEncoderConfig: (config) => { config.framerate = fps; } });
    output.addVideoTrack(videoSource, { frameRate: fps });
    const heard = clips.flatMap((clip, index) => (clip.sound ? [{ clip, volume: wanted[index]!.volume, loops: wanted[index]!.loops ?? false }] : []));
    const audioSource = heard.length ? new AudioSampleSource({ codec: audioCodec, quality: audioQuality }) : null;
    if (audioSource) output.addAudioTrack(audioSource);
    if (stopped) return null;
    await output.start();

    const addFrames = async () => {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d', { alpha: transparent })!;
      context.imageSmoothingQuality = 'high';
      for (const [index, clip] of clips.entries()) readers.push(new ClipFrames(clip, wanted[index]!.loops ?? false));
      await Promise.all(readers.map((reader) => reader.start()));
      const count = Math.max(1, Math.round(seconds * fps));
      for (let index = 0; index < count && !stopped; index++) {
        const at = index / fps;
        const samples = await Promise.all(readers.map((reader) => reader.at(at, 0.5 / fps)));
        await req.paint(context, samples.map((sample, index) => ({
          width: sample.displayWidth, height: sample.displayHeight, seconds: sample.timestamp,
          late: wanted[index]!.loops ? undefined : clips[index]!.start + at - sample.timestamp, draw: (target2d, x, y, wide, tall) => sample.draw(target2d, x, y, wide, tall),
        })), at, lengths);
        if (stopped) break;
        const frame = new VideoSample(canvas, { timestamp: at, duration: 1 / fps });
        try {
          await videoSource.add(frame);
        } finally {
          frame.close();
        }
        if (!stopped) req.onProgress(Math.min(99, Math.round((index / count) * 100)));
      }
      videoSource.close();
    };

    const addSound = async () => {
      if (!audioSource) return;
      const limiter = new Limiter();
      const tracks = heard.map(({ clip, volume, loops }) => ({ volume, blocks: soundBlocks(clip, seconds, loops, sampleRate, packetFrames(audioCodec, sampleRate)) }));
      let written = 0;
      const encode = async (pieces: Iterable<Stereo>) => {
        for (const piece of pieces) {
          if (stopped) return;
          const sample = packSample(piece, 2, sampleRate, written);
          written += piece[0].length;
          try {
            await audioSource.add(sample);
          } finally {
            sample.close();
          }
        }
      };
      try {
        while (!stopped) {
          const blocks = await Promise.all(tracks.map((track) => track.blocks.next()));
          if (blocks[0]!.done) break;
          await encode(limiter.push(mixSounds(blocks.flatMap(({ value }, index) => (value ? [{ sound: value, volume: tracks[index]!.volume }] : [])))));
        }
        await encode(limiter.end());
      } finally {
        await Promise.all(tracks.map(({ blocks }) => blocks.return(undefined)));
      }
      audioSource.close();
    };

    // 畫面與聲音同時進行；一邊失敗時讓另一邊也停下來，再回報原因。
    const stopOnError = (error: unknown) => {
      stopped = true;
      throw error;
    };
    const results = await Promise.allSettled([addFrames().catch(stopOnError), addSound().catch(stopOnError)]);
    if (cancelled) return null;
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    await output.finalize();
    if (cancelled || !target.buffer) return null;
    req.onProgress(100);

    const blob = new Blob([target.buffer], { type: spec.blobMime });
    return {
      blob,
      url: URL.createObjectURL(blob),
      fileName: `${wanted[0]!.file.name.replace(/\.[^.]+$/, '') || 'video'}${req.suffix}.${spec.extension}`,
      byteLength: blob.size,
      mimeType: spec.blobMime,
      durationMs: Math.max(1, Math.round(performance.now() - startTime)),
      outputWidth: width,
      outputHeight: height,
    };
  } catch (error) {
    if (cancelled) return null;
    await output?.cancel().catch(() => undefined);
    throw error;
  } finally {
    await Promise.all(readers.map((reader) => reader.stop()));
    for (const input of inputs) input.dispose();
  }
}
