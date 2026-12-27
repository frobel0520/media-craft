import type { Size } from './crop-box';
import { grayShades, inkColours, inksToRgb, profileKind } from './icc';
import { deflate, encodeLosslessPng, joinBytes, pngChunk, u16 } from './png';
import type { TiffFile, TiffPage } from './wasm-client';

type Pixels = Uint8ClampedArray<ArrayBuffer>;

/** 把一頁轉正，並拉成正確的比例：傳真上下的密度通常只有左右的一半。 */
export function arrangePixels(pixels: Pixels, { width, height }: Size, orientation: number, stretchPermille: number): Size & { pixels: Pixels } {
  const stretch = stretchPermille / 1000;
  const wide = stretch < 1 ? Math.round(width / stretch) : width;
  const tall = stretch > 1 ? Math.round(height * stretch) : height;
  if (orientation === 1 && wide === width && tall === height) return { width, height, pixels };
  // 5 到 8 是躺著的，直的變橫的。
  const turned = orientation >= 5;
  const columns = Uint32Array.from({ length: wide }, (_, at) => Math.floor(((at + 0.5) * width) / wide));
  const rows = Uint32Array.from({ length: tall }, (_, at) => Math.floor(((at + 0.5) * height) / tall));
  if ([2, 3, 7, 8].includes(orientation)) columns.reverse();
  if ([3, 4, 6, 7].includes(orientation)) rows.reverse();
  const from = new Uint32Array(pixels.buffer);
  const to = new Uint32Array(wide * tall);
  let at = 0;
  if (turned) for (const column of columns) for (const row of rows) to[at++] = from[row * width + column]!;
  else for (const row of rows) for (const column of columns) to[at++] = from[row * width + column]!;
  return { width: turned ? tall : wide, height: turned ? wide : tall, pixels: new Uint8ClampedArray(to.buffer) };
}


/** 一段最多 65,535 個位元組，放不下就分成幾段。 */
const JPEG_PROFILE_PART = 65_000;

function addJpegProfile(jpeg: Uint8Array<ArrayBuffer>, profile: Uint8Array): Uint8Array<ArrayBuffer> {
  const count = Math.ceil(profile.length / JPEG_PROFILE_PART);
  const parts = Array.from({ length: count }, (_, index) => {
    const data = profile.subarray(index * JPEG_PROFILE_PART, (index + 1) * JPEG_PROFILE_PART);
    return joinBytes([[0xff, 0xe2], u16(data.length + 16), new TextEncoder().encode('ICC_PROFILE\0'), [index + 1, count], data]);
  });
  return joinBytes([jpeg.subarray(0, 2), ...parts, jpeg.subarray(2)]);
}

/** 圖片的檔頭固定是 33 個位元組，描述檔要接在後面。 */
export async function addPngProfile(png: Uint8Array<ArrayBuffer>, profile: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const chunk = pngChunk('iCCP', joinBytes([new TextEncoder().encode('ICC\0\0'), await deflate(profile.slice())]));
  return joinBytes([png.subarray(0, 33), chunk, png.subarray(33)]);
}

/** 把一塊一塊的 JPEG 拼成一頁；邊緣的圖塊會超出頁面。 */
async function joinJpegs(tiff: TiffFile, index: number, { width, height, jpegs, piece: [pieceWidth, pieceHeight] }: TiffPage): Promise<Pixels> {
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  const canvas = new OffscreenCanvas(Math.min(pieceWidth, width), Math.min(pieceHeight, height));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('瀏覽器無法繪製圖片');
  const across = Math.ceil(width / pieceWidth);
  for (let place = 0; place < jpegs; place++) {
    const [left, top] = [(place % across) * pieceWidth, Math.floor(place / across) * pieceHeight];
    const file = tiff.jpeg(index, place);
    if (!file || top >= height) continue;
    const bitmap = await createImageBitmap(new Blob([file], { type: 'image/jpeg' }));
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const [shown, rows] = [Math.min(canvas.width, width - left), Math.min(canvas.height, height - top)];
    const { data } = context.getImageData(0, 0, shown, rows);
    for (let row = 0; row < rows; row++) pixels.set(data.subarray(row * shown * 4, (row + 1) * shown * 4), ((top + row) * width + left) * 4);
  }
  return pixels;
}

/** 做成瀏覽器打得開的圖片。整頁本來就是一個 JPEG 時直接拿出來，其他存成每個像素都不變的 PNG。 */
export async function readTiffPage(tiff: TiffFile, index: number, page: TiffPage, bytes: Uint8Array<ArrayBuffer>, /** 沒有附描述檔的 CMYK 用這一份。 */ loadInks: () => Promise<Uint8Array<ArrayBuffer>>): Promise<Blob> {
  const attached = page.profile && bytes.subarray(page.profile[0], page.profile[0] + page.profile[1]);
  // RGB 的描述檔才能放進我們存的圖片，其他的先換成 sRGB。
  const profile = attached && profileKind(attached) === 'RGB ' ? attached : null;
  if (page.jpegs === 1 && page.orientation === 1 && page.stretchPermille === 1000 && page.piece[0] === page.width && page.piece[1] === page.height) {
    const jpeg = tiff.jpeg(index, 0);
    if (jpeg) return new Blob([profile ? addJpegProfile(jpeg, profile) : jpeg], { type: 'image/jpeg' });
  }
  const pixels = page.jpegs ? await joinJpegs(tiff, index, page) : tiff.pixels(index);
  if (page.inks) inksToRgb(pixels, (attached && inkColours(attached)) ?? inkColours(await loadInks())!);
  else {
    const shades = attached && !page.jpegs && grayShades(attached);
    if (shades) for (let at = 0; at < pixels.length; at += 4) pixels[at] = pixels[at + 1] = pixels[at + 2] = shades[pixels[at]!]!;
  }
  const shown = arrangePixels(pixels, page, page.orientation, page.stretchPermille);
  const png = await encodeLosslessPng(shown.pixels, shown);
  return new Blob([profile ? await addPngProfile(png, profile) : png], { type: 'image/png' });
}
