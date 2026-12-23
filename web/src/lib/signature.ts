import type { Size } from './crop-box';
import { boxMean } from './cutout-refine';
import { readPhoto } from './retouch-canvas';

/** 筆跡上的一點；`width` 是筆畫在這裡的粗細。 */
export interface InkPoint { x: number; y: number; width: number }
export type Stroke = InkPoint[];

export interface SignatureImage extends Size {
  png: Blob;
  url: string;
}
export interface Signature {
  id: number;
  name: string;
  /** 目前使用的版本。 */
  image: SignatureImage;
  /** 上傳的照片有「只留筆跡」與「原圖」兩個版本；手寫的沒有。 */
  versions?: { ink: SignatureImage; original: SignatureImage };
}

export const INK_COLORS = [{ id: '#15181d', label: '黑色' }, { id: '#1a3fa8', label: '藍色' }] as const;

const MAX_SIDE = 1600;
const PEN = 3.4;

/** 寫得快就細一點，慢就粗一點；有筆壓時照筆壓。`speed` 是每毫秒移動多少 px。 */
export function inkWidth(previous: number | undefined, speed: number, pressure: number | null): number {
  const wanted = PEN * (pressure === null ? Math.max(0.55, 1.25 - speed * 0.35) : 0.5 + pressure);
  // 粗細慢慢變，才不會一節一節的。
  return previous === undefined ? wanted : previous + (wanted - previous) * 0.3;
}

/** 以各點之間的中點相連，轉彎才會圓滑。 */
export function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, color: string): void {
  if (!stroke.length) return;
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineCap = ctx.lineJoin = 'round';
  if (stroke.length === 1) {
    ctx.beginPath();
    ctx.arc(stroke[0].x, stroke[0].y, stroke[0].width * 0.7, 0, 2 * Math.PI);
    ctx.fill();
    return;
  }
  let from: { x: number; y: number } = stroke[0];
  for (let index = 1; index < stroke.length; index++) {
    const corner = stroke[index - 1];
    const next = stroke[index];
    const last = index === stroke.length - 1;
    const to = last ? next : { x: (corner.x + next.x) / 2, y: (corner.y + next.y) / 2 };
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.quadraticCurveTo(corner.x, corner.y, to.x, to.y);
    ctx.lineWidth = next.width;
    ctx.stroke();
    from = to;
  }
}

/** 所有筆畫佔的範圍，四周留一點空間。 */
export function strokeBounds(strokes: Stroke[]) {
  const points = strokes.flat();
  if (!points.length) return null;
  const edge = 3;
  const left = Math.min(...points.map(({ x, width }) => x - width)) - edge;
  const top = Math.min(...points.map(({ y, width }) => y - width)) - edge;
  const right = Math.max(...points.map(({ x, width }) => x + width)) + edge;
  const bottom = Math.max(...points.map(({ y, width }) => y + width)) + edge;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * 去掉拍照或掃描時的白紙，只留筆跡，直接修改 `data`。回傳筆跡的範圍；看不到筆跡時回傳 null。
 * 紙的亮度取附近較亮的部分，光線不均勻或有陰影時才不會留下一片灰。
 */
export function keepInk({ data, width, height }: { data: Uint8ClampedArray; width: number; height: number }) {
  const size = width * height;
  const radius = Math.max(4, Math.round(Math.max(width, height) / 16));
  const light = new Float32Array(size);
  for (let pixel = 0, at = 0; pixel < size; pixel++, at += 4) {
    // 透明的地方當成白紙。
    const shown = data[at + 3] / 255;
    light[pixel] = shown * (0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2]) / 255 + 1 - shown;
  }
  const around = boxMean(light, width, height, radius);
  const isPaper = light.map((value, pixel) => (value >= around[pixel] - 0.02 ? 1 : 0));
  const share = boxMean(isPaper, width, height, radius);
  const paper = (values: Float32Array) => boxMean(values.map((value, pixel) => value * isPaper[pixel]), width, height, radius)
    .map((sum, pixel) => sum / Math.max(share[pixel], 0.001));
  const paperLight = paper(light);
  const ratio = light.map((value, pixel) => value / Math.max(paperLight[pixel], 0.05));

  // 最深的筆跡當成完全不透明，鉛筆或淡色的筆才不會變得更淡。
  const levels = new Uint32Array(101);
  let inked = 0;
  for (const value of ratio) {
    if (value >= 0.8) continue;
    levels[Math.max(0, Math.floor(value * 100))]++;
    inked++;
  }
  if (inked < 12) return null;
  let darkest = 0;
  for (let seen = 0; darkest < 100; darkest++) {
    seen += levels[darkest];
    if (seen >= inked * 0.1) break;
  }
  const full = Math.min(0.75, darkest / 100 + 0.08);
  // 筆跡越深，越能放心把淡淡的陰影當成紙。
  const faint = Math.min(0.9, 1 - (1 - full) * 0.3);

  const paperColor = [0, 1, 2].map((channel) => paper(Float32Array.from(light, (_, pixel) => data[pixel * 4 + channel])));
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let pixel = 0; pixel < size; pixel++) {
    const alpha = Math.max(0, Math.min(1, (faint - ratio[pixel]) / (faint - full)));
    const at = pixel * 4;
    if (alpha > 0) {
      for (let channel = 0; channel < 3; channel++) {
        data[at + channel] = (data[at + channel] - (1 - alpha) * paperColor[channel][pixel]) / alpha;
      }
    }
    data[at + 3] = Math.round(data[at + 3] * alpha);
    if (alpha > 0.25) {
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) return null;
  const edge = 4;
  left = Math.max(0, left - edge);
  top = Math.max(0, top - edge);
  return { x: left, y: top, width: Math.min(width, right + edge + 1) - left, height: Math.min(height, bottom + edge + 1) - top };
}

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('瀏覽器無法處理圖片，請重新整理頁面後再試');
  return ctx;
}

async function toImage({ canvas }: CanvasRenderingContext2D): Promise<SignatureImage> {
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!png) throw new Error('無法產生簽名，請重試');
  return { png, url: URL.createObjectURL(png), width: canvas.width, height: canvas.height };
}

/** 把手寫的筆跡畫成透明背景的圖，放大四倍才夠清楚。 */
export async function drawnSignature(strokes: Stroke[], color: string): Promise<SignatureImage> {
  const bounds = strokeBounds(strokes)!;
  const scale = Math.min(4, MAX_SIDE / Math.max(bounds.width, bounds.height));
  const ctx = surface(bounds.width * scale, bounds.height * scale);
  ctx.scale(scale, scale);
  ctx.translate(-bounds.x, -bounds.y);
  for (const stroke of strokes) drawStroke(ctx, stroke, color);
  return toImage(ctx);
}

/** 讀取簽名圖。`ink` 是去掉紙張後的版本；找不到筆跡，或原本就是透明背景時沒有。 */
export async function readSignature(file: File): Promise<{ original: SignatureImage; ink: SignatureImage | null }> {
  const { bitmap } = await readPhoto(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const ctx = surface(bitmap.width * scale, bitmap.height * scale);
    const { width, height } = ctx.canvas;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    const original = await toImage(ctx);
    const pixels = ctx.getImageData(0, 0, width, height);
    let clear = 0;
    for (let at = 3; at < pixels.data.length; at += 4) if (pixels.data[at] < 128) clear++;
    if (clear > width * height * 0.1) return { original, ink: null };
    const bounds = keepInk(pixels);
    if (!bounds) return { original, ink: null };
    const trimmed = surface(bounds.width, bounds.height);
    trimmed.putImageData(pixels, -bounds.x, -bounds.y);
    return { original, ink: await toImage(trimmed) };
  } finally {
    bitmap.close();
  }
}
