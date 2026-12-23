import { PageSizes, PDFDocument } from 'pdf-lib';
import { decodeImage } from './decode-image';
import { errorMessage } from './error-message';
import {
  PDF_IMAGE_MAX_PIXELS, PDF_IMAGE_MAX_SIDE, PDF_IMAGES_TOTAL_PIXELS,
  PDF_MAX_BYTES, PDF_MAX_FILES, type PdfImageSize,
} from './pdf-limits';
import { MediaWasmEngine } from './wasm-client';

const A4_MARGIN_PT = 24;
const POINTS_PER_PIXEL = 72 / 96;

export function imagePdfLayout(width: number, height: number, size: PdfImageSize) {
  if (size === 'original') {
    const imageWidth = width * POINTS_PER_PIXEL;
    const imageHeight = height * POINTS_PER_PIXEL;
    return { pageWidth: imageWidth, pageHeight: imageHeight, width: imageWidth, height: imageHeight, x: 0, y: 0 };
  }
  const [pageWidth, pageHeight] = PageSizes.A4;
  const scale = Math.min((pageWidth - A4_MARGIN_PT * 2) / width, (pageHeight - A4_MARGIN_PT * 2) / height);
  const imageWidth = width * scale;
  const imageHeight = height * scale;
  return {
    pageWidth, pageHeight, width: imageWidth, height: imageHeight,
    x: (pageWidth - imageWidth) / 2, y: (pageHeight - imageHeight) / 2,
  };
}

export async function composeImagePdf(files: File[], size: PdfImageSize, wasmUrl: string) {
  if (!files.length || files.length > PDF_MAX_FILES || files.reduce((sum, file) => sum + file.size, 0) > PDF_MAX_BYTES) {
    throw new Error('請選取 1–20 張圖片，合計不得超過 32 MB');
  }

  const engine = await MediaWasmEngine.load(wasmUrl);
  const output = await PDFDocument.create();
  let totalPixels = 0;

  for (const file of files) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { format, width, height } = engine.inspectImage(bytes);
      if ((format !== 'jpeg' && format !== 'png') || !width || !height) {
        throw new Error('無法讀取這張圖片，請確認是 JPEG 或 PNG');
      }
      if (width > PDF_IMAGE_MAX_SIDE || height > PDF_IMAGE_MAX_SIDE || width * height > PDF_IMAGE_MAX_PIXELS) {
        throw new Error('單張不得超過 1,600 萬像素，任一邊不得超過 8,192 px');
      }
      totalPixels += width * height;
      if (totalPixels > PDF_IMAGES_TOTAL_PIXELS) throw new Error('合計不得超過 4,000 萬像素');

      const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
      const bitmap = await decodeImage(new Blob([bytes], { type: mime }));
      try {
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('瀏覽器無法繪製圖片');
        ctx.drawImage(bitmap, 0, 0);
        // Re-encode the oriented pixels so the PDF never embeds source metadata.
        const blob = await canvas.convertToBlob({ type: mime, quality: 0.92 });
        if (blob.type !== mime) throw new Error('瀏覽器無法輸出圖片');
        const normalized = await blob.arrayBuffer();
        const image = format === 'jpeg' ? await output.embedJpg(normalized) : await output.embedPng(normalized);
        const { pageWidth, pageHeight, ...placement } = imagePdfLayout(image.width, image.height, size);
        output.addPage([pageWidth, pageHeight]).drawImage(image, placement);
      } finally {
        bitmap.close();
      }
    } catch (error) {
      throw new Error(`${file.name}：${errorMessage(error, '無法讀取圖片')}`);
    }
  }

  return { buffer: new Uint8Array(await output.save()).buffer, pageCount: output.getPageCount() };
}
