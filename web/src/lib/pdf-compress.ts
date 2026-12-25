import {
  decodePDFRawStream, ParseSpeeds, PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream,
  type PDFContext, type PDFObject,
} from 'pdf-lib';
import { describePdfFailure } from './pdf-files';
import type { PdfCompressLevel } from './pdf-limits';

/** 圖片放滿整頁時的解析度上限，以及重新存成 JPEG 的品質。 */
const LEVELS: Record<PdfCompressLevel, { dpi: number; quality: number }> = {
  clear: { dpi: 200, quality: 0.85 },
  balanced: { dpi: 150, quality: 0.72 },
  small: { dpi: 100, quality: 0.55 },
};
/** 小圖示省不了多少，略過比較快。 */
const MIN_IMAGE_BYTES = 8 * 1024;
/** 解開後每像素 4 位元組，太大的圖留著原樣，避免記憶體不足。 */
const MAX_IMAGE_PIXELS = 80_000_000;
/** 至少要小一成才換掉，不為了一點點空間犧牲畫質。 */
const WORTHWHILE = 0.9;

export type PdfImageSource = { width: number; height: number } & (
  | { type: 'jpeg'; bytes: Uint8Array }
  | { type: 'pixels'; rgba: Uint8ClampedArray<ArrayBuffer> }
);
/** 把圖片縮成指定尺寸並存成 JPEG。 */
export type JpegEncoder = (source: PdfImageSource, width: number, height: number, quality: number) => Promise<Uint8Array>;

const name = (value: string) => PDFName.of(value);

/**
 * 只留下解碼需要的區段。PDF 不看照片方向與內嵌色彩設定，瀏覽器卻會套用，
 * 不先拿掉的話，圖片會轉向或變色。
 */
export function bareJpeg(bytes: Uint8Array): { bytes: Uint8Array; width: number; height: number; components: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const kept = [bytes.subarray(0, 2)];
  let size: { width: number; height: number; components: number } | null = null;
  for (let at = 2; at + 4 <= bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xda) {
      if (!size) return null;
      kept.push(bytes.subarray(at));
      const whole = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0));
      let offset = 0;
      for (const part of kept) {
        whole.set(part, offset);
        offset += part.length;
      }
      return { bytes: whole, ...size };
    }
    const end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
    if (end < at + 4 || end > bytes.length) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      size = {
        height: (bytes[at + 5] << 8) | bytes[at + 6],
        width: (bytes[at + 7] << 8) | bytes[at + 8],
        components: bytes[at + 9],
      };
    }
    const isExtra = marker === 0xfe || (marker >= 0xe1 && marker <= 0xef && marker !== 0xee);
    if (!isExtra) kept.push(bytes.subarray(at, end));
    at = end;
  }
  return null;
}

/** 還原壓縮前的差值編碼（PDF 32000-1 §7.4.4.4），只處理每色 8 位元。資料不完整時回傳 null。 */
export function undoPredictor(data: Uint8Array, predictor: number, columns: number, rows: number, colors: number): Uint8Array | null {
  const stride = columns * colors;
  if (predictor === 1) return data.length < stride * rows ? null : data;
  const png = predictor >= 10;
  if ((!png && predictor !== 2) || data.length < (stride + (png ? 1 : 0)) * rows) return null;
  const out = new Uint8Array(stride * rows);
  for (let row = 0; row < rows; row++) {
    const start = row * stride;
    const from = png ? row * (stride + 1) + 1 : start;
    const filter = png ? data[from - 1] : 1;
    if (filter > 4) return null;
    for (let i = 0; i < stride; i++) {
      const left = i >= colors ? out[start + i - colors] : 0;
      const up = row ? out[start + i - stride] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const corner = row && i >= colors ? out[start + i - stride - colors] : 0;
        const estimate = left + up - corner;
        const [a, b, c] = [Math.abs(estimate - left), Math.abs(estimate - up), Math.abs(estimate - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[start + i] = data[from + i] + guess;
    }
  }
  return out;
}

/** 圖片最多只會放滿一頁，超過這個尺寸的像素看不出差別。直的橫的都有可能，所以長邊對長邊。 */
export function fitImage(width: number, height: number, page: { long: number; short: number }, dpi: number) {
  const scale = Math.min(1, (page.long * dpi) / 72 / Math.max(width, height), (page.short * dpi) / 72 / Math.min(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const numberOf = (value: PDFObject | undefined) => (value instanceof PDFNumber ? value.asNumber() : undefined);

/** 灰階是 1，彩色是 3；印刷用的 CMYK、色盤等其他格式一律不動。 */
function countColors(space: PDFObject | undefined, context: PDFContext): 1 | 3 | null {
  const kind = space instanceof PDFArray && space.size() ? space.lookup(0) : space;
  if (kind === name('DeviceRGB') || kind === name('CalRGB')) return 3;
  if (kind === name('DeviceGray') || kind === name('CalGray')) return 1;
  if (kind !== name('ICCBased') || !(space instanceof PDFArray)) return null;
  const profile = context.lookup(space.get(1));
  const count = profile instanceof PDFStream ? numberOf(profile.dict.lookup(name('N'))) : null;
  return count === 1 || count === 3 ? count : null;
}

function listOf(value: PDFObject | undefined): Array<PDFObject | undefined> {
  if (value === undefined) return [];
  return value instanceof PDFArray ? value.asArray().map((_, index) => value.lookup(index)) : [value];
}

/** 內容就是看到的顏色：每色 8 位元的灰階或彩色，沒有對調、沒有以顏色當透明，也沒有和透明度混合。其他圖片回傳 null。 */
export function plainColors({ dict }: PDFRawStream, context: PDFContext): 1 | 3 | null {
  const colors = countColors(dict.lookup(name('ColorSpace')), context);
  const bits = numberOf(dict.lookup(name('BitsPerComponent')));
  const mask = dict.lookup(name('SMask'));
  const decode = dict.lookup(name('Decode'));
  const plain = decode === undefined || (decode instanceof PDFArray && listOf(decode).every((value, index) => numberOf(value) === index % 2));
  return !colors || bits !== 8 || !plain || dict.lookup(name('ImageMask')) === PDFBool.True
    || dict.lookup(name('Mask')) instanceof PDFArray
    || (mask instanceof PDFStream && mask.dict.has(name('Matte'))) ? null : colors;
}

function readFilters({ dict }: PDFRawStream) {
  const filters = listOf(dict.lookup(name('Filter')));
  return { filters, params: listOf(dict.lookup(name('DecodeParms'))).at(filters.length - 1), isJpeg: filters.at(-1) === name('DCTDecode') };
}

/** 嵌在 PDF 裡的 JPEG 檔，一個位元組都沒動；不是 JPEG，或要特別換算顏色時是 null。 */
export function embeddedJpeg(stream: PDFRawStream, context: PDFContext): Uint8Array | null {
  const { filters, params, isJpeg } = readFilters(stream);
  if (!isJpeg || (params instanceof PDFDict && params.has(name('ColorTransform')))) return null;
  if (filters.length === 1) return stream.contents;
  const outer = stream.dict.clone(context);
  outer.set(name('Filter'), context.obj(filters.slice(0, -1) as PDFName[]));
  outer.delete(name('DecodeParms'));
  return decodePDFRawStream(PDFRawStream.of(outer, stream.contents)).decode();
}

/** 讀出可以重新壓縮的圖片；不支援的格式回傳 null，維持原樣。 */
export function readImage(stream: PDFRawStream, context: PDFContext): { source: PdfImageSource; gray: boolean } | null {
  const { dict } = stream;
  // 顏色經過換算的圖片，重新壓縮後會變色。
  const colors = plainColors(stream, context);
  if (!colors) return null;
  const { params, isJpeg } = readFilters(stream);
  if (isJpeg) {
    const bytes = embeddedJpeg(stream, context);
    const jpeg = bytes && bareJpeg(bytes);
    if (!jpeg || jpeg.components !== colors || !jpeg.width || !jpeg.height || jpeg.width * jpeg.height > MAX_IMAGE_PIXELS) return null;
    return { source: { type: 'jpeg', bytes: jpeg.bytes, width: jpeg.width, height: jpeg.height }, gray: colors === 1 };
  }

  const width = numberOf(dict.lookup(name('Width'))) ?? 0;
  const height = numberOf(dict.lookup(name('Height'))) ?? 0;
  if (width < 1 || height < 1 || width * height > MAX_IMAGE_PIXELS) return null;
  const setting = (key: string, fallback: number) => (params instanceof PDFDict ? numberOf(params.lookup(name(key))) : undefined) ?? fallback;
  const predictor = setting('Predictor', 1);
  if (predictor > 1 && (setting('Colors', 1) !== colors || setting('Columns', 1) !== width || setting('BitsPerComponent', 8) !== 8)) return null;
  // 傳真與 JPEG 2000 等格式解不開時會拋出錯誤，由呼叫端略過。
  const samples = undoPredictor(decodePDFRawStream(stream).decode(), predictor, width, height, colors);
  if (!samples) return null;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let from = 0, to = 0; to < rgba.length; from += colors, to += 4) {
    rgba[to] = samples[from];
    rgba[to + 1] = samples[colors === 3 ? from + 1 : from];
    rgba[to + 2] = samples[colors === 3 ? from + 2 : from];
    rgba[to + 3] = 255;
  }
  return { source: { type: 'pixels', rgba, width, height }, gray: colors === 1 };
}

export const drawJpeg: JpegEncoder = async (source, width, height, quality) => {
  const bitmap = await createImageBitmap(source.type === 'jpeg'
    ? new Blob([new Uint8Array(source.bytes)], { type: 'image/jpeg' })
    : new ImageData(source.rgba, source.width, source.height));
  try {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Cannot draw the image');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    if (blob.type !== 'image/jpeg') throw new Error('Cannot encode the image');
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
};

/** 縮小 PDF 裡的圖片，其餘內容原封不動。`signed`：原檔有數位簽章，改動後會失效。 */
export async function compressPdf(
  file: File, level: PdfCompressLevel, onProgress: (done: number, total: number) => void, encode: JpegEncoder = drawJpeg,
) {
  try {
    const document = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
    const { context, catalog } = document;
    const { dpi, quality } = LEVELS[level];
    const page = { long: 0, short: 0 };
    for (const { width, height } of document.getPages().map((item) => item.getSize())) {
      page.long = Math.max(page.long, width, height);
      page.short = Math.max(page.short, Math.min(width, height));
    }

    const images = context.enumerateIndirectObjects().filter((entry): entry is [PDFRef, PDFRawStream] =>
      entry[1] instanceof PDFRawStream && entry[1].dict.lookup(name('Subtype')) === name('Image'));
    // 透明度與遮罩只能是灰階，不能換成彩色 JPEG。
    const masks = new Set(images.flatMap(([, { dict }]) => [dict.get(name('SMask')), dict.get(name('Mask'))]));
    const targets = images.filter(([ref, { contents }]) => !masks.has(ref) && contents.length >= MIN_IMAGE_BYTES);
    for (const [index, [ref, stream]] of targets.entries()) {
      onProgress(index, targets.length);
      try {
        const image = readImage(stream, context);
        if (!image) continue;
        const { width, height } = fitImage(image.source.width, image.source.height, page, dpi);
        const jpeg = await encode(image.source, width, height, quality);
        if (jpeg.length > stream.contents.length * WORTHWHILE) continue;
        const dict = stream.dict.clone(context);
        for (const key of ['Decode', 'DecodeParms']) dict.delete(name(key));
        dict.set(name('Width'), PDFNumber.of(width));
        dict.set(name('Height'), PDFNumber.of(height));
        dict.set(name('Filter'), name('DCTDecode'));
        if (image.gray) dict.set(name('ColorSpace'), name('DeviceRGB'));
        context.assign(ref, PDFRawStream.of(dict, jpeg));
      } catch {
        // 這張圖片讀不出來就留著原樣，其他的繼續。
      }
    }
    onProgress(targets.length, targets.length);

    const form = catalog.lookup(name('AcroForm'));
    const flags = form instanceof PDFDict ? numberOf(form.lookup(name('SigFlags'))) ?? 0 : 0;
    const saved = await document.save({ addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
    return { buffer: new Uint8Array(saved).buffer, pageCount: document.getPageCount(), signed: (flags & 1) === 1 };
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}
