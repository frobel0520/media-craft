import {
  AudioSampleSink, AudioSampleSource, BufferTarget, canEncodeAudio, canEncodeVideo, Output, Quality, VideoSample, VideoSampleSink, VideoSampleSource,
} from 'mediabunny';
import { AudioJoiner, FixedBlocks, type Stereo } from './audio-join';
import { packetFrames } from './audio-packets';
import { packSample, takePlanes } from './audio-sample';
import { Limiter } from './music-mix';
import { getVideoFormatSpec, type VideoOutputFormatId } from './video-compress';
import { CODECS, createFormat, openVideo } from './video-fast';
import { paintLayout, type LayoutPicture } from './video-layout-draw';
import { layoutBitrates, layoutFps, layoutSeconds, type LayoutEnding, type LayoutPlan } from './video-layout-plan';
import { readClip, type OpenClip } from './video-merge';
import type { ClipTrim, MergeQuality } from './video-merge-plan';
import type { VideoRunResult } from './video-runner';

export interface LayoutClip {
  file: File;
  trim: ClipTrim | null;
  label: string;
  /** 0 是不要這部的聲音，1 是照原樣。 */
  volume: number;
}

export interface LayoutRequest {
  clips: readonly LayoutClip[];
  plan: LayoutPlan;
  background: string;
  ending: LayoutEnding;
  /** 小畫面播完後收起來；其他排法停在最後一格。 */
  hidesEnded: boolean;
  formatId: VideoOutputFormatId;
  quality: MergeQuality;
  onProgress: (percent: number) => void;
  registerAbort: (stop: () => void) => void;
}

/** 依時間往前走，隨時拿得到「現在該顯示哪一格」。 */
class FrameReader {
  private current: VideoSample | null = null;
  private next: VideoSample | null = null;
  private readonly samples: AsyncGenerator<VideoSample, void, unknown>;

  constructor(private readonly clip: OpenClip) {
    this.samples = new VideoSampleSink(clip.video).samples(clip.start, clip.end);
  }

  async start() {
    this.current = (await this.samples.next()).value ?? null;
    if (!this.current) throw new Error('讀不到影片的畫面');
    this.next = (await this.samples.next()).value ?? null;
  }

  /** `seconds` 從這部的開頭算起；`tolerance` 內的下一格也算，時間差一點點才不會重複或跳過。 */
  async at(seconds: number, tolerance: number): Promise<VideoSample> {
    while (this.next && this.next.timestamp - this.clip.start <= seconds + tolerance) {
      this.current!.close();
      this.current = this.next;
      this.next = (await this.samples.next()).value ?? null;
    }
    return this.current!;
  }

  async stop() {
    this.current?.close();
    this.next?.close();
    this.current = this.next = null;
    await this.samples.return();
  }
}

/** 一部影片的聲音，切成一樣長的小塊，總長剛好是 `seconds`。 */
async function* soundBlocks({ sound, start, end }: OpenClip, seconds: number, sampleRate: number, blockFrames: number): AsyncGenerator<Stereo> {
  const joiner = new AudioJoiner(sampleRate);
  const blocks = new FixedBlocks(blockFrames);
  joiner.begin(seconds);
  for await (const sample of new AudioSampleSink(sound!).samples(start, Math.min(end, start + seconds))) {
    const { sampleRate: sourceRate, timestamp } = sample;
    const planes = takePlanes(sample);
    for (const piece of joiner.push(planes, sourceRate, timestamp - start)) yield* blocks.push(piece);
  }
  for (const piece of joiner.end()) yield* blocks.push(piece);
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

/** 好幾部影片同時播放，畫在同一個畫面，聲音混在一起。取消時回傳 null。 */
export async function layoutVideos(req: LayoutRequest): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  const { plan, clips: wanted } = req;
  const spec = getVideoFormatSpec(req.formatId);
  const inputs = wanted.map(({ file }) => openVideo(file));
  const readers: FrameReader[] = [];
  let output: Output | null = null;
  let stopped = false;
  let cancelled = false;
  req.registerAbort(() => {
    cancelled = stopped = true;
    void output?.cancel().catch(() => undefined);
  });

  try {
    const clips = await Promise.all(inputs.map((input, index) => readClip(input, wanted[index]!.trim, wanted[index]!.volume > 0)));
    const seconds = layoutSeconds(clips.map(({ length }) => length), req.ending);
    const fps = layoutFps(clips.map((clip) => clip.fps));
    const { videoBitsPerSecond, audioBitsPerSecond } = layoutBitrates(plan, fps,
      wanted.map(({ file }, index) => ({ bytes: file.size, durationSec: clips[index]!.fileSeconds })), req.quality);
    const codec = CODECS[req.formatId];
    const quality = new Quality({ bitrate: videoBitsPerSecond });
    if (!(await canEncodeVideo(codec, { width: plan.width, height: plan.height, quality }))) {
      throw new Error('這個瀏覽器無法輸出這個尺寸，請改選較小的尺寸或其他格式');
    }
    const audioQuality = new Quality({ bitrate: audioBitsPerSecond });
    // 例如 Linux 沒有 AAC 編碼器，改用 Opus。
    const audioCodec = spec.extension === 'mp4' && (await canEncodeAudio('aac', { quality: audioQuality })) ? 'aac' : 'opus';
    const sampleRate = 48_000;

    const target = new BufferTarget();
    output = new Output({ format: createFormat(spec.extension), target });
    const videoSource = new VideoSampleSource({ codec, quality, onEncoderConfig: (config) => { config.framerate = fps; } });
    output.addVideoTrack(videoSource, { frameRate: fps });
    const heard = clips.flatMap((clip, index) => (clip.sound ? [{ clip, volume: wanted[index]!.volume }] : []));
    const audioSource = heard.length ? new AudioSampleSource({ codec: audioCodec, quality: audioQuality }) : null;
    if (audioSource) output.addAudioTrack(audioSource);
    if (stopped) return null;
    await output.start();

    const addFrames = async () => {
      const canvas = new OffscreenCanvas(plan.width, plan.height);
      const context = canvas.getContext('2d', { alpha: false })!;
      context.imageSmoothingQuality = 'high';
      for (const clip of clips) readers.push(new FrameReader(clip));
      await Promise.all(readers.map((reader) => reader.start()));
      const count = Math.max(1, Math.round(seconds * fps));
      for (let index = 0; index < count && !stopped; index++) {
        const at = index / fps;
        const samples = await Promise.all(readers.map((reader) => reader.at(at, 0.5 / fps)));
        const pictures: LayoutPicture[] = samples.map((sample, position) => ({
          size: req.hidesEnded && position > 0 && at >= clips[position]!.length ? null : { width: sample.displayWidth, height: sample.displayHeight },
          draw: (target2d, { x, y, width, height }) => sample.draw(target2d, x, y, width, height),
          label: wanted[position]!.label,
        }));
        paintLayout(context, plan, pictures, req.background);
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
      const tracks = heard.map(({ clip, volume }) => ({ volume, blocks: soundBlocks(clip, seconds, sampleRate, packetFrames(audioCodec, sampleRate)) }));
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
      fileName: `${wanted[0]!.file.name.replace(/\.[^.]+$/, '') || 'video'}-combined.${spec.extension}`,
      byteLength: blob.size,
      mimeType: spec.blobMime,
      durationMs: Math.max(1, Math.round(performance.now() - startTime)),
      outputWidth: plan.width,
      outputHeight: plan.height,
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
