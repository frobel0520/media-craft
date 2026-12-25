import type { CutoutEngine } from './cutout-engine';
import { isGif } from './gif-build';
import { startGifFrames } from './gif-job';
import { MAIN_IMAGE, stickerName, STICKER_MARGIN, type Method } from './sticker';
import {
  MOVING_MAX_BYTES, MOVING_MAX_FRAMES, MOVING_SECONDS, MOVING_STICKER, movementOf, playsWithin, sampleTimes, SPEEDS, STILL,
  type Motion, type Movement, type Speed,
} from './sticker-motion';
import { TAB } from './sticker-platforms';
import { clearBackgrounds, drawImage, drawSticker, png, prepareArt, toSurface, type FrameArt, type StickerStyle } from './sticker-render';
import { UPRIGHT } from './turn';
import { currentWasmUrl } from './wasm-url';

/** 貼圖只有 320 × 270，影片縮到這麼大再去背就夠清楚。 */
const WORK_SIDE = 512;
/** 去好背後再縮小，24 張、每張 20 格才不會用光記憶體。 */
const KEEP_SIDE = 340;

/** 影片或 GIF 只取其中一段；`length` 是 null 時從頭取，最多四秒。 */
export interface Clip { start: number; length: number | null }

export interface MovingArt extends FrameArt {
  /** 影片與 GIF 播一輪幾秒；一張圖片是 null，動作另外選。 */
  seconds: number | null;
  /** 原本的長度。 */
  duration: number;
}

export const isMoving = (file: File) => isGif(file) || file.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name);

const clipOf = ({ start, length }: Clip, duration: number) => {
  const from = Math.max(0, Math.min(start, duration - 0.1));
  return { from, length: Math.min(length ?? MOVING_SECONDS, duration - from) };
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
  return { ...art, frames: art.frames.map((frame) => toSurface(frame, KEEP_SIDE).canvas), seconds, duration };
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

/** 畫出第 `index` 格。預覽用一半大小，畫得比較快。 */
export function drawMovingFrame(playback: Playback, index: number, style: StickerStyle, text: string, scale = 1): HTMLCanvasElement {
  const { canvas, movement, index: pose } = playback.frame(index);
  const size = { width: MOVING_STICKER.width * scale, height: MOVING_STICKER.height * scale };
  return drawSticker(canvas, text, { ...style, outline: style.outline * scale }, size, STICKER_MARGIN * scale, movement, pose);
}

/** 主要圖片很小，不放文字，外框依比例變細。 */
export function drawMovingMain(playback: Playback, index: number, style: StickerStyle, _text = '', scale = 1): HTMLCanvasElement {
  const { canvas, movement, index: pose } = playback.frame(index);
  const size = { width: MAIN_IMAGE.width * scale, height: MAIN_IMAGE.height * scale };
  return drawSticker(canvas, '', { ...style, outline: Math.round(style.outline * 0.65) * scale }, size, 8 * scale, movement, pose);
}

export interface MovingSticker { art: MovingArt; text: string; motion: Motion }

/** 一組會動的貼圖的所有檔案，檔名照上傳的規定。`onProgress` 收到完成幾張、共幾張。 */
export async function movingStickerFiles(
  stickers: readonly MovingSticker[], cover: number, style: StickerStyle, { speed, repeat }: { speed: Speed; repeat: boolean },
  onProgress: (done: number, total: number) => void, signal: AbortSignal,
): Promise<Array<{ name: string; blob: Blob }>> {
  const { encodeApngWithin } = await import('./apng');
  const total = stickers.length + 1;
  const files: Array<{ name: string; blob: Blob }> = [];
  async function add(name: string, playback: Playback, draw: (index: number) => HTMLCanvasElement) {
    const images: ImageData[] = [];
    for (let index = 0; index < playback.count; index++) {
      const canvas = draw(index);
      images.push(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height));
      // 讓畫面有機會更新，取消才按得到。
      if (index % 5 === 4) await new Promise((resolve) => setTimeout(resolve));
      signal.throwIfAborted();
    }
    const timing = { delay: [playback.seconds, playback.count], plays: repeat ? playsWithin(playback.seconds) : 1 } as const;
    try {
      const { bytes } = await encodeApngWithin(images.map(({ data }) => data), images[0]!, timing, MOVING_MAX_BYTES, signal);
      files.push({ name, blob: new Blob([bytes], { type: 'image/png' }) });
    } catch (failure) {
      if (signal.aborted || !(failure instanceof Error)) throw failure;
      throw new Error(`${name}：${failure.message}`, { cause: failure });
    }
    onProgress(files.length, total);
  }
  const first = stickers[cover]!;
  const main = playbackOf(first.art, first.motion, speed);
  await add('main.png', main, (index) => drawMovingMain(main, index, style));
  for (const [index, { art, text, motion }] of stickers.entries()) {
    const playback = playbackOf(art, motion, speed);
    await add(stickerName(index), playback, (frame) => drawMovingFrame(playback, frame, style, text));
  }
  // 聊天室標籤是靜態的。
  return [...files, { name: 'tab.png', blob: new Blob([await png(drawImage(first.art.frames[0]!, '', style, TAB))], { type: 'image/png' }) }];
}
