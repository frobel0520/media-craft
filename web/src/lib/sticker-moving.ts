import type { CutoutEngine } from './cutout-engine';
import { isGif } from './gif-build';
import { startGifFrames } from './gif-job';
import { canWriteWebp } from './image-encoders';
import type { MovingImage, MovingPlatform } from './moving-platforms';
import { STICKER, type Method } from './sticker';
import { MOVING_MAX_FRAMES, movementOf, playsWithin, sampleTimes, SPEEDS, STILL, type Motion, type Movement, type Speed } from './sticker-motion';
import { clearBackgrounds, drawImage, drawSticker, png, prepareArt, toSurface, type FrameArt, type StickerStyle } from './sticker-render';
import { UPRIGHT } from './turn';
import { currentWasmUrl } from './wasm-url';

/** 貼圖最大 512 × 512，影片縮到這麼大再去背就夠清楚。 */
const WORK_SIDE = 512;

/** 影片或 GIF 只取其中一段；`length` 是 null 時能取多長就取多長。`longest` 與 `side` 依平台而定。 */
export interface Clip { start: number; length: number | null; longest: number; side: number }

export interface MovingArt extends FrameArt {
  /** 影片與 GIF 播一輪幾秒；一張圖片是 null，動作另外選。 */
  seconds: number | null;
  /** 原本的長度。 */
  duration: number;
}

export const isMoving = (file: File) => isGif(file) || file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name);

const clipOf = ({ start, length, longest }: Clip, duration: number) => {
  const from = Math.max(0, Math.min(start, duration - 0.1));
  return { from, length: Math.min(length ?? longest, longest, duration - from) };
};

type Loaded = { sources: CanvasRenderingContext2D[]; seconds: number; duration: number };

async function loadGif(file: File, clip: Clip, signal: AbortSignal): Promise<Loaded> {
  const [wasmUrl, buffer] = [currentWasmUrl(), await file.arrayBuffer()];
  const edit = { area: null, turn: UPRIGHT, frames: null, order: 'forward', speed: 1, layers: [] } as const;
  const frames = () => startGifFrames({ type: 'frames', wasmUrl, buffer, edit }, signal);
  // 每一格的時間可能不同，先看過一遍，才知道要取多密。
  const delays: number[] = [];
  for await (const { delay } of frames()) delays.push(Math.max(1, delay) / 100);
  if (delays.length < 2) throw new Error('這個 GIF 只有一格，請改用 PNG 或 JPEG 圖片');
  const duration = delays.reduce((sum, delay) => sum + delay, 0);
  const { from, length } = clipOf(clip, duration);
  const { times, seconds } = sampleTimes(from, length, length / Math.min(...delays));
  const sources: CanvasRenderingContext2D[] = [];
  let [index, start] = [0, 0];
  for await (const { image } of frames()) {
    // 時間剛好落在結尾時，用最後一格。
    const end = index === delays.length - 1 ? Infinity : start + delays[index]!;
    const wanted = times.flatMap((time, at) => (time >= start && time < end ? [at] : []));
    if (wanted.length) {
      const bitmap = await createImageBitmap(image);
      for (const at of wanted) sources[at] = toSurface(bitmap, WORK_SIDE);
      bitmap.close();
    }
    index++;
    start = end;
    if (start > from + length) break;
  }
  return { sources, seconds, duration };
}

async function loadVideo(file: File, clip: Clip, signal: AbortSignal): Promise<Loaded> {
  const [{ openVideo }, { CanvasSink }] = await Promise.all([import('./video-fast'), import('mediabunny')]);
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('檔案裡沒有畫面');
    if (!(await track.canDecode())) throw new Error('這個瀏覽器無法讀取這部影片，請先轉成 MP4');
    const [first, end, width, height] = await Promise.all([track.getFirstTimestamp(), track.computeDuration(), track.getDisplayWidth(), track.getDisplayHeight()]);
    const duration = end - first;
    const { from, length } = clipOf(clip, duration);
    const { times, seconds } = sampleTimes(first + from, length, MOVING_MAX_FRAMES);
    const scale = Math.min(1, WORK_SIDE / Math.max(width, height));
    const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    const sources: CanvasRenderingContext2D[] = [];
    for await (const frame of new CanvasSink(track, { ...size, fit: 'fill', alpha: true, poolSize: 1 }).canvasesAtTimestamps(times)) {
      signal.throwIfAborted();
      if (frame) sources.push(toSurface(frame.canvas, WORK_SIDE));
    }
    if (sources.length < times.length) throw new Error('影片的這一段讀不到畫面');
    return { sources, seconds, duration };
  } finally {
    input.dispose();
  }
}

/** 讀取圖片、GIF 或影片，取出要用的每一格並去背。`onFrame` 收到完成幾格、共幾格。 */
export async function prepareMoving(
  file: File, wanted: Method | 'auto', clip: Clip, engine: CutoutEngine, signal: AbortSignal, onFrame: (done: number, total: number) => void,
): Promise<MovingArt> {
  if (!isMoving(file)) {
    const { canvas, ...art } = await prepareArt(file, wanted, engine);
    return { ...art, frames: [canvas], seconds: null, duration: 0 };
  }
  const { sources, seconds, duration } = await (isGif(file) ? loadGif : loadVideo)(file, clip, signal);
  const art = await clearBackgrounds(sources, wanted, engine, (done) => {
    signal.throwIfAborted();
    onFrame(done, sources.length);
  });
  return { ...art, frames: art.frames.map((frame) => toSurface(frame, clip.side).canvas), seconds, duration };
}

/** 畫某一格需要的東西；靜態圖每一格都是同一張，換的是姿勢。 */
export interface Playback {
  count: number;
  seconds: number;
  frame: (index: number) => { canvas: HTMLCanvasElement; movement: Movement; index: number };
}

export function playbackOf({ frames, seconds }: MovingArt, motion: Motion, speed: Speed): Playback {
  if (seconds !== null) return { count: frames.length, seconds, frame: (index) => ({ canvas: frames[index]!, movement: STILL, index: 0 }) };
  const movement = movementOf(motion, speed);
  return { count: movement.poses.length, seconds: SPEEDS[speed].seconds, frame: (index) => ({ canvas: frames[0]!, movement, index }) };
}

/** 畫出第 `index` 格；外框的粗細以 LINE 貼圖為準，依比例放大縮小。預覽用一半大小，畫得比較快。 */
export function drawMovingFrame(playback: Playback, index: number, style: StickerStyle, text: string, { size, margin }: MovingImage, scale = 1): HTMLCanvasElement {
  const { canvas, movement, index: pose } = playback.frame(index);
  const outline = Math.round((style.outline * size.width) / STICKER.width) * scale;
  return drawSticker(canvas, text, { ...style, outline }, { width: size.width * scale, height: size.height * scale }, margin * scale, movement, pose);
}

export interface MovingSticker { art: MovingArt; text: string; motion: Motion }

const TYPES = { apng: 'image/png', webp: 'image/webp', webm: 'video/webm' } as const;

async function encode(frames: readonly ImageData[], seconds: number, plays: number, { format, maxBytes }: MovingImage, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  if (format === 'webp') {
    if (!(await canWriteWebp())) return new Uint8Array(await (await import('./moving-job')).webpWithoutBrowser(frames, { seconds, plays }, maxBytes, signal));
    return (await import('./webp-anim')).encodeWebpWithin(frames, { seconds, plays }, maxBytes, signal);
  }
  if (format === 'webm') return (await import('./clear-webm')).encodeClearWebm(frames, seconds, maxBytes, signal);
  const { encodeApngWithin } = await import('./apng');
  return (await encodeApngWithin(frames.map(({ data }) => data), frames[0]!, { delay: [seconds, frames.length], plays }, maxBytes, signal)).bytes;
}

/** 一組會動的貼圖的所有檔案，檔名照平台的規定。`onProgress` 收到完成幾張、共幾張。 */
export async function movingStickerFiles(
  stickers: readonly MovingSticker[], cover: number, style: StickerStyle, { speed, repeat }: { speed: Speed; repeat: boolean }, platform: MovingPlatform,
  onProgress: (done: number, total: number) => void, signal: AbortSignal,
): Promise<Array<{ name: string; blob: Blob }>> {
  const { image, main, still, loops, fileName } = platform;
  const total = stickers.length + (main ? 1 : 0);
  const files: Array<{ name: string; blob: Blob }> = [];
  async function add(name: string, { art, motion, text }: MovingSticker, spec: MovingImage) {
    const playback = playbackOf(art, motion, speed);
    const images: ImageData[] = [];
    for (let index = 0; index < playback.count; index++) {
      const canvas = drawMovingFrame(playback, index, style, text, spec);
      images.push(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height));
      // 讓畫面有機會更新，取消才按得到。
      if (index % 5 === 4) await new Promise((resolve) => setTimeout(resolve));
      signal.throwIfAborted();
    }
    const plays = loops ? 0 : repeat ? playsWithin(playback.seconds) : 1;
    try {
      files.push({ name, blob: new Blob([await encode(images, playback.seconds, plays, spec, signal)], { type: TYPES[spec.format] }) });
    } catch (failure) {
      if (signal.aborted || !(failure instanceof Error)) throw failure;
      throw new Error(`${name}：${failure.message}`, { cause: failure });
    }
    onProgress(files.length, total);
  }
  const first = stickers[cover]!;
  // 主要圖片很小，不放文字。
  if (main) await add('main.png', { ...first, text: '' }, main);
  for (const [index, sticker] of stickers.entries()) await add(fileName(index), sticker, image);
  if (still) files.push({ name: still.name, blob: new Blob([await png(drawImage(first.art.frames[0]!, '', style, still))], { type: 'image/png' }) });
  return files;
}
