import { animatedPng, changedArea, packArea, type ApngFrame } from './apng';
import { buildColorTable, ColorList, paint, type ColorTable } from './color-table';
import type { Box, Size } from './crop-box';
import { inspectMoving, movingFrames, type MovingFrame, type MovingInfo, type MovingKind, type ReadPicture } from './moving-image';
import { encodeLosslessPng } from './png';
import type { MediaWasmEngine } from './wasm-client';
import { animatedWebp, browserPicture, evenArea, webpChunk, webpFile, webpHeader, type WebpFrame, type WebpTiming } from './webp-anim';

export interface MovingSettings {
  target: MovingKind;
  /** 只用在 WebP：每個像素都不變，或用瀏覽器內建的功能壓得更小。 */
  quality: 'exact' | 'small';
  /** 播放幾次，0 是一直重複；null 和原檔一樣。 */
  plays: number | null;
  /** 只用在 GIF：半透明與透明的地方填上這個顏色；null 是保留透明。 */
  background: string | null;
}

/** 檔案較小時的 WebP 品質。 */
const SMALL_QUALITY = 0.75;
/** PNG 一格最多顯示這麼久（毫秒）。 */
const LONGEST = 65_535;

const wordsOf = ({ buffer, byteOffset, length }: Uint8ClampedArray) => new Uint32Array(buffer, byteOffset, length / 4);

/** 沒有變的像素改成透明，壓縮後通常更小；`most` 是沒有變的佔了大半，不必再比較。變透明或變成半透明的像素不能這樣疊，這時回傳 null。 */
function onlyChanges(before: Uint8ClampedArray, now: Uint8ClampedArray, width: number, area: Box): { pixels: Uint8ClampedArray<ArrayBuffer>; most: boolean } | null {
  const [old, next] = [wordsOf(before), wordsOf(now)];
  const out = new Uint32Array(area.width * area.height);
  let same = 0;
  for (let y = 0, to = 0; y < area.height; y++) {
    for (let from = (area.y + y) * width + area.x, end = from + area.width; from < end; from++, to++) {
      if (old[from] === next[from]) {
        same++;
        continue;
      }
      if (now[from * 4 + 3] !== 255) return null;
      out[to] = next[from]!;
    }
  }
  return { pixels: new Uint8ClampedArray(out.buffer), most: same > out.length * 0.75 };
}

/** 剪下一個範圍。 */
function cut(pixels: Uint8ClampedArray, width: number, area: Box): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(area.width * area.height * 4);
  for (let y = 0; y < area.height; y++) {
    const from = ((area.y + y) * width + area.x) * 4;
    out.set(pixels.subarray(from, from + area.width * 4), y * area.width * 4);
  }
  return out;
}

const smaller = <T extends { length: number }>(a: { bytes: T; blends: boolean }, b: { bytes: T; blends: boolean } | null) => (b && b.bytes.length < a.bytes.length ? b : a);

/** 每次加入一格；和上一格完全一樣時，只要讓上一格停久一點。 */
abstract class Writer {
  protected before: Uint8ClampedArray<ArrayBuffer> | null = null;
  readonly size: Size;
  readonly plays: number;

  constructor(size: Size, plays: number) {
    this.size = size;
    this.plays = plays;
  }

  async add({ pixels, ms }: MovingFrame): Promise<void> {
    const { width, height } = this.size;
    const area = this.before ? changedArea(wordsOf(this.before), wordsOf(pixels), this.size) : { x: 0, y: 0, width, height };
    const same = this.before !== null && area.width === 1 && area.height === 1 && wordsOf(this.before)[area.y * width + area.x] === wordsOf(pixels)[area.y * width + area.x];
    if (same && this.stay(ms)) return;
    await this.write(pixels, area, ms);
    this.before = pixels;
  }

  /** 讓上一格多停一會；放不下時回傳 false。 */
  protected abstract stay(ms: number): boolean;
  protected abstract write(pixels: Uint8ClampedArray<ArrayBuffer>, area: Box, ms: number): Promise<void>;
  abstract finish(): Promise<Uint8Array<ArrayBuffer>>;
}

class WebpWriter extends Writer {
  readonly #frames: WebpFrame[] = [];
  readonly #engine: MediaWasmEngine;
  readonly #small: boolean;

  constructor(size: Size, plays: number, engine: MediaWasmEngine, small: boolean) {
    super(size, plays);
    this.#engine = engine;
    this.#small = small;
  }

  /** 到目前為止的畫面有多大。 */
  get bytes(): number {
    return this.#frames.reduce((sum, { picture }) => sum + picture.length, 0);
  }

  protected stay(ms: number): boolean {
    this.#frames.at(-1)!.ms += ms;
    return true;
  }

  protected async write(pixels: Uint8ClampedArray<ArrayBuffer>, changed: Box, ms: number): Promise<void> {
    const area = evenArea(changed);
    const { width, height } = this.size;
    const exact = (content: Uint8ClampedArray, blends: boolean) => ({ bytes: webpChunk('VP8L', this.#engine.encodeWebp(content, area.width)), blends });
    const changes = this.before && onlyChanges(this.before, pixels, width, area);
    let best = changes?.most ? exact(changes.pixels, true) : smaller(exact(cut(pixels, width, area), false), changes && exact(changes.pixels, true));
    if (this.#small) best = smaller(best, { bytes: await browserPicture(new ImageData(pixels, width, height), area, SMALL_QUALITY), blends: false });
    this.#frames.push({ area, ms, blends: best.blends, picture: best.bytes });
  }

  finish(): Promise<Uint8Array<ArrayBuffer>> {
    const [only, ...others] = this.#frames;
    if (others.length) return Promise.resolve(animatedWebp(this.size, this.plays, this.#frames));
    // 只有一格就是一般的圖片。畫面資料的第一塊是透明度時，要有寬高的說明。
    const softEdges = only!.picture[0] === 0x41;
    return Promise.resolve(webpFile([...(softEdges ? [webpHeader(0x10, this.size)] : []), only!.picture]));
  }
}

class PngWriter extends Writer {
  readonly #frames: Array<ApngFrame & { ms: number }> = [];
  /** 整段不超過 256 種顏色時，每個像素只要記第幾色。 */
  readonly #table: ColorTable | null;

  constructor(size: Size, plays: number, table: ColorTable | null) {
    super(size, plays);
    this.#table = table;
  }

  protected stay(ms: number): boolean {
    const last = this.#frames.at(-1)!;
    if (last.ms + ms > LONGEST) return false;
    last.ms += ms;
    return true;
  }

  protected async write(pixels: Uint8ClampedArray<ArrayBuffer>, area: Box, ms: number): Promise<void> {
    const { width } = this.size;
    const pack = async (content: Uint8ClampedArray, blends: boolean) => {
      const whole = { ...area, x: 0, y: 0 };
      return { bytes: await (this.#table ? packArea(this.#table.apply(content), area.width, whole, 1) : packArea(content, area.width, whole, 4)), blends };
    };
    const changes = this.before && onlyChanges(this.before, pixels, width, area);
    const best = changes?.most ? await pack(changes.pixels, true) : smaller(await pack(cut(pixels, width, area), false), changes && await pack(changes.pixels, true));
    this.#frames.push({ area, ms: Math.min(ms, LONGEST), delay: [0, 1000], blends: best.blends, packed: best.bytes });
  }

  finish(): Promise<Uint8Array<ArrayBuffer>> {
    if (this.#frames.length === 1) return encodeLosslessPng(this.before!, this.size);
    return Promise.resolve(animatedPng(this.size, this.#table && this.#table.colors, this.plays, this.#frames.map((frame) => ({ ...frame, delay: [frame.ms, 1000] }))));
  }
}

/** GIF 的時間單位是 1/100 秒，最短 2；每一格都結束在最接近的時間，誤差才不會累積。 */
export function gifDelays(): (ms: number) => number {
  let [elapsed, shown] = [0, 0];
  return (ms) => {
    elapsed += ms;
    const delay = Math.max(2, Math.round(elapsed / 10) - shown);
    shown += delay;
    return delay;
  };
}

/** 半透明與透明的地方填上底色。 */
function fill(pixels: Uint8ClampedArray, color: string): void {
  const under = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  for (let at = 0; at < pixels.length; at += 4) {
    const alpha = pixels[at + 3]! / 255;
    if (alpha === 1) continue;
    for (let channel = 0; channel < 3; channel++) pixels[at + channel] = pixels[at + channel]! * alpha + under[channel]! * (1 - alpha);
    pixels[at + 3] = 255;
  }
}

/** 把同樣大小的畫面存成 WebP，依序減少顏色直到不超過上限；只有一格時是一般的圖片。給不能自己存 WebP 的瀏覽器用，在 Worker 裡執行。 */
export async function encodeWebpFrames(
  engine: MediaWasmEngine, frames: ReadonlyArray<Uint8ClampedArray<ArrayBuffer>>, size: Size, { seconds, plays }: WebpTiming, maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const timeOf = (index: number) => Math.round((index * seconds * 1000) / frames.length);
  for (const colors of [null, 256, 128, 64, 32, 16]) {
    const table = colors === null ? null : buildColorTable(frames, colors);
    const writer = new WebpWriter(size, plays, engine, false);
    for (const [index, frame] of frames.entries()) {
      // 會動時，抖色的雜點每一格都不同，反而讓沒有動的地方也變了。
      const pixels = table ? paint(table, frames.length > 1 ? table.apply(frame) : table.dither(frame, size.width)) : frame;
      await writer.add({ pixels, ms: timeOf(index + 1) - timeOf(index) });
      if (writer.bytes > maxBytes) break;
    }
    if (writer.bytes > maxBytes) continue;
    const file = await writer.finish();
    if (file.length <= maxBytes) return file;
  }
  throw new Error('畫面太複雜，檔案超過上限');
}

/** 換成另一種會動的圖片。`onProgress` 收到 0 到 99。在 Worker 裡執行。 */
export async function convertMoving(
  engine: MediaWasmEngine, bytes: Uint8Array<ArrayBuffer>, { target, quality, plays, background }: MovingSettings, onProgress: (percent: number) => void, read?: ReadPicture,
): Promise<{ bytes: Uint8Array<ArrayBuffer>; info: MovingInfo }> {
  const source = inspectMoving(engine, bytes);
  const { width, height, frames } = source;
  const times = plays ?? source.plays;
  let done = 0;
  /** PNG 要先看過所有的顏色。 */
  const total = frames * (target === 'png' ? 2 : 1);
  const step = () => onProgress(Math.min(99, Math.floor((++done / total) * 100)));

  if (target === 'gif') {
    engine.beginGif(width, height, { background: null, dither: true, plays: frames > 1 ? times : 1 });
    const delayOf = gifDelays();
    for await (const { pixels, ms } of movingFrames(engine, bytes, read)) {
      if (background !== null) fill(pixels, background);
      engine.addGifFrame(new Uint8Array(pixels.buffer), delayOf(ms));
      step();
    }
    const gif = engine.finishGif() as Uint8Array<ArrayBuffer>;
    return { bytes: gif, info: inspectMoving(engine, gif) };
  }

  let writer: Writer;
  if (target === 'webp') writer = new WebpWriter(source, times, engine, quality === 'small');
  else {
    const colors = new ColorList(256);
    // 多一種透明，沒有變的像素才能省略。
    let few = colors.add(new Uint8ClampedArray(4));
    for await (const { pixels } of movingFrames(engine, bytes, read)) {
      few = few && colors.add(pixels);
      if (!few) break;
      step();
    }
    done = frames;
    writer = new PngWriter(source, times, few ? colors.table() : null);
  }
  for await (const frame of movingFrames(engine, bytes, read)) {
    await writer.add(frame);
    step();
  }
  const result = await writer.finish();
  return { bytes: result, info: inspectMoving(engine, result) };
}
