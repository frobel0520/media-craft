import { concatTransformationMatrix, drawObject, PDFDocument, popGraphicsState, pushGraphicsState } from 'pdf-lib';
import type { Size } from './crop-box';
import { readPhoto } from './retouch-canvas';
import type { Corners, Pixels } from './scan-detect';
import { cleanPage, flatSize, flatten, SCAN_LONGEST, SCAN_MAX_BYTES, scanPageSize, type ScanLook } from './scan-flatten';

const LIMITS = { bytes: SCAN_MAX_BYTES, pixels: 64_000_000, side: 10_000 };
/** iPhone 的畫布最多 1,677 萬像素。 */
const WORK_PIXELS = 16_000_000;
const JPEG_QUALITY = 0.82;

export type ScanPage = { file: File; corners: Corners };

/** 讀出照片的像素；`side` 是最長邊的上限，預覽用小一點的就好。 */
export async function readScanPhoto(file: File, wasmUrl: string, side = Infinity): Promise<{ photo: Pixels; original: Size }> {
  const { bitmap } = await readPhoto(file, LIMITS, wasmUrl);
  try {
    const { width, height } = bitmap;
    const scale = Math.min(1, side / Math.max(width, height), Math.sqrt(WORK_PIXELS / (width * height)));
    const canvas = new OffscreenCanvas(Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale)));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('記憶體不足，請關閉其他分頁後再試');
    // 透明的地方當成白紙。
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { photo: context.getImageData(0, 0, canvas.width, canvas.height), original: { width, height } };
  } finally {
    bitmap.close();
  }
}

export function renderScan(photo: Pixels, corners: Corners, { paper, effect }: ScanLook, longest: number): Pixels {
  return cleanPage(flatten(photo, corners, flatSize(corners, photo, paper, longest)), effect);
}

async function toJpeg({ data, width, height }: Pixels): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
  if (blob.type !== 'image/jpeg') throw new Error('瀏覽器無法輸出圖片');
  return blob;
}

/** 黑白頁每點存成 16 階灰階，兩點一個位元組。文字邊緣不會糊，檔案約是 JPEG 的一半。 */
export function packGray({ data, width, height }: Pixels): Uint8Array {
  const row = (width + 1) >> 1;
  const packed = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const level = Math.round(data[(y * width + x) * 4] / 17);
      packed[y * row + (x >> 1)] |= x & 1 ? level : level << 4;
    }
  }
  return packed;
}

async function addPage(output: PDFDocument, page: Pixels, { paper, effect }: ScanLook): Promise<void> {
  const size = scanPageSize(page, paper);
  const sheet = output.addPage([size.width, size.height]);
  if (effect !== 'mono') {
    sheet.drawImage(await output.embedJpg(await (await toJpeg(page)).arrayBuffer()), { x: 0, y: 0, ...size });
    return;
  }
  const image = output.context.register(output.context.flateStream(packGray(page), {
    Type: 'XObject', Subtype: 'Image', Width: page.width, Height: page.height, ColorSpace: 'DeviceGray', BitsPerComponent: 4,
  }));
  const name = sheet.node.newXObject('Scan', image);
  sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(size.width, 0, 0, size.height, 0, 0), drawObject(name), popGraphicsState());
}

/** 用原圖逐張處理，存成一份 PDF，或每張一個 JPEG。 */
export async function exportScans(
  pages: readonly ScanPage[], look: ScanLook, as: 'pdf' | 'jpeg', wasmUrl: string, onDone: (count: number) => void,
): Promise<Blob[]> {
  const output = as === 'pdf' ? await PDFDocument.create() : null;
  const images: Blob[] = [];
  for (const [index, { file, corners }] of pages.entries()) {
    const { photo } = await readScanPhoto(file, wasmUrl);
    const page = renderScan(photo, corners, look, SCAN_LONGEST);
    if (output) await addPage(output, page, look);
    else images.push(await toJpeg(page));
    onDone(index + 1);
  }
  return output ? [new Blob([new Uint8Array(await output.save())], { type: 'application/pdf' })] : images;
}
