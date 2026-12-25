import { changedArea } from './apng';
import type { Size } from './crop-box';
import { joinBytes } from './png';

const encoder = new TextEncoder();
const little = (value: number, bytes: number) => Array.from({ length: bytes }, (_, at) => (value >>> (8 * at)) & 255);

/** RIFF 的一個區塊；長度是奇數時補一個位元組。 */
export function webpChunk(type: string, data: ArrayLike<number>): Uint8Array {
  return joinBytes([encoder.encode(type), little(data.length, 4), data, data.length % 2 ? [0] : []]);
}

/** 加上檔頭，成為完整的 WebP。 */
export function webpFile(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const content = joinBytes([encoder.encode('WEBP'), ...parts]);
  return joinBytes([encoder.encode('RIFF'), little(content.length, 4), content]);
}

/** 寬高與特性：2 是會動，16 是有透明。 */
export const webpHeader = (flags: number, { width, height }: Size) => webpChunk('VP8X', [flags, 0, 0, 0, ...little(width - 1, 3), ...little(height - 1, 3)]);

/** 從瀏覽器輸出的靜態 WebP 拿出畫面資料（透明度與顏色），不要檔頭和其他資訊。 */
export function pictureOf(file: Uint8Array): Uint8Array {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const parts: Uint8Array[] = [];
  for (let at = 12; at + 8 <= file.length;) {
    const type = String.fromCharCode(...file.subarray(at, at + 4));
    const length = view.getUint32(at + 4, true);
    if (['ALPH', 'VP8 ', 'VP8L'].includes(type)) parts.push(webpChunk(type, file.subarray(at + 8, at + 8 + length)));
    at += 8 + length + (length % 2);
  }
  if (!parts.length) throw new Error('瀏覽器輸出的 WebP 沒有畫面');
  return joinBytes(parts);
}

export interface WebpTiming {
  /** 播一輪幾秒，每一格的時間相同。 */
  seconds: number;
  /** 播放幾次；0 是一直重複。 */
  plays: number;
}

export interface WebpFrame {
  /** 左上角的位置只能是偶數。 */
  area: { x: number; y: number } & Size;
  ms: number;
  /** 透明的地方留著原本的畫面；false 是整個範圍都換掉。 */
  blends: boolean;
  /** 畫面資料，見 `pictureOf`。 */
  picture: Uint8Array;
}

/** 組成會動的 WebP。每一格畫完都留著，給下一格用。`plays` 是 0 時一直重複。 */
export const animatedWebp = (size: Size, plays: number, frames: readonly WebpFrame[]) => webpFile([
  webpHeader(0x12, size),
  webpChunk('ANIM', [0, 0, 0, 0, ...little(plays, 2)]),
  ...frames.map(({ area: { x, y, width, height }, ms, blends, picture }) => webpChunk('ANMF', joinBytes([
    little(x / 2, 3), little(y / 2, 3), little(width - 1, 3), little(height - 1, 3), little(ms, 3), [blends ? 0 : 2], picture,
  ]))),
]);

/** 位置只能是偶數，所以往左上多取一點。 */
export function evenArea({ x, y, width, height }: { x: number; y: number } & Size): { x: number; y: number } & Size {
  return { x: x & ~1, y: y & ~1, width: width + (x & 1), height: height + (y & 1) };
}

/** 把一個範圍存成靜態的 WebP。 */
export type EncodeStill = (frame: ImageData, area: { x: number; y: number } & Size, quality: number) => Promise<Blob>;

async function encodeStill(frame: ImageData, { x, y, width, height }: { x: number; y: number } & Size, quality: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(frame, -x, -y);
  return canvas.convertToBlob({ type: 'image/webp', quality });
}

/** 用瀏覽器內建的功能壓縮一個範圍，只留畫面資料。 */
export async function browserPicture(frame: ImageData, area: { x: number; y: number } & Size, quality: number, still: EncodeStill = encodeStill): Promise<Uint8Array> {
  const blob = await still(frame, area, quality);
  if (blob.type !== 'image/webp') throw new Error('這個瀏覽器無法輸出 WebP，請改用 Chrome、Edge 或 Firefox');
  return pictureOf(new Uint8Array(await blob.arrayBuffer()));
}

/** 把同樣大小的畫面做成會動的 WebP。每一格只存和前一格不同的範圍。 */
export async function encodeAnimatedWebp(
  frames: readonly ImageData[], { seconds, plays }: WebpTiming, quality: number, signal?: AbortSignal, still?: EncodeStill,
): Promise<Uint8Array<ArrayBuffer>> {
  const { width, height } = frames[0]!;
  const words = ({ data }: ImageData) => new Uint32Array(data.buffer, data.byteOffset, data.length / 4);
  const timeOf = (index: number) => Math.round((index * seconds * 1000) / frames.length);
  const parts: WebpFrame[] = [];
  for (const [index, frame] of frames.entries()) {
    signal?.throwIfAborted();
    const area = index ? evenArea(changedArea(words(frames[index - 1]!), words(frame), frame)) : { x: 0, y: 0, width, height };
    parts.push({ area, ms: timeOf(index + 1) - timeOf(index), blends: false, picture: await browserPicture(frame, area, quality, still) });
  }
  return animatedWebp({ width, height }, plays, parts);
}

/** 依序降低品質，直到檔案小於上限。 */
export async function encodeWebpWithin(
  frames: readonly ImageData[], timing: WebpTiming, maxBytes: number, signal?: AbortSignal, still?: EncodeStill,
): Promise<Uint8Array<ArrayBuffer>> {
  for (const quality of [0.92, 0.8, 0.65, 0.5, 0.35, 0.2]) {
    const bytes = await encodeAnimatedWebp(frames, timing, quality, signal, still);
    if (bytes.length <= maxBytes) return bytes;
  }
  throw new Error('畫面太複雜，檔案超過上限');
}
