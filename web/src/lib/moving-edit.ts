import type { Box, Size } from './crop-box';
import type { GifEdit } from './gif-edit';
import type { GifLayer } from './gif-layers';
import { kindOf, layOver, MovingReader, pngChunks, riffChunks, type MovingFrame, type MovingKind, type Place, type ReadPicture } from './moving-image';
import { joinBytes, PNG_SIGNATURE, pngChunk, u32 } from './png';
import { isTurned, type Turn } from './turn';
import { turnedSize } from './video-crop';
import type { MediaWasmEngine } from './wasm-client';
import { webpChunk, webpFile } from './webp-anim';

/** 瀏覽器會把 10 毫秒以下的格放慢成 0.1 秒。 */
const SHORTEST = 11;

/** 播第幾格、停多久（毫秒）。 */
export interface Shown {
  index: number;
  ms: number;
}

/** 每一格都結束在換算後最接近的時間，誤差不會累積；太短的格略過，由下一格接上。 */
export function playPlan(times: readonly number[], { frames, order, speed }: Pick<GifEdit, 'frames' | 'order' | 'speed'>): Shown[] {
  const { first, end } = frames ?? { first: 0, end: times.length };
  const forward = Array.from({ length: end - first }, (_, at) => first + at);
  const back = [...forward].reverse();
  const indexes = { forward, backward: back, both: [...forward, ...back.slice(1, -1)] }[order];
  const plan: Shown[] = [];
  let [elapsed, shown] = [0, 0];
  for (const index of indexes) {
    elapsed += times[index]!;
    const ends = Math.round(elapsed / speed);
    if (ends - shown < SHORTEST) continue;
    plan.push({ index, ms: ends - shown });
    shown = ends;
  }
  const last = plan.at(-1);
  if (last) last.ms += Math.round(elapsed / speed) - shown;
  else plan.push({ index: indexes[0]!, ms: SHORTEST });
  return plan;
}

/** 剪下一個範圍，再轉成要的方向。 */
export function cutOut(pixels: Uint8ClampedArray, width: number, area: Box, turn: Turn): Uint8ClampedArray<ArrayBuffer> {
  const from = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4);
  const size = turnedSize(area, turn.rotation);
  const out = new Uint32Array(size.width * size.height);
  const start = area.y * width + area.x;
  if (!isTurned(turn)) {
    for (let y = 0; y < size.height; y++) out.set(from.subarray(start + y * width, start + y * width + size.width), y * size.width);
    return new Uint8ClampedArray(out.buffer);
  }
  /** 轉好的畫面往右一格、往下一格，在原本的畫面上各走多遠。先翻轉再旋轉，所以要倒過來算。 */
  const [right, down] = [area.width - 1, area.height - 1];
  const place = (x: number, y: number) => {
    const [column, row] = { 0: [x, y], 90: [y, down - x], 180: [right - x, down - y], 270: [right - y, x] }[turn.rotation]!;
    return start + (turn.flipV ? down - row! : row!) * width + (turn.flipH ? right - column! : column!);
  };
  const origin = place(0, 0);
  const [stepX, stepY] = [place(1, 0) - origin, place(0, 1) - origin];
  for (let y = 0, to = 0; y < size.height; y++) {
    for (let x = 0, at = origin + y * stepY; x < size.width; x++, at += stepX) out[to++] = from[at]!;
  }
  return new Uint8ClampedArray(out.buffer);
}

/** 一塊馬賽克換成平均的顏色；越透明的像素，顏色算得越少。 */
function average(pixels: Uint8ClampedArray, width: number, { x, y, width: across, height: down }: Box): void {
  const sum = [0, 0, 0, 0];
  const each = (visit: (at: number) => void) => {
    for (let row = y; row < y + down; row++) for (let at = (row * width + x) * 4, end = at + across * 4; at < end; at += 4) visit(at);
  };
  each((at) => {
    const alpha = pixels[at + 3]!;
    for (let channel = 0; channel < 3; channel++) sum[channel]! += pixels[at + channel]! * alpha;
    sum[3]! += alpha;
  });
  const alpha = sum[3]!;
  const color = alpha ? [sum[0]! / alpha, sum[1]! / alpha, sum[2]! / alpha, alpha / (across * down)] : [0, 0, 0, 0];
  each((at) => pixels.set(color, at));
}

/** 蓋上一層文字、色塊或馬賽克。 */
export function cover(pixels: Uint8ClampedArray, width: number, { area, cover: over }: Pick<GifLayer, 'area' | 'cover'>): void {
  if ('pixels' in over) {
    layOver(pixels, width, new Uint8ClampedArray(over.pixels.buffer, over.pixels.byteOffset, over.pixels.length), area, true);
    return;
  }
  const { columns, rows } = over;
  const edge = (from: number, length: number, part: number, parts: number) => from + Math.floor((part * length) / parts);
  for (let row = 0; row < rows; row++) {
    const y = edge(area.y, area.height, row, rows);
    const height = edge(area.y, area.height, row + 1, rows) - y;
    for (let column = 0; column < columns; column++) {
      const x = edge(area.x, area.width, column, columns);
      average(pixels, width, { x, y, width: edge(area.x, area.width, column + 1, columns) - x, height });
    }
  }
}

export interface EditedFrame extends MovingFrame {
  /** 編輯之後共有幾格。 */
  count: number;
}

/** 編輯之後的畫面多大。 */
export const editedSize = (source: Size, { area, turn }: Pick<GifEdit, 'area' | 'turn'>): Size => turnedSize(area ?? source, turn.rotation);

/**
 * 依編輯後的順序取出每一格。倒著播時，每隔一段記下當時的畫面，再從那裡往後讀一小段，
 * 所以只有兩倍格數平方根的畫面會留在記憶體裡。
 */
export async function* editedFrames(engine: MediaWasmEngine, bytes: Uint8Array<ArrayBuffer>, edit: GifEdit, read?: ReadPicture): AsyncGenerator<EditedFrame, void> {
  const kind = kindOf(bytes);
  if (kind === 'gif') {
    for (const { pixels, delay, count } of engine.gifFrames(bytes, edit)) yield { pixels: new Uint8ClampedArray(pixels.buffer as ArrayBuffer), ms: delay * 10, count };
    return;
  }
  const reader = new MovingReader(bytes, kind, read);
  const area = edit.area ?? { x: 0, y: 0, width: reader.width, height: reader.height };
  const { width } = editedSize(reader, edit);
  const plan = playPlan(reader.times, edit);
  const run = Math.ceil(Math.sqrt(reader.times.length));
  const places: Place[] = [];
  /** 這一段的每一格，從第 `keptFrom` 格開始。 */
  let kept: Array<Uint8ClampedArray<ArrayBuffer>> = [];
  let keptFrom = -1;

  const forward = async (index: number) => {
    let picture: Uint8ClampedArray<ArrayBuffer> | null = null;
    while (reader.next <= index) {
      if (edit.order !== 'forward' && reader.next === places.length * run) places.push(reader.place);
      picture = await reader.read();
    }
    return cutOut(picture!, reader.width, area, edit.turn);
  };
  const back = async (index: number) => {
    const from = index - (index % run);
    if (keptFrom !== from) {
      kept = [];
      reader.place = places[from / run]!;
      // 後面的格已經播過了。
      while (reader.next <= index) kept.push(cutOut(await reader.read(), reader.width, area, edit.turn));
      keptFrom = from;
    }
    return kept[index - from]!;
  };

  for (const [step, { index, ms }] of plan.entries()) {
    const pixels = step > 0 && index < plan[step - 1]!.index ? await back(index) : await forward(index);
    for (const layer of edit.layers) if (index >= layer.first && index < layer.end) cover(pixels, width, layer);
    yield { pixels, ms, count: plan.length };
  }
}

/** 縮成這個寬度之後多大；不放大。 */
export const narrowed = ({ width, height }: Size, most: number | null): Size => (
  most === null || most >= width ? { width, height } : { width: most, height: Math.max(1, Math.round((height * most) / width)) });

/** 把每一格縮小。在 Worker 裡執行。 */
export async function* shrunk(frames: AsyncIterable<EditedFrame>, from: Size, to: Size): AsyncGenerator<EditedFrame, void> {
  const page = new OffscreenCanvas(from.width, from.height).getContext('2d')!;
  const small = new OffscreenCanvas(to.width, to.height).getContext('2d', { willReadFrequently: true })!;
  small.imageSmoothingQuality = 'high';
  for await (const { pixels, ...rest } of frames) {
    page.putImageData(new ImageData(pixels, from.width), 0, 0);
    small.clearRect(0, 0, to.width, to.height);
    small.drawImage(page.canvas, 0, 0, to.width, to.height);
    yield { ...rest, pixels: small.getImageData(0, 0, to.width, to.height).data };
  }
}

/** 只改了速度，或只剪掉結尾：畫面不必重存，畫質完全不變。做不到時回傳 null。 */
export function retimed(bytes: Uint8Array<ArrayBuffer>, kind: Exclude<MovingKind, 'gif'>, edit: GifEdit): Uint8Array<ArrayBuffer> | null {
  if (edit.area || isTurned(edit.turn) || edit.layers.length || edit.order !== 'forward' || edit.frames?.first) return null;
  const plan = playPlan(new MovingReader(bytes, kind).times, edit);
  if (plan.length < 2 || plan.some(({ index }, at) => index !== at)) return null;
  let at = -1;
  if (kind === 'webp') {
    return webpFile([...riffChunks(bytes, 12)].flatMap(({ type, data }) => {
      if (type !== 'ANMF') return [webpChunk(type, data)];
      const shown = plan[++at];
      if (!shown) return [];
      const { ms } = shown;
      return [webpChunk(type, joinBytes([data.subarray(0, 12), [ms & 255, (ms >>> 8) & 255, (ms >>> 16) & 255], data.subarray(15)]))];
    }));
  }
  return joinBytes([PNG_SIGNATURE, ...[...pngChunks(bytes)].flatMap(({ type, data }) => {
    if (type === 'acTL') return [pngChunk(type, joinBytes([u32(plan.length), data.subarray(4)]))];
    if (type === 'fcTL') at++;
    if (type === 'fdAT' || type === 'fcTL') {
      if (at >= plan.length) return [];
      const ms = Math.min(plan[at]!.ms, 65_535);
      if (type === 'fcTL') return [pngChunk(type, joinBytes([data.subarray(0, 20), [ms >> 8, ms & 255, 1000 >> 8, 1000 & 255], data.subarray(24)]))];
    }
    return [pngChunk(type, data)];
  })]);
}
