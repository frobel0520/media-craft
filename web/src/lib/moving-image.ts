import type { Box } from './crop-box';
import type { GifEdit } from './gif-edit';
import { joinBytes, PNG_SIGNATURE, pngChunk, u32 } from './png';
import { UPRIGHT } from './turn';
import type { MediaWasmEngine } from './wasm-client';
import { webpChunk, webpFile, webpHeader } from './webp-anim';

export type MovingKind = 'gif' | 'webp' | 'png';

export interface MovingInfo {
  kind: MovingKind;
  width: number;
  height: number;
  frames: number;
  durationMs: number;
  /** 播放幾次；0 是一直重複。 */
  plays: number;
  /** 可能有透明的地方。 */
  transparent: boolean;
  /** 只有 WebP 才有：畫面是用會略降畫質的方式存的。 */
  lossy?: boolean;
}

/** 檔案裡的一格：只有一部分的畫面，要疊在前面的畫面上。 */
interface Part {
  area: Box;
  ms: number;
  /** 半透明的地方和原本的畫面混合；false 是整個範圍都換掉。 */
  blends: boolean;
  /** 輪到下一格之前：留著、清空這個範圍，或變回畫這一格之前的樣子。 */
  after: 'keep' | 'clear' | 'restore';
  /** 這一格做成單獨的圖片，瀏覽器才讀得懂。 */
  file: Uint8Array<ArrayBuffer>;
}

type Parsed = Omit<MovingInfo, 'frames' | 'durationMs'> & { parts: Part[] };

/** 瀏覽器會把太短的格放慢成 0.1 秒，照著做才會一樣快。 */
const showFor = (ms: number) => (ms <= 10 ? 100 : Math.round(ms));
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const nameAt = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
const three = (bytes: Uint8Array, at: number) => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);

export function movingKind(bytes: Uint8Array): MovingKind | null {
  if (nameAt(bytes, 0) === 'GIF8') return 'gif';
  if (nameAt(bytes, 0) === 'RIFF' && nameAt(bytes, 8) === 'WEBP') return 'webp';
  return PNG_SIGNATURE.every((value, at) => bytes[at] === value) ? 'png' : null;
}

/** RIFF 的每個區塊；檔案不完整時，最後一塊到檔尾為止。 */
export function* riffChunks(bytes: Uint8Array, from: number): Generator<{ type: string; data: Uint8Array }> {
  const view = viewOf(bytes);
  for (let at = from; at + 8 <= bytes.length;) {
    const length = view.getUint32(at + 4, true);
    yield { type: nameAt(bytes, at), data: bytes.subarray(at + 8, at + 8 + length) };
    at += 8 + length + (length % 2);
  }
}

/** 不會動的 WebP 把寬高寫在畫面資料裡。 */
function stillWebpSize(type: string, data: Uint8Array): { width: number; height: number; transparent: boolean } {
  const view = viewOf(data);
  if (type === 'VP8L') {
    const bits = view.getUint32(1, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, transparent: Boolean((bits >>> 28) & 1) };
  }
  return { width: view.getUint16(6, true) & 0x3fff, height: view.getUint16(8, true) & 0x3fff, transparent: false };
}

function parseWebp(bytes: Uint8Array<ArrayBuffer>): Parsed {
  const chunks = [...riffChunks(bytes, 12)];
  const header = chunks.find(({ type }) => type === 'VP8X')?.data;
  const moves = header && (header[0]! & 2) !== 0;
  if (!moves) {
    const picture = chunks.find(({ type }) => type === 'VP8 ' || type === 'VP8L')!;
    const { width, height, transparent } = stillWebpSize(picture.type, picture.data);
    return {
      kind: 'webp', width, height, plays: 1, transparent: transparent || chunks.some(({ type }) => type === 'ALPH'), lossy: picture.type === 'VP8 ',
      parts: [{ area: { x: 0, y: 0, width, height }, ms: 0, blends: false, after: 'keep', file: bytes }],
    };
  }
  const plays = chunks.find(({ type }) => type === 'ANIM')?.data;
  let lossy = false;
  const parts = chunks.filter(({ type, data }) => type === 'ANMF' && data.length > 16).map(({ data }): Part => {
    const size = { width: three(data, 6) + 1, height: three(data, 9) + 1 };
    const picture = [...riffChunks(data, 16)].filter(({ type }) => ['ALPH', 'VP8 ', 'VP8L'].includes(type));
    const softEdges = picture.some(({ type }) => type === 'ALPH');
    lossy ||= picture.some(({ type }) => type === 'VP8 ');
    return {
      area: { x: three(data, 0) * 2, y: three(data, 3) * 2, ...size }, ms: three(data, 12), blends: !(data[15]! & 2), after: data[15]! & 1 ? 'clear' : 'keep',
      file: webpFile([...(softEdges ? [webpHeader(0x10, size)] : []), ...picture.map(({ type, data: content }) => webpChunk(type, content))]),
    };
  });
  return {
    kind: 'webp', width: three(header, 4) + 1, height: three(header, 7) + 1, plays: plays ? viewOf(plays).getUint16(4, true) : 0,
    transparent: (header[0]! & 16) !== 0, lossy, parts,
  };
}

export function* pngChunks(bytes: Uint8Array): Generator<{ type: string; data: Uint8Array }> {
  const view = viewOf(bytes);
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = view.getUint32(at);
    yield { type: nameAt(bytes, at + 4), data: bytes.subarray(at + 8, at + 8 + length) };
    at += 12 + length;
  }
}

/** 顏色表與色彩資訊，每一格都要有。 */
const PNG_SHARED = ['PLTE', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT'];

function parsePng(bytes: Uint8Array<ArrayBuffer>): Parsed {
  const chunks = [...pngChunks(bytes)];
  const header = chunks[0]!.data;
  const [width, height] = [viewOf(header).getUint32(0), viewOf(header).getUint32(4)];
  const transparent = header[9]! >= 4 || chunks.some(({ type }) => type === 'tRNS');
  const control = chunks.find(({ type }) => type === 'acTL')?.data;
  if (!control) {
    return { kind: 'png', width, height, plays: 1, transparent, parts: [{ area: { x: 0, y: 0, width, height }, ms: 0, blends: false, after: 'keep', file: bytes }] };
  }
  const shared = chunks.filter(({ type }) => PNG_SHARED.includes(type)).map(({ type, data }) => pngChunk(type, data));
  const frames: Array<{ control: Uint8Array; data: Uint8Array[] }> = [];
  for (const { type, data } of chunks) {
    if (type === 'fcTL') frames.push({ control: data, data: [] });
    // 第一個 fcTL 之前的 IDAT 是給不支援動畫的程式看的，不屬於動畫。
    else if (type === 'IDAT') frames.at(-1)?.data.push(data);
    else if (type === 'fdAT') frames.at(-1)?.data.push(data.subarray(4));
  }
  const parts = frames.filter(({ data }) => data.length).map(({ control: data, data: content }, index): Part => {
    const view = viewOf(data);
    const area = { width: view.getUint32(4), height: view.getUint32(8), x: view.getUint32(12), y: view.getUint32(16) };
    const after = (['keep', 'clear', 'restore'] as const)[data[24]!] ?? 'keep';
    return {
      area, ms: (view.getUint16(20) * 1000) / (view.getUint16(22) || 100), blends: data[25] === 1,
      after: index === 0 && after === 'restore' ? 'clear' : after,
      file: joinBytes([
        PNG_SIGNATURE, pngChunk('IHDR', joinBytes([u32(area.width, area.height), header.subarray(8, 13)])), ...shared, pngChunk('IDAT', joinBytes(content)), pngChunk('IEND', []),
      ]),
    };
  });
  return { kind: 'png', width, height, plays: viewOf(control).getUint32(4), transparent, parts };
}

const NAMES: Record<MovingKind, string> = { gif: 'GIF', webp: 'WebP', png: 'PNG' };

function parse(bytes: Uint8Array<ArrayBuffer>, kind: 'webp' | 'png'): Parsed {
  let parsed: Parsed | null = null;
  try {
    parsed = kind === 'webp' ? parseWebp(bytes) : parsePng(bytes);
  } catch {
    // 讀到檔案外面或缺少必要的部分，下面一起說明。
  }
  if (!parsed?.parts.length || !parsed.width || !parsed.height) throw new Error(`無法讀取這個 ${NAMES[kind]}，檔案可能損壞`);
  return parsed;
}

/** GIF 顏色表的大小，寫在旗標的最後三個位元。 */
export const gifTableBytes = (flags: number): number => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);

/** GIF 裡記錄重播次數的區塊，`again` 是播完之後再播幾次。 */
export function* gifRepeats(bytes: Uint8Array): Generator<{ start: number; end: number; again: number }> {
  for (let at = 13 + gifTableBytes(bytes[10]!); at < bytes.length;) {
    const start = at;
    if (bytes[at] === 0x2c) at += 11 + gifTableBytes(bytes[at + 9]!);
    else if (bytes[at] === 0x21) at += 2;
    else return;
    const data = at;
    while (bytes[at]) at += bytes[at]! + 1;
    at++;
    const isApp = bytes[start] === 0x21 && bytes[start + 1] === 0xff && bytes[data] === 11;
    if (!isApp || !['NETSCAPE2.0', 'ANIMEXTS1.0'].includes(String.fromCharCode(...bytes.subarray(data + 1, data + 12))) || bytes[data + 12] !== 3 || bytes[data + 13] !== 1) continue;
    yield { start, end: at, again: bytes[data + 14]! | (bytes[data + 15]! << 8) };
  }
}

/** 沒有記重播次數就是只播一次。 */
export function gifPlays(bytes: Uint8Array): number {
  const again = gifRepeats(bytes).next().value?.again;
  return again === undefined ? 1 : again && again + 1;
}

export const kindOf = (bytes: Uint8Array): MovingKind => {
  const kind = movingKind(bytes);
  if (!kind) throw new Error('只能處理 GIF、WebP 與 PNG');
  return kind;
};

export function inspectMoving(engine: MediaWasmEngine, bytes: Uint8Array<ArrayBuffer>): MovingInfo {
  const kind = kindOf(bytes);
  if (kind === 'gif') {
    const { width, height, frames, durationMs, transparent = false } = engine.inspectGif(bytes);
    return { kind, width, height, frames, durationMs, plays: gifPlays(bytes), transparent };
  }
  const { parts, ...info } = parse(bytes, kind);
  return { ...info, frames: parts.length, durationMs: parts.length > 1 ? parts.reduce((sum, { ms }) => sum + showFor(ms), 0) : 0 };
}

export interface MovingFrame {
  /** 完整的畫面，每 4 個位元組是一個 RGBA。 */
  pixels: Uint8ClampedArray<ArrayBuffer>;
  ms: number;
}

const WHOLE_GIF: GifEdit = { area: null, turn: UPRIGHT, frames: null, order: 'forward', speed: 1, layers: [] };

/** 把一格疊到畫面上。 */
export function layOver(canvas: Uint8ClampedArray, canvasWidth: number, pixels: Uint8ClampedArray, area: Box, blends: boolean): void {
  const columns = Math.min(area.width, canvasWidth - area.x);
  const rows = Math.min(area.height, canvas.length / 4 / canvasWidth - area.y);
  for (let y = 0; y < rows; y++) {
    const from = y * area.width * 4;
    const to = ((area.y + y) * canvasWidth + area.x) * 4;
    if (!blends) {
      canvas.set(pixels.subarray(from, from + columns * 4), to);
      continue;
    }
    for (let at = 0; at < columns * 4; at += 4) {
      const alpha = pixels[from + at + 3]!;
      if (alpha === 0) continue;
      const under = alpha === 255 ? 0 : canvas[to + at + 3]! * (1 - alpha / 255);
      const total = alpha + under;
      for (let channel = 0; channel < 3; channel++) canvas[to + at + channel] = (pixels[from + at + channel]! * alpha + canvas[to + at + channel]! * under) / total;
      canvas[to + at + 3] = total;
    }
  }
}

/** 用瀏覽器讀出一張圖片的像素。 */
export type ReadPicture = (file: Blob, width: number, height: number) => Promise<Uint8ClampedArray>;

let sheet: OffscreenCanvasRenderingContext2D | null = null;
const readPicture: ReadPicture = async (file, width, height) => {
  const picture = await createImageBitmap(file);
  sheet ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
  if (sheet.canvas.width < width) sheet.canvas.width = width;
  if (sheet.canvas.height < height) sheet.canvas.height = height;
  sheet.clearRect(0, 0, width, height);
  sheet.drawImage(picture, 0, 0);
  picture.close();
  return sheet.getImageData(0, 0, width, height).data;
};

/** 讀到一半的樣子，之後可以從這裡接著讀。 */
export interface Place {
  next: number;
  canvas: Uint8ClampedArray<ArrayBuffer>;
}

/** 依序讀出 WebP 或 APNG 每一格完整的畫面。每一格都疊在前面的畫面上，所以只能往後讀，或回到存下來的地方。 */
export class MovingReader {
  readonly width: number;
  readonly height: number;
  /** 每一格停留多久（毫秒）。 */
  readonly times: readonly number[];
  /** 下一次讀出第幾格。 */
  next = 0;
  readonly #kind: 'webp' | 'png';
  readonly #parts: readonly Part[];
  readonly #read: ReadPicture;
  #canvas: Uint8ClampedArray<ArrayBuffer>;

  constructor(bytes: Uint8Array<ArrayBuffer>, kind: 'webp' | 'png', read: ReadPicture = readPicture) {
    const { width, height, parts } = parse(bytes, kind);
    [this.width, this.height, this.#kind, this.#parts, this.#read] = [width, height, kind, parts, read];
    this.times = parts.map(({ ms }) => showFor(ms));
    this.#canvas = new Uint8ClampedArray(width * height * 4);
  }

  get place(): Place {
    return { next: this.next, canvas: this.#canvas.slice() };
  }

  set place({ next, canvas }: Place) {
    this.next = next;
    this.#canvas = canvas.slice();
  }

  async read(): Promise<Uint8ClampedArray<ArrayBuffer>> {
    const { area, blends, after, file } = this.#parts[this.next]!;
    let pixels: Uint8ClampedArray;
    try {
      pixels = await this.#read(new Blob([file], { type: `image/${this.#kind}` }), area.width, area.height);
    } catch {
      throw new Error(this.#parts.length > 1 ? `第 ${this.next + 1} 格無法讀取，檔案可能損壞` : `無法讀取這個 ${NAMES[this.#kind]}，檔案可能損壞`);
    }
    this.next++;
    const [canvas, width] = [this.#canvas, this.width];
    const before = after === 'restore' ? canvas.slice() : null;
    layOver(canvas, width, pixels, area, blends);
    const picture = canvas.slice();
    if (before) this.#canvas = before;
    else if (after === 'clear') layOver(canvas, width, new Uint8ClampedArray(area.width * area.height * 4), area, false);
    return picture;
  }
}

/** 依序取出每一格完整的畫面。一次只留一格，格數多也不會用光記憶體。 */
export async function* movingFrames(engine: MediaWasmEngine, bytes: Uint8Array<ArrayBuffer>, read?: ReadPicture): AsyncGenerator<MovingFrame, void> {
  const kind = kindOf(bytes);
  if (kind === 'gif') {
    for (const { pixels, delay } of engine.gifFrames(bytes, WHOLE_GIF)) yield { pixels: new Uint8ClampedArray(pixels.buffer as ArrayBuffer), ms: delay * 10 };
    return;
  }
  const reader = new MovingReader(bytes, kind, read);
  for (const ms of reader.times) yield { pixels: await reader.read(), ms };
}
