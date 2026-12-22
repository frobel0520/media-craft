import { decodeImage } from './decode-image';

export type WatermarkPosition =
  | 'top-left' | 'top' | 'top-right'
  | 'left' | 'center' | 'right'
  | 'bottom-left' | 'bottom' | 'bottom-right'
  | 'tile';

export interface WatermarkOptions {
  text: string;
  color: string;
  /** 0–100 */
  opacity: number;
  /** Font size as a percentage of the image's shorter side. */
  scale: number;
  position: WatermarkPosition;
}

export interface WatermarkOutput {
  name: string;
  type: string;
  buffer: ArrayBuffer;
}

export const WATERMARK_MAX_FILES = 20;
export const WATERMARK_MAX_BYTES = 32 * 1024 * 1024;
export const WATERMARK_MAX_PIXELS = 24_000_000;
export const WATERMARK_MAX_SIDE = 8192;
export const WATERMARK_MAX_TEXT = 80;
export const WATERMARK_TILE_ANGLE = -Math.PI / 6;
const MAX_TILES = 400;
const ACCEPTED = /\.(jpe?g|png|webp)$/i;

export const DEFAULT_WATERMARK: WatermarkOptions = {
  text: '© media-craft',
  color: '#ffffff',
  opacity: 60,
  scale: 5,
  position: 'bottom-right',
};

export function validateWatermarkFiles(files: File[]): string | null {
  if (!files.length) return null;
  if (files.length > WATERMARK_MAX_FILES) return `最多 ${WATERMARK_MAX_FILES} 張圖片`;
  if (files.some((file) => !file.size || !ACCEPTED.test(file.name))) return '請選取非空白的 JPEG、PNG 或 WebP 圖片';
  if (files.reduce((sum, file) => sum + file.size, 0) > WATERMARK_MAX_BYTES) return '合計不得超過 32 MiB';
  return null;
}

export function normalizeWatermarkText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, WATERMARK_MAX_TEXT);
}

export function watermarkFontSize(width: number, height: number, scale: number): number {
  const clamped = Math.min(20, Math.max(1, scale));
  return Math.max(8, Math.round(Math.min(width, height) * clamped / 100));
}

/**
 * Returns the center point of every text copy, in image pixels.
 * Tile copies are drawn rotated by WATERMARK_TILE_ANGLE around each point.
 */
export function watermarkAnchors(
  width: number,
  height: number,
  textWidth: number,
  fontSize: number,
  position: WatermarkPosition,
): Array<{ x: number; y: number }> {
  if (position === 'tile') {
    const stepX = Math.max(textWidth + fontSize * 3, fontSize * 4);
    const stepY = Math.max(fontSize * 4, 1);
    // Cover the rotated canvas's diagonal so corners are not left blank.
    const reach = Math.hypot(width, height) / 2;
    const columns = Math.ceil(reach / stepX);
    const rows = Math.ceil(reach / stepY);
    if ((columns * 2 + 1) * (rows * 2 + 1) > MAX_TILES) {
      return watermarkAnchors(width, height, textWidth, fontSize * 2, position);
    }
    const anchors: Array<{ x: number; y: number }> = [];
    for (let row = -rows; row <= rows; row++) {
      const offset = row % 2 ? stepX / 2 : 0;
      for (let column = -columns; column <= columns; column++) {
        anchors.push({ x: width / 2 + column * stepX + offset, y: height / 2 + row * stepY });
      }
    }
    return anchors;
  }

  const margin = Math.round(fontSize * 0.8);
  const halfWidth = textWidth / 2;
  const halfHeight = fontSize / 2;
  const column = position.endsWith('left') || position === 'left'
    ? 0 : position.endsWith('right') || position === 'right' ? 2 : 1;
  const row = position.startsWith('top') ? 0 : position.startsWith('bottom') ? 2 : 1;
  const x = [margin + halfWidth, width / 2, width - margin - halfWidth][column];
  const y = [margin + halfHeight, height / 2, height - margin - halfHeight][row];
  return [{ x, y }];
}

export function watermarkOutputName(name: string, type: string): string {
  const base = name.replace(/\.[^.]+$/, '') || 'image';
  const extension = type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : 'png';
  return `${base}-watermark.${extension}`;
}

export function uniqueNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    return count ? name.replace(/(\.[^.]+)?$/, (extension) => `-${count + 1}${extension}`) : name;
  });
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function drawWatermark(
  context: Context2D,
  width: number,
  height: number,
  options: WatermarkOptions,
): void {
  const text = normalizeWatermarkText(options.text);
  if (!text) return;
  const fontSize = watermarkFontSize(width, height, options.scale);
  context.save();
  context.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.globalAlpha = Math.min(100, Math.max(0, options.opacity)) / 100;
  context.fillStyle = /^#[0-9a-f]{6}$/i.test(options.color) ? options.color : '#ffffff';
  context.shadowColor = 'rgba(0, 0, 0, 0.35)';
  context.shadowBlur = Math.max(1, fontSize / 12);
  const textWidth = context.measureText(text).width;
  for (const { x, y } of watermarkAnchors(width, height, textWidth, fontSize, options.position)) {
    if (options.position === 'tile') {
      context.save();
      context.translate(x, y);
      context.rotate(WATERMARK_TILE_ANGLE);
      context.fillText(text, 0, 0);
      context.restore();
    } else {
      context.fillText(text, x, y);
    }
  }
  context.restore();
}

export async function decodeWatermarkSource(file: File): Promise<ImageBitmap> {
  const bitmap = await decodeImage(file);
  if (bitmap.width > WATERMARK_MAX_SIDE || bitmap.height > WATERMARK_MAX_SIDE
    || bitmap.width * bitmap.height > WATERMARK_MAX_PIXELS) {
    bitmap.close();
    throw new Error('單張不得超過 2,400 萬像素，任一邊不得超過 8,192 px');
  }
  return bitmap;
}

export async function renderWatermark(file: File, options: WatermarkOptions): Promise<WatermarkOutput> {
  const bitmap = await decodeWatermarkSource(file);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('瀏覽器無法繪製圖片');
    context.drawImage(bitmap, 0, 0);
    drawWatermark(context, bitmap.width, bitmap.height, options);
    const wanted = /\.jpe?g$/i.test(file.name) ? 'image/jpeg' : /\.webp$/i.test(file.name) ? 'image/webp' : 'image/png';
    // Re-encoding from canvas also drops the source EXIF and GPS metadata.
    let blob = await canvas.convertToBlob({ type: wanted, quality: 0.92 });
    if (blob.type !== wanted) blob = await canvas.convertToBlob({ type: 'image/png' });
    return { name: watermarkOutputName(file.name, blob.type), type: blob.type, buffer: await blob.arrayBuffer() };
  } finally {
    bitmap.close();
  }
}
