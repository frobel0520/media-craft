import type { Size } from './crop-box';
import { grayShades, inkColours, inksToRgb, labToXyz, profileKind, toShown, xyzToRgb } from './icc';
import { joinBytes } from './png';

/**
 * Photoshop 的 PSD 與 PSB。只讀最後面合併好的畫面，圖層跳過不讀，所以幾 GB 的檔案也不佔記憶體。
 * 格式是 Adobe 公開的 Photoshop File Formats Specification。
 */
export type PsdProblem = 'unknown' | 'damaged' | 'large' | 'packing' | 'colours' | 'layers';
export class PsdError extends Error {
  constructor(readonly problem: PsdProblem) {
    super(problem);
  }
}

export interface PsdPicture extends Size {
  pixels: Uint8ClampedArray<ArrayBuffer>;
  /** RGB 的描述檔。 */
  profile: Uint8Array<ArrayBuffer> | null;
  cmyk: boolean;
}

const MAX_PIXELS = 100_000_000;
const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);

/** 檔案裡的一段；超過結尾就是檔案不完整。 */
async function readPart(file: Blob, start: number, length: number): Promise<DataView<ArrayBuffer>> {
  if (start + length > file.size) throw new PsdError('damaged');
  return new DataView(await file.slice(start, start + length).arrayBuffer());
}

interface Header extends Size {
  /** PSB 的長度欄位是 8 個位元組。 */
  long: boolean;
  channels: number;
  depth: number;
  mode: number;
}

/** 每種色彩要用到幾個通道；多出來的才是透明度或使用者存的選取範圍。 */
const INKS: Partial<Record<number, number>> = { 0: 1, 1: 1, 2: 1, 3: 3, 4: 4, 8: 1, 9: 3 };
const [INDEXED, RGB, CMYK, MULTICHANNEL, LAB] = [2, 3, 4, 7, 9];

async function readHeader(file: Blob): Promise<Header> {
  if (file.size < 26) throw new PsdError('unknown');
  const view = await readPart(file, 0, 26);
  const version = view.getUint16(4);
  if (text(new Uint8Array(view.buffer, 0, 4)) !== '8BPS' || (version !== 1 && version !== 2)) throw new PsdError('unknown');
  const header = { long: version === 2, channels: view.getUint16(12), height: view.getUint32(14), width: view.getUint32(18), depth: view.getUint16(22), mode: view.getUint16(24) };
  if (header.width === 0 || header.height === 0 || header.channels === 0) throw new PsdError('damaged');
  if (header.width * header.height > MAX_PIXELS) throw new PsdError('large');
  return header;
}

/** 畫面以外的設定，例如描述檔。 */
function readResources(view: DataView<ArrayBuffer>): Map<number, Uint8Array<ArrayBuffer>> {
  const found = new Map<number, Uint8Array<ArrayBuffer>>();
  for (let at = 0; at + 12 <= view.byteLength;) {
    // 名稱連同長度湊成偶數。
    const name = (view.getUint8(at + 6) + 2) & ~1;
    if (at + 10 + name > view.byteLength) break;
    const [start, length] = [at + 10 + name, view.getUint32(at + 6 + name)];
    if (start + length > view.byteLength) break;
    found.set(view.getUint16(at + 4), new Uint8Array(view.buffer, view.byteOffset + start, length));
    at = start + length + (length & 1);
  }
  return found;
}

/** PSB 裡這幾種區塊的長度也是 8 個位元組。 */
const LONG_BLOCKS = ['LMsk', 'Lr16', 'Lr32', 'Layr', 'Mt16', 'Mt32', 'Mtrn', 'Alph', 'FMsk', 'lnk2', 'FEid', 'FXid', 'PxSD'];

/** 合併好的畫面有沒有透明度；寫在圖層那一段，圖層數是負的就是有。 */
async function hasTransparency(file: Blob, start: number, length: number, long: boolean): Promise<boolean> {
  const end = Math.min(start + length, file.size);
  const field = long ? 8 : 4;
  const readLength = async (at: number, bytes: number) => {
    if (at + bytes > end) return Infinity;
    const view = await readPart(file, at, bytes);
    return bytes === 8 ? Number(view.getBigUint64(0)) : view.getUint32(0);
  };
  const isNegative = async (at: number) => at + 2 <= end && (await readPart(file, at, 2)).getInt16(0) < 0;
  const layers = await readLength(start, field);
  if (layers >= 2 && await isNegative(start + field)) return true;
  let at = start + field + layers;
  at += 4 + await readLength(at, 4);
  // 16 與 32 位元的圖層放在後面的區塊裡。
  while (at + 12 <= end) {
    const head = await readPart(file, at, 8);
    const [mark, key] = [text(new Uint8Array(head.buffer, 0, 4)), text(new Uint8Array(head.buffer, 4, 4))];
    if (mark !== '8BIM' && mark !== '8B64') return false;
    if (key === 'Mtrn' || key === 'Mt16' || key === 'Mt32') return true;
    const bytes = long && LONG_BLOCKS.includes(key) ? 8 : 4;
    const size = await readLength(at + 8, bytes);
    if ((key === 'Lr16' || key === 'Lr32' || key === 'Layr') && await isNegative(at + 8 + bytes)) return true;
    at += 8 + bytes + Math.ceil(size / 4) * 4;
  }
  return false;
}

/** 把一列解開。負數是下一個位元組重複幾次，正數是後面照抄幾個。 */
function unpackRow(from: Uint8Array, start: number, end: number, to: Uint8Array): void {
  let [at, out] = [start, 0];
  while (at < end && out < to.length) {
    const count = from[at++]!;
    if (count < 128) {
      const length = Math.min(count + 1, end - at, to.length - out);
      if (length < 16) for (let index = 0; index < length; index++) to[out + index] = from[at + index]!;
      else to.set(from.subarray(at, at + length), out);
      at += count + 1;
      out += length;
    } else if (count > 128) {
      const length = Math.min(257 - count, to.length - out);
      const value = from[at++]!;
      for (let index = 0; index < length; index++) to[out + index] = value;
      out += length;
    }
  }
  to.fill(0, out);
}

/** 32 位元的圖存的是光線的強度，不是眼睛看到的明暗。 */
const BRIGHTNESS = Uint8Array.from({ length: 4097 }, (_, at) => Math.round(toShown(at / 4096)));

/** 一列換成每個像素一個位元組，寫進 `to` 每四格的一格。 */
function placeRow(row: Uint8Array<ArrayBuffer>, depth: number, light: boolean, to: Uint8ClampedArray, at: number, width: number, step: number): void {
  if (depth === 8) for (let x = 0; x < width; x++) to[at + x * step] = row[x]!;
  else if (depth === 16) for (let x = 0; x < width; x++) to[at + x * step] = (((row[x * 2]! << 8) | row[x * 2 + 1]!) * 255 + 32767) / 65535 | 0;
  else if (depth === 1) for (let x = 0; x < width; x++) to[at + x * step] = (row[x >> 3]! >> (7 - (x & 7))) & 1 ? 0 : 255;
  else {
    const view = new DataView(row.buffer, row.byteOffset);
    for (let x = 0; x < width; x++) {
      const value = Math.min(1, Math.max(0, view.getFloat32(x * 4) || 0));
      to[at + x * step] = !light ? value * 255 : value < 0.02 ? toShown(value) : BRIGHTNESS[Math.round(value * 4096)]!;
    }
  }
}

/** Lab 換成 sRGB；相鄰的像素常常一樣，不必重算。 */
function labToRgb(pixels: Uint8ClampedArray): void {
  let last = -1;
  let colour = [0, 0, 0];
  for (let at = 0; at < pixels.length; at += 4) {
    const key = (pixels[at]! << 16) | (pixels[at + 1]! << 8) | pixels[at + 2]!;
    if (key !== last) colour = xyzToRgb(...labToXyz(pixels[at]! / 2.55, pixels[at + 1]! - 128, pixels[at + 2]! - 128));
    last = key;
    pixels[at] = colour[0]!;
    pixels[at + 1] = colour[1]!;
    pixels[at + 2] = colour[2]!;
  }
}

/**
 * Photoshop 把半透明的顏色和白色混在一起存，要還原才不會有一圈白邊。
 * 有些軟體存的是原本的顏色：混過白色的一定不會比「255 減透明度」暗，有很多比它暗就是沒混過。
 * 印刷用的顏色占滿四格，透明度另外放在 `alpha`。
 */
export function removeWhite(pixels: Uint8ClampedArray, white: readonly number[] = [255, 255, 255], alpha?: Uint8ClampedArray | null): void {
  const opacity = (at: number) => (alpha ? alpha[at >> 2]! : pixels[at + 3]!);
  let [partial, darker] = [0, 0];
  for (let at = 0; at < pixels.length; at += 4) {
    const opaque = opacity(at);
    if (opaque === 0 || opaque === 255) continue;
    partial++;
    if (pixels[at]! < 253 - opaque) darker++;
  }
  if (darker > partial / 100) return;
  for (let at = 0; at < pixels.length; at += 4) {
    const opaque = opacity(at);
    if (opaque === 0 || opaque === 255) continue;
    for (let part = 0; part < white.length; part++) pixels[at + part] = (pixels[at + part]! * 255 - white[part]! * (255 - opaque)) / opaque;
  }
}

/** `loadInks` 給沒有附描述檔的 CMYK 用。 */
export async function readPsd(file: Blob, loadInks: () => Promise<Uint8Array<ArrayBuffer>>, onProgress: (share: number) => void = () => {}): Promise<PsdPicture> {
  const { long, channels, width, height, depth, mode } = await readHeader(file);
  const inks = mode === MULTICHANNEL ? (channels >= 4 ? 4 : channels === 3 ? 3 : 1) : INKS[mode];
  if (!inks || channels < inks || ![1, 8, 16, 32].includes(depth) || (mode === INDEXED && depth !== 8)) throw new PsdError('colours');

  const colours = (await readPart(file, 26, 4)).getUint32(0);
  const resourcesAt = 30 + colours;
  const resourcesLength = (await readPart(file, resourcesAt, 4)).getUint32(0);
  const resources = readResources(await readPart(file, resourcesAt + 4, resourcesLength));
  const layersAt = resourcesAt + 4 + resourcesLength;
  const field = long ? 8 : 4;
  const layersField = await readPart(file, layersAt, field);
  const layersLength = long ? Number(layersField.getBigUint64(0)) : layersField.getUint32(0);
  const clear = channels > inks && layersLength > 0 && await hasTransparency(file, layersAt + field, layersLength, long);

  // 存檔時可以選擇不放合併的畫面，這時最後面是一張說明用的圖。
  const version = resources.get(1057);
  if (version && version.length > 4 && version[4] === 0) throw new PsdError('layers');

  let at = layersAt + field + layersLength;
  const packing = (await readPart(file, at, 2)).getUint16(0);
  if (packing > 1) throw new PsdError(packing > 3 ? 'damaged' : 'packing');
  at += 2;
  const rowBytes = Math.ceil((width * depth) / 8);
  // 每一列壓縮後有多長，全部通道的都寫在最前面。
  const unit = long ? 4 : 2;
  const lengths = packing === 1 ? await readPart(file, at, height * channels * unit) : null;
  at += lengths?.byteLength ?? 0;

  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  const alpha = clear && inks === 4 ? new Uint8ClampedArray(width * height) : null;
  const wanted = inks + (clear ? 1 : 0);
  const unpacked = new Uint8Array(rowBytes);
  for (let channel = 0; channel < wanted; channel++) {
    const rows = lengths && Array.from({ length: height }, (_, row) => (long ? lengths.getUint32((channel * height + row) * 4) : lengths.getUint16((channel * height + row) * 2)));
    const size = rows ? rows.reduce((sum, row) => sum + row, 0) : rowBytes * height;
    // 最後少了一點還是看得到，不必整張放棄。
    const bytes = new Uint8Array(await file.slice(at, at + size).arrayBuffer());
    if (bytes.length < size && channel === 0) throw new PsdError('damaged');
    at += size;
    const isAlpha = channel === inks;
    const target = isAlpha && alpha ? alpha : pixels;
    const step = target === alpha ? 1 : 4;
    const place = target === alpha ? 0 : isAlpha ? 3 : channel;
    for (let row = 0, from = 0; row < height; row++) {
      const end = from + (rows ? rows[row]! : rowBytes);
      if (rows) unpackRow(bytes, from, Math.min(end, bytes.length), unpacked);
      else unpacked.fill(0).set(bytes.subarray(from, end));
      placeRow(unpacked, depth, !isAlpha, target, row * width * step + place, width, step);
      from = end;
    }
    onProgress((channel + 1) / (wanted + 1));
  }

  const profile = resources.get(1039);
  if (clear) removeWhite(pixels, mode === LAB ? [255, 128, 128] : inks === 4 ? [255, 255, 255, 255] : undefined, alpha);
  if (mode === INDEXED) {
    const table = new Uint8Array((await readPart(file, 30, Math.min(colours, 768))).buffer);
    const hidden = resources.get(1047);
    const none = hidden && hidden.length >= 2 ? (hidden[0]! << 8) | hidden[1]! : -1;
    if (table.length < 768) throw new PsdError('colours');
    for (let pixel = 0; pixel < pixels.length; pixel += 4) {
      const index = pixels[pixel]!;
      for (let part = 0; part < 3; part++) pixels[pixel + part] = table[part * 256 + index]!;
      if (index === none) pixels[pixel + 3] = 0;
    }
  } else if (inks === 1) {
    const shades = depth < 32 && profile ? grayShades(profile) : null;
    for (let pixel = 0; pixel < pixels.length; pixel += 4) pixels[pixel] = pixels[pixel + 1] = pixels[pixel + 2] = shades ? shades[pixels[pixel]!]! : pixels[pixel]!;
  } else if (inks === 4) {
    // 存的是「沒有墨水的程度」。
    for (let value = 0; value < pixels.length; value++) pixels[value] = 255 - pixels[value]!;
    inksToRgb(pixels, (profile && inkColours(profile)) ?? inkColours(await loadInks())!);
    if (alpha) for (let pixel = 0; pixel < alpha.length; pixel++) pixels[pixel * 4 + 3] = alpha[pixel]!;
  } else if (mode === LAB) labToRgb(pixels);

  return { width, height, pixels, cmyk: mode === CMYK, profile: mode === RGB && depth < 32 && profile && profileKind(profile) === 'RGB ' ? joinBytes([profile]) : null };
}
