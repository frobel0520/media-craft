import { decodeImage } from './decode-image';
import { isSvgFile, rasterizeSvg } from './rasterize-svg';

export type WatermarkPosition =
  | 'top-left' | 'top' | 'top-right'
  | 'left' | 'center' | 'right'
  | 'bottom-left' | 'bottom' | 'bottom-right'
  | 'tile';

export type WatermarkMark =
  /** `scale` is the font size as a percentage of the photo's shorter side. */
  | { kind: 'text'; text: string; color: string; scale: number; /** 照片深淺不一，加陰影才看得清楚；預設要加。 */ shadow?: boolean }
  /** `scale` is the longer side of the logo as a percentage of the photo's shorter side. */
  | { kind: 'image'; image: ImageBitmap; scale: number };

export interface WatermarkOptions {
  mark: WatermarkMark;
  /** 0–100 */
  opacity: number;
  position: WatermarkPosition;
}

/** Size of one copy, the space between tiled copies and the distance from the edges, in photo pixels. */
export interface MarkBox {
  width: number;
  height: number;
  gap: number;
  margin: number;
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
export const LOGO_ACCEPT = '.png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml';
export const LOGO_MAX_BYTES = 20 * 1024 * 1024;
/** Vector logos are drawn at this size so they stay sharp on large photos. */
const LOGO_SVG_SIDE = 2048;
const MAX_TILES = 400;
const ACCEPTED = /\.(jpe?g|png|webp)$/i;

export function validateWatermarkFiles(files: File[]): string | null {
  if (!files.length) return null;
  if (files.length > WATERMARK_MAX_FILES) return `最多 ${WATERMARK_MAX_FILES} 張圖片`;
  if (files.some((file) => !file.size || !ACCEPTED.test(file.name))) return '請選取非空白的 JPEG、PNG 或 WebP 圖片';
  if (files.reduce((sum, file) => sum + file.size, 0) > WATERMARK_MAX_BYTES) return '合計不得超過 32 MB';
  return null;
}

export function normalizeWatermarkText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, WATERMARK_MAX_TEXT);
}

export function watermarkFontSize(width: number, height: number, scale: number): number {
  const clamped = Math.min(20, Math.max(1, scale));
  return Math.max(8, Math.round(Math.min(width, height) * clamped / 100));
}

export function textBox(textWidth: number, fontSize: number): MarkBox {
  return { width: textWidth, height: fontSize, gap: fontSize * 3, margin: Math.round(fontSize * 0.8) };
}

export function logoBox(
  photo: { width: number; height: number }, logo: { width: number; height: number }, scale: number,
): MarkBox {
  const shorter = Math.min(photo.width, photo.height);
  const longest = Math.max(1, shorter * Math.min(80, Math.max(1, scale)) / 100);
  const ratio = longest / Math.max(logo.width, logo.height);
  return { width: logo.width * ratio, height: logo.height * ratio, gap: longest * 0.6, margin: Math.round(shorter * 0.03) };
}

/**
 * Returns the center point of every copy, in photo pixels.
 * Tiled copies sit on a grid turned by WATERMARK_TILE_ANGLE, the same angle they are drawn at, so they never overlap.
 */
export function watermarkAnchors(
  width: number, height: number, box: MarkBox, position: WatermarkPosition,
): Array<{ x: number; y: number }> {
  if (position === 'tile') {
    const stepX = box.width + box.gap;
    const stepY = box.height + box.gap;
    // Cover the turned canvas's diagonal so corners are not left blank.
    const reach = Math.hypot(width, height) / 2;
    const columns = Math.ceil(reach / stepX);
    const rows = Math.ceil(reach / stepY);
    if ((columns * 2 + 1) * (rows * 2 + 1) > MAX_TILES) {
      return watermarkAnchors(width, height, { ...box, gap: box.gap * 1.5 }, position);
    }
    const [cos, sin] = [Math.cos(WATERMARK_TILE_ANGLE), Math.sin(WATERMARK_TILE_ANGLE)];
    const anchors: Array<{ x: number; y: number }> = [];
    for (let row = -rows; row <= rows; row++) {
      for (let column = -columns; column <= columns; column++) {
        const [along, across] = [(column + (row % 2 ? 0.5 : 0)) * stepX, row * stepY];
        anchors.push({ x: width / 2 + along * cos - across * sin, y: height / 2 + along * sin + across * cos });
      }
    }
    return anchors;
  }

  const { margin } = box;
  const halfWidth = box.width / 2;
  const halfHeight = box.height / 2;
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

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function drawWatermark(context: Context2D, width: number, height: number, options: WatermarkOptions): void {
  const { anchors, angle, draw } = layoutWatermark(context, width, height, options);
  for (const { x, y } of anchors) {
    context.save();
    context.translate(x, y);
    context.rotate(angle);
    draw(context);
    context.restore();
  }
}

/** Where every copy goes, and how to paint one copy centred on the origin. `context` is only used to measure text. */
export function layoutWatermark(context: Context2D, width: number, height: number, { mark, opacity, position }: WatermarkOptions) {
  const { box, draw } = mark.kind === 'text'
    ? prepareText(context, watermarkFontSize(width, height, mark.scale), mark)
    : prepareLogo(logoBox({ width, height }, mark.image, mark.scale), mark.image);
  return {
    box,
    anchors: watermarkAnchors(width, height, box, position),
    angle: position === 'tile' ? WATERMARK_TILE_ANGLE : 0,
    draw(target: Context2D) {
      target.save();
      target.globalAlpha = Math.min(100, Math.max(0, opacity)) / 100;
      draw(target);
      target.restore();
    },
  };
}

/** `draw` paints one copy centred on the origin. */
type Prepared = { box: MarkBox; draw: (target: Context2D) => void };

function prepareText(
  context: Context2D, fontSize: number, { text, color, shadow = true }: { text: string; color: string; shadow?: boolean },
): Prepared {
  const content = normalizeWatermarkText(text);
  const font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif`;
  context.save();
  context.font = font;
  const { width } = context.measureText(content);
  context.restore();
  return {
    box: textBox(width, fontSize),
    draw(target) {
      target.font = font;
      target.textAlign = 'center';
      target.textBaseline = 'middle';
      target.fillStyle = /^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff';
      if (shadow) {
        target.shadowColor = 'rgba(0, 0, 0, 0.35)';
        target.shadowBlur = Math.max(1, fontSize / 12);
      }
      target.fillText(content, 0, 0);
    },
  };
}

function prepareLogo(box: MarkBox, image: ImageBitmap): Prepared {
  return {
    box,
    draw(target) {
      target.imageSmoothingQuality = 'high';
      target.drawImage(image, -box.width / 2, -box.height / 2, box.width, box.height);
    },
  };
}

/** Reads a PNG, JPEG, WebP or SVG logo. */
export async function decodeLogo(file: File): Promise<ImageBitmap> {
  if (!isSvgFile(file)) return decodeWatermarkSource(file);
  const png = await rasterizeSvg(file, ({ width, height }) => LOGO_SVG_SIDE / Math.max(width, height));
  return decodeWatermarkSource(new Blob([png], { type: 'image/png' }));
}

export async function decodeWatermarkSource(file: Blob): Promise<ImageBitmap> {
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
