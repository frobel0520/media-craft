import { concatTransformationMatrix, drawObject, PageSizes, popGraphicsState, pushGraphicsState, type PDFDocument, type PDFPage, type PDFRef } from 'pdf-lib';
import { decodeImage } from './decode-image';
import type { PdfImageSize } from './pdf-limits';
import { deflate, encodeLosslessPng, filterRows, joinBytes, PNG_SIGNATURE } from './png';

/** 要先解碼才放得進去的格式，像素太多會用光記憶體。JPEG 與一般的 PNG 直接放入，沒有這個上限。 */
const DECODE_MAX_PIXELS = 50_000_000;

/** 可以直接放進 PDF 的圖片。`data` 是壓縮過的內容，不必解開。 */
export interface RawPicture {
  width: number;
  height: number;
  /** 拍照方向，1–8；1 是不用轉。 */
  orientation: number;
  filter: 'DCTDecode' | 'FlateDecode';
  data: Uint8Array;
  bits: number;
  channels: 1 | 3;
  /** 用編號的顏色，每三個位元組一種。 */
  palette?: Uint8Array;
  /** 色彩描述檔；`packed` 是用 zlib 壓過的。 */
  profile?: { data: Uint8Array; packed: boolean };
  /** 每個像素的不透明度，一樣壓縮過。 */
  mask?: Uint8Array;
}

const text = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
const at16 = (bytes: Uint8Array, at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
const at32 = (bytes: Uint8Array, at: number) => at16(bytes, at) * 65536 + at16(bytes, at + 2);

/** 描述檔要和顏色的數量相符，不符的閱讀器會畫錯，寧可不帶。 */
const suits = (profile: Uint8Array, channels: number) => profile.length > 128 && text(profile, 16, 4) === (channels === 3 ? 'RGB ' : 'GRAY');

function readOrientation(exif: Uint8Array): number {
  const little = exif[0] === 0x49;
  const short = (at: number) => (little ? exif[at]! | (exif[at + 1]! << 8) : at16(exif, at));
  const start = little ? exif[4]! | (exif[5]! << 8) : at16(exif, 6);
  for (let index = 0, at = start + 2; index < short(start) && at + 12 <= exif.length; index++, at += 12) {
    if (short(at) === 0x0112) return short(at + 8) >= 1 && short(at + 8) <= 8 ? short(at + 8) : 1;
  }
  return 1;
}

/** 拿掉方向與描述檔的標記，改由 PDF 記錄。讀不懂或 PDF 不支援的種類回傳 null。 */
export function readJpeg(bytes: Uint8Array): RawPicture | null {
  if (at16(bytes, 0) !== 0xffd8) return null;
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  const profile: Array<{ order: number; data: Uint8Array }> = [];
  let orientation = 1;
  let frame: { width: number; height: number; channels: number } | null = null;
  for (let at = 2; at + 4 <= bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    const end = at + 2 + at16(bytes, at + 2);
    if (end > bytes.length) return null;
    // 影像資料從這裡開始，後面照搬。
    if (marker === 0xda) {
      if (!frame || (frame.channels !== 1 && frame.channels !== 3)) return null;
      const icc = joinBytes(profile.sort((a, b) => a.order - b.order).map(({ data }) => data));
      return {
        width: frame.width, height: frame.height, orientation, filter: 'DCTDecode', bits: 8, channels: frame.channels,
        data: joinBytes([...kept, bytes.subarray(at)]), ...(suits(icc, frame.channels) && { profile: { data: icc, packed: false } }),
      };
    }
    const body = bytes.subarray(at + 4, end);
    if (marker === 0xe1 && text(body, 0, 6) === 'Exif\0\0') orientation = readOrientation(body.subarray(6));
    else if (marker === 0xe2 && text(body, 0, 12) === 'ICC_PROFILE\0') profile.push({ order: body[12]!, data: body.subarray(14) });
    else kept.push(bytes.subarray(at, end));
    // 只有基本、延伸與漸進式三種放得進 PDF，而且每個顏色都是 8 位元。
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (marker > 0xc2 || body[0] !== 8) return null;
      frame = { height: at16(body, 1), width: at16(body, 3), channels: body[5]! };
      if (!frame.width || !frame.height) return null;
    }
    at = end;
  }
  return null;
}

/** 沒有透明、不是交錯存放的 PNG，內容和 PDF 用同一種壓縮。其他回傳 null。 */
export function readPng(bytes: Uint8Array): RawPicture | null {
  if (PNG_SIGNATURE.some((value, index) => bytes[index] !== value)) return null;
  const data: Uint8Array[] = [];
  let palette: Uint8Array | undefined;
  let profile: RawPicture['profile'];
  let header: Uint8Array | undefined;
  for (let at = 8; at + 12 <= bytes.length;) {
    const [length, type] = [at32(bytes, at), text(bytes, at + 4, 4)];
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (body.length < length) return null;
    if (type === 'IHDR') header = body;
    else if (type === 'PLTE') palette = body;
    else if (type === 'IDAT') data.push(body);
    else if (type === 'iCCP') profile = { data: body.subarray(body.indexOf(0) + 2), packed: true };
    else if (type === 'tRNS' || type === 'eXIf') return null;
    else if (type === 'IEND') break;
    at += length + 12;
  }
  const color = header?.[9];
  if (!header || header[12] !== 0 || !data.length || (color !== 0 && color !== 2 && !(color === 3 && palette))) return null;
  return {
    width: at32(header, 0), height: at32(header, 4), orientation: 1, filter: 'FlateDecode', data: joinBytes(data), bits: header[8]!,
    channels: color === 0 ? 1 : 3, ...(color === 3 && { palette }), ...(profile && { profile }),
  };
}

/** 看不見的像素換成旁邊看得見的顏色：閱讀器縮放時會把顏色和旁邊混在一起，原本的黑色會變成一圈灰邊。 */
export function bleed(colors: Uint8Array, mask: Uint8Array, width: number) {
  const height = mask.length / width;
  const filled: number[] = [];
  for (let row = 0; row < height; row++) {
    const start = row * width;
    let last = mask.subarray(start, start + width).findIndex((value) => value > 0);
    if (last < 0) continue;
    filled.push(row);
    for (let column = 0; column < width; column++) {
      if (mask[start + column]) last = column;
      else colors.copyWithin((start + column) * 3, (start + last) * 3, (start + last) * 3 + 3);
    }
  }
  // 整列都看不見的，抄最近的那一列。
  let next = 0;
  for (let row = 0; row < height && filled.length; row++) {
    while (next + 1 < filled.length && Math.abs(filled[next + 1]! - row) <= Math.abs(filled[next]! - row)) next++;
    const from = filled[next]! * width * 3;
    if (filled[next] !== row) colors.copyWithin(row * width * 3, from, from + width * 3);
  }
}

/** 把解碼後的像素放進 PDF；有透明時，顏色和不透明度分開存。 */
async function fromPixels(pixels: Uint8ClampedArray, width: number, height: number): Promise<RawPicture> {
  let clear = false;
  for (let at = 3; at < pixels.length && !clear; at += 4) clear = pixels[at] !== 255;
  if (!clear) return readPng(await encodeLosslessPng(pixels, { width, height }))!;
  const colors = new Uint8Array((pixels.length / 4) * 3);
  const mask = new Uint8Array(pixels.length / 4);
  for (let index = 0; index < mask.length; index++) {
    colors.set(pixels.subarray(index * 4, index * 4 + 3), index * 3);
    mask[index] = pixels[index * 4 + 3]!;
  }
  bleed(colors, mask, width);
  return {
    width, height, orientation: 1, filter: 'FlateDecode', bits: 8, channels: 3,
    data: await deflate(filterRows(colors, width * 3, 3)), mask: await deflate(filterRows(mask, width, 1)),
  };
}

async function decode(bytes: Uint8Array<ArrayBuffer>): Promise<RawPicture> {
  const bitmap = await decodeImage(new Blob([bytes]));
  try {
    const { width, height } = bitmap;
    if (width * height > DECODE_MAX_PIXELS) throw new Error('這種格式不能超過 5,000 萬像素，請先縮小或轉成 JPEG');
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('瀏覽器無法繪製圖片');
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    // PNG 維持每個像素不變；其他格式多半是照片，沒有透明時存成 JPEG 才不會大好幾倍。
    const picture = readPhoto(bytes) && await toJpeg(canvas, data);
    return picture || await fromPixels(data, width, height);
  } finally {
    bitmap.close();
  }
}

const readPhoto = (bytes: Uint8Array) => bytes[0] !== PNG_SIGNATURE[0] && text(bytes, 0, 2) !== 'BM';

async function toJpeg(canvas: OffscreenCanvas, pixels: Uint8ClampedArray): Promise<RawPicture | null> {
  for (let at = 3; at < pixels.length; at += 4) if (pixels[at] !== 255) return null;
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  return blob.type === 'image/jpeg' ? readJpeg(new Uint8Array(await blob.arrayBuffer())) : null;
}

/** 讀出可以放進 PDF 的圖片。JPEG 與一般的 PNG 不重新壓縮，畫質不變。`strip` 拿掉拍攝地點等資訊。 */
export async function readPicture(file: File, strip: (bytes: Uint8Array) => Uint8Array): Promise<RawPicture> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const picture = readPng(bytes) ?? readClean(bytes, strip) ?? await decode(bytes);
  if (picture.profile?.packed && !await fits(picture.profile.data, picture.channels)) delete picture.profile;
  return picture;
}

/** 檔頭有問題的 JPEG，瀏覽器可能還是讀得懂，所以改成解碼。 */
function readClean(bytes: Uint8Array, strip: (bytes: Uint8Array) => Uint8Array): RawPicture | null {
  try {
    return bytes[0] === 0xff ? readJpeg(strip(bytes)) : null;
  } catch {
    return null;
  }
}

/** 灰階的 PNG 有時帶著彩色的描述檔。 */
async function fits(packed: Uint8Array, channels: number): Promise<boolean> {
  try {
    const opened = new Blob([new Uint8Array(packed)]).stream().pipeThrough(new DecompressionStream('deflate'));
    return suits(new Uint8Array(await new Response(opened).arrayBuffer()), channels);
  } catch {
    return false;
  }
}

type Matrix = [number, number, number, number, number, number];

/** 圖片在 PDF 裡是左下角在原點、邊長 1 的正方形；換算成頁面上轉正後的位置。 */
export function placePicture(orientation: number, { x, y, width, height }: { x: number; y: number; width: number; height: number }): Matrix {
  const [right, top] = [x + width, y + height];
  switch (orientation) {
    case 2: return [-width, 0, 0, height, right, y];
    case 3: return [-width, 0, 0, -height, right, top];
    case 4: return [width, 0, 0, -height, x, top];
    case 5: return [0, -height, -width, 0, right, top];
    case 6: return [0, -height, width, 0, x, top];
    case 7: return [0, height, width, 0, x, y];
    case 8: return [0, height, -width, 0, right, y];
    default: return [width, 0, 0, height, x, y];
  }
}

const A4_MARGIN = 24;
const POINTS_PER_PIXEL = 72 / 96;

/** 頁面多大、圖片放在哪裡，單位是點。 */
export function picturePage(width: number, height: number, size: PdfImageSize) {
  if (size === 'original') {
    const page = { width: width * POINTS_PER_PIXEL, height: height * POINTS_PER_PIXEL };
    return { page, box: { x: 0, y: 0, ...page } };
  }
  const [short, long] = PageSizes.A4;
  const page = size === 'a4' && width > height ? { width: long, height: short } : { width: short, height: long };
  const scale = Math.min((page.width - A4_MARGIN * 2) / width, (page.height - A4_MARGIN * 2) / height);
  const [shownWidth, shownHeight] = [width * scale, height * scale];
  return { page, box: { x: (page.width - shownWidth) / 2, y: (page.height - shownHeight) / 2, width: shownWidth, height: shownHeight } };
}

/** 圖片自己一頁，依拍照方向轉正。 */
export function addPicturePage(output: PDFDocument, picture: RawPicture, size: PdfImageSize, profiles: Map<string, PDFRef>): PDFPage {
  const turned = picture.orientation >= 5;
  const [width, height] = turned ? [picture.height, picture.width] : [picture.width, picture.height];
  const { page, box } = picturePage(width, height, size);
  const added = output.addPage([page.width, page.height]);
  const name = added.node.newXObject('Im', embedPicture(output, picture, profiles));
  added.pushOperators(pushGraphicsState(), concatTransformationMatrix(...placePicture(picture.orientation, box)), drawObject(name), popGraphicsState());
  return added;
}

/** 把圖片加進文件，回傳可以畫在頁面上的參照。相同的描述檔只存一份。 */
export function embedPicture({ context }: PDFDocument, picture: RawPicture, profiles: Map<string, PDFRef>): PDFRef {
  const { width, height, bits, channels, data, filter, palette, profile, mask } = picture;
  const plain = channels === 1 ? 'DeviceGray' : 'DeviceRGB';
  const rows = (colors: number) => ({ Predictor: 15, Colors: colors, BitsPerComponent: bits, Columns: width });
  const image = (contents: Uint8Array, entries: Record<string, unknown>) => context.register(context.stream(contents, {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, BitsPerComponent: bits, ...entries,
  } as Parameters<typeof context.stream>[1]));

  let space: unknown = plain;
  if (profile) {
    const key = `${channels}:${profile.data.length}:${profile.data.subarray(0, 512).join()}`;
    if (!profiles.has(key)) {
      profiles.set(key, context.register(context.stream(profile.data, { N: channels, Alternate: plain, ...(profile.packed && { Filter: 'FlateDecode' }) })));
    }
    space = ['ICCBased', profiles.get(key)];
  }
  if (palette) space = ['Indexed', space, palette.length / 3 - 1, context.register(context.stream(palette))];
  return image(data, {
    ColorSpace: space, Filter: filter,
    ...(filter === 'FlateDecode' && { DecodeParms: rows(palette ? 1 : channels) }),
    ...(mask && { SMask: image(mask, { ColorSpace: 'DeviceGray', Filter: 'FlateDecode', DecodeParms: rows(1) }) }),
  });
}
