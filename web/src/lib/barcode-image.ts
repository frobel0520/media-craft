import type { Barcode } from './barcode';
import { pngChunk, u32 } from './png';

/** 印刷用的解析度；條的寬度取整數 px，邊緣才會銳利。 */
export const BARCODE_DPI = 600;
const MM_PER_PX = 25.4 / BARCODE_DPI;

/** 最細的一條是幾 px；8 px 約 0.34 公釐，接近商品條碼的標準大小。 */
export const BARCODE_SCALES = [{ value: 7, label: '小' }, { value: 8, label: '標準' }, { value: 12, label: '大' }, { value: 16, label: '特大' }] as const;

/** 條的高度與護線多伸的長度，單位是最細那一條；EAN-13 標準是 22.85 公釐高、0.33 公釐寬。 */
const BAR_HEIGHT = 69;
const GUARD_EXTRA = 5;
const TEXT_HEIGHT = 11;
/** 上下也留一點白，貼在一起才不會黏住。 */
const EDGE = 3;
const FONT = '"OCR B", "Helvetica Neue", Arial, sans-serif';

export interface BarcodeLook {
  showText: boolean;
  transparent: boolean;
  /** 最細的一條是幾 px。 */
  scale: number;
}

export interface BarcodeSize {
  /** 單位是 px。 */
  width: number;
  height: number;
  /** 照 600 DPI 印出來的大小，單位是公分。 */
  widthCm: number;
  heightCm: number;
}

function measure({ width, quiet }: Barcode, showText: boolean) {
  return { width: quiet[0] + width + quiet[1], height: EDGE + BAR_HEIGHT + (showText ? TEXT_HEIGHT : 0) + EDGE };
}

export function barcodeSize(code: Barcode, { showText, scale }: BarcodeLook): BarcodeSize {
  const { width, height } = measure(code, showText);
  const toCm = (units: number) => (units * scale * MM_PER_PX) / 10;
  return { width: width * scale, height: height * scale, widthCm: toCm(width), heightCm: toCm(height) };
}

/** 條與字的位置，單位是最細那一條；畫成 PNG 與 SVG 共用。 */
function place(code: Barcode, showText: boolean) {
  const left = code.quiet[0];
  return {
    ...measure(code, showText),
    rects: code.bars.map(({ x, width, tall }) => ({ x: left + x, y: EDGE, width, height: BAR_HEIGHT + (tall && showText ? GUARD_EXTRA : 0) })),
    letters: showText ? code.letters.map(({ letter, x, room }) => ({ letter, x: left + x, y: EDGE + BAR_HEIGHT + 9.5, size: room * 1.35 })) : [],
  };
}

export function drawBarcode(canvas: HTMLCanvasElement | OffscreenCanvas, code: Barcode, { showText, transparent, scale }: BarcodeLook): void {
  const { width, height, rects, letters } = place(code, showText);
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new Error('瀏覽器無法繪製圖片');
  if (!transparent) {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.fillStyle = '#000';
  for (const rect of rects) context.fillRect(rect.x * scale, rect.y * scale, rect.width * scale, rect.height * scale);
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  for (const { letter, x, y, size } of letters) {
    context.font = `${size * scale}px ${FONT}`;
    context.fillText(letter, x * scale, y * scale);
  }
}

/** 寫進解析度，印表機與排版軟體才知道實際大小。 */
export function setPngDpi(png: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  const perMeter = Math.round(dpi / 0.0254);
  const chunk = pngChunk('pHYs', [...u32(perMeter, perMeter), 1]);
  // 檔頭 8 個位元組，接著固定是 25 個位元組的 IHDR。
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, 33));
  out.set(chunk, 33);
  out.set(png.subarray(33), 33 + chunk.length);
  return out;
}

const fileName = (code: Barcode, extension: string) => `barcode-${code.value.replace(/[^\w.+-]+/g, '_').replace(/^_+(?=.)/, '')}.${extension}`;

export async function barcodePng(code: Barcode, look: BarcodeLook): Promise<File> {
  const canvas = new OffscreenCanvas(1, 1);
  drawBarcode(canvas, code, look);
  const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  return new File([setPngDpi(png, BARCODE_DPI)], fileName(code, 'png'), { type: 'image/png' });
}

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const round = (value: number) => Number(value.toFixed(2));

export function barcodeSvg(code: Barcode, look: BarcodeLook): File {
  const { width, height, rects, letters } = place(code, look.showText);
  const mm = (units: number) => round(units * look.scale * MM_PER_PX);
  const text = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${mm(width)}mm" height="${mm(height)}mm" viewBox="0 0 ${width} ${height}">`,
    !look.transparent && `<path fill="#fff" d="M0 0h${width}v${height}H0z"/>`,
    `<path shape-rendering="crispEdges" d="${rects.map((rect) => `M${rect.x} ${rect.y}h${rect.width}v${rect.height}h-${rect.width}z`).join('')}"/>`,
    letters.length > 0 && `<g font-family="${FONT.replace(/"/g, "'")}" text-anchor="middle">${letters.map(({ letter, x, y, size }) => (
      letter === ' ' ? '' : `<text x="${round(x)}" y="${y}" font-size="${round(size)}">${escapeXml(letter)}</text>`
    )).join('')}</g>`,
    '</svg>',
  ].filter(Boolean).join('');
  return new File([text], fileName(code, 'svg'), { type: 'image/svg+xml' });
}
