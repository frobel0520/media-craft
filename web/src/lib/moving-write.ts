import { animatedPng, changedArea, packArea, type ApngFrame } from './apng';
import { ColorList, type ColorTable } from './color-table';
import type { Box, Size } from './crop-box';
import type { MovingFrame, MovingKind } from './moving-image';
import { encodeLosslessPng } from './png';
import type { MediaWasmEngine } from './wasm-client';
import { animatedWebp, browserPicture, evenArea, webpChunk, webpFile, webpHeader, type WebpFrame } from './webp-anim';

/** 每個像素都不變，或用瀏覽器內建的功能壓得更小。 */
export type WebpQuality = 'exact' | 'small';

/** 檔案較小時的 WebP 品質。 */
export const SMALL_QUALITY = 0.75;
/** 拍攝的畫面，或原本就略降過畫質的 WebP 用的品質；後者每存一次都會再降一點。 */
export const FINE_QUALITY = 0.85;
/** 拍攝的畫面存成無損一定大很多，試過一次之後，這麼多格都不再試，省下一半以上的時間。 */
const PHOTOS = 10;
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
abstract class Writer implements MovingWriter {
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

export class WebpWriter extends Writer {
  readonly #frames: WebpFrame[] = [];
  readonly #engine: MediaWasmEngine;
  readonly #quality: number | null;
  /** 接下來幾格不必再試無損。 */
  #photos = 0;

  constructor(size: Size, plays: number, engine: MediaWasmEngine, quality: number | null) {
    super(size, plays);
    this.#engine = engine;
    this.#quality = quality;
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
    const small = this.#quality === null ? null : { bytes: await browserPicture(new ImageData(pixels, width, height), area, this.#quality), blends: false };
    const lossless = () => {
      const exact = (content: Uint8ClampedArray, blends: boolean) => ({ bytes: webpChunk('VP8L', this.#engine.encodeWebp(content, area.width)), blends });
      const changes = this.before && onlyChanges(this.before, pixels, width, area);
      return changes?.most ? exact(changes.pixels, true) : smaller(exact(cut(pixels, width, area), false), changes && exact(changes.pixels, true));
    };
    let best = small;
    if (!best || this.#photos-- <= 0) {
      const exact = lossless();
      if (small && small.bytes.length * 2 < exact.bytes.length) this.#photos = PHOTOS;
      best = smaller(exact, small);
    }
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

/** 一格一格加進去，最後變成一個檔案。 */
export interface MovingWriter {
  add(frame: MovingFrame): Promise<void>;
  finish(): Promise<Uint8Array<ArrayBuffer>>;
}

export interface MovingOutput {
  target: MovingKind;
  /** 只用在 WebP：瀏覽器壓縮的品質，0 到 1；null 是無損。 */
  quality: number | null;
  size: Size;
  /** 播放幾次，0 是一直重複。 */
  plays: number;
}

function gifWriter(engine: MediaWasmEngine, { width, height }: Size, plays: number): MovingWriter {
  engine.beginGif(width, height, { background: null, dither: true, plays });
  const delayOf = gifDelays();
  return {
    add: async ({ pixels, ms }) => engine.addGifFrame(new Uint8Array(pixels.buffer), delayOf(ms)),
    finish: async () => engine.finishGif() as Uint8Array<ArrayBuffer>,
  };
}

/** 畫面一邊產生一邊存成 GIF 或 WebP。APNG 要先看過所有的顏色，見 `writeMoving`。 */
export const openWriter = (engine: MediaWasmEngine, { target, quality, size, plays }: MovingOutput & { target: 'gif' | 'webp' }): MovingWriter => (
  target === 'gif' ? gifWriter(engine, size, plays) : new WebpWriter(size, plays, engine, quality));

/** 存成會動的圖片。`frames` 每次都從第一格開始，共 `count` 格；`onProgress` 收到 0 到 99。 */
export async function writeMoving(
  engine: MediaWasmEngine, { target, ...output }: MovingOutput, count: number, frames: () => AsyncIterable<MovingFrame>, onProgress: (percent: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  let done = 0;
  const total = count * (target === 'png' ? 2 : 1);
  const step = () => onProgress(Math.min(99, Math.floor((++done / total) * 100)));
  let writer: MovingWriter;
  if (target === 'png') {
    const colors = new ColorList(256);
    // 多一種透明，沒有變的像素才能省略。
    let few = colors.add(new Uint8ClampedArray(4));
    for await (const { pixels } of frames()) {
      few = few && colors.add(pixels);
      if (!few) break;
      step();
    }
    done = count;
    writer = new PngWriter(output.size, output.plays, few ? colors.table() : null);
  } else writer = openWriter(engine, { target, ...output });
  for await (const frame of frames()) {
    await writer.add(frame);
    step();
  }
  return writer.finish();
}
