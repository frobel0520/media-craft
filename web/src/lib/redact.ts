import type { Box, Size } from './crop-box';
import type { Point } from './retouch';

export type MosaicLevel = 'fine' | 'medium' | 'coarse';
export type RedactFill = { kind: 'color'; color: string } | { kind: 'mosaic'; level: MosaicLevel };
/** 遮住的一處。座標與大小都以原圖的像素計算，預覽和輸出才會一樣。 */
export type Redaction = { id: number; fill: RedactFill } & (
  | { shape: 'box'; box: Box }
  | { shape: 'stroke'; points: Point[]; radius: number }
);

/** 框選範圍的短邊分成幾格。格子太細時，縮小看就認得出文字與人臉。 */
const CELLS: Record<MosaicLevel, number> = { fine: 6, medium: 4, coarse: 2.5 };
const MIN_CELL = 8;

/** 一格馬賽克的邊長。塗抹時筆刷常和文字一樣高，所以格子要更大。 */
export function mosaicCell(item: Redaction, level: MosaicLevel): number {
  const short = item.shape === 'box' ? Math.min(item.box.width, item.box.height) : item.radius * 4;
  return Math.max(MIN_CELL, short / CELLS[level]);
}

/** 從 (x, y) 拖到 (toX, toY) 拉出的方框。 */
export function boxBetween(from: Point, to: Point): Box {
  return { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
}

/** 把範圍往外取整數像素，邊緣才不會露出原本的內容。完全在圖片外時回傳 null。 */
export function coveredPixels(item: Redaction, scale: number, canvas: Size): Box | null {
  let { x, y, width, height } = item.shape === 'box' ? item.box : { x: Infinity, y: Infinity, width: 0, height: 0 };
  if (item.shape === 'stroke') {
    const xs = item.points.map((point) => point.x);
    const ys = item.points.map((point) => point.y);
    x = xs.reduce((a, b) => Math.min(a, b)) - item.radius;
    y = ys.reduce((a, b) => Math.min(a, b)) - item.radius;
    width = xs.reduce((a, b) => Math.max(a, b)) + item.radius - x;
    height = ys.reduce((a, b) => Math.max(a, b)) + item.radius - y;
  }
  const left = Math.max(0, Math.floor(x * scale));
  const top = Math.max(0, Math.floor(y * scale));
  const right = Math.min(canvas.width, Math.ceil((x + width) * scale));
  const bottom = Math.min(canvas.height, Math.ceil((y + height) * scale));
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

/** 每格換成平均顏色。`originX`、`originY` 是第一格左上角相對於這塊像素的位置，不會大於 0。 */
export function pixelate(data: Uint8ClampedArray, width: number, height: number, originX: number, originY: number, cell: number): void {
  for (let row = 0, top = 0; top < height; row++) {
    const bottom = Math.min(height, Math.max(top, Math.round(originY + (row + 1) * cell)));
    for (let column = 0, left = 0; left < width; column++) {
      const right = Math.min(width, Math.max(left, Math.round(originX + (column + 1) * cell)));
      const sum = [0, 0, 0, 0];
      for (let y = top; y < bottom; y++) {
        for (let at = (y * width + left) * 4, end = (y * width + right) * 4; at < end; at += 4) {
          // 透明的像素看不到顏色，不列入平均。
          for (let channel = 0; channel < 3; channel++) sum[channel] += data[at + channel] * data[at + 3];
          sum[3] += data[at + 3];
        }
      }
      const [red, green, blue] = sum.map((value) => value / (sum[3] || 1));
      const alpha = sum[3] / ((right - left) * (bottom - top) || 1);
      for (let y = top; y < bottom; y++) {
        for (let at = (y * width + left) * 4, end = (y * width + right) * 4; at < end; at += 4) {
          data[at] = red;
          data[at + 1] = green;
          data[at + 2] = blue;
          data[at + 3] = alpha;
        }
      }
      left = right;
    }
    top = bottom;
  }
}

function drawStroke(ctx: CanvasRenderingContext2D, { points, radius }: { points: Point[]; radius: number }, scale: number, offset: Point) {
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = radius * 2 * scale;
  ctx.beginPath();
  // 只點一下時起點和終點相同，圓形的線頭仍會畫出一個圓點。
  for (const { x, y } of [points[0], ...points]) ctx.lineTo(x * scale - offset.x, y * scale - offset.y);
  ctx.stroke();
}

/** 依序把每一處畫到已經有圖片的畫布上。`scale` 是畫布和原圖的比例。 */
export function drawRedactions(ctx: CanvasRenderingContext2D, items: readonly Redaction[], scale: number): void {
  for (const item of items) {
    const area = coveredPixels(item, scale, ctx.canvas);
    if (!area) continue;
    if (item.fill.kind === 'color') {
      ctx.fillStyle = ctx.strokeStyle = item.fill.color;
      if (item.shape === 'box') ctx.fillRect(area.x, area.y, area.width, area.height);
      else drawStroke(ctx, item, scale, { x: 0, y: 0 });
      continue;
    }
    const patch = ctx.getImageData(area.x, area.y, area.width, area.height);
    const cell = mosaicCell(item, item.fill.level) * scale;
    // 方框從自己的左上角開始分格；塗抹對齊整張圖片，畫的時候格子才不會跳動。
    const origin = item.shape === 'box' ? { x: 0, y: 0 } : { x: -(area.x % cell), y: -(area.y % cell) };
    pixelate(patch.data, area.width, area.height, origin.x, origin.y, cell);
    if (item.shape === 'box') {
      ctx.putImageData(patch, area.x, area.y);
      continue;
    }
    const layer = document.createElement('canvas');
    layer.width = area.width;
    layer.height = area.height;
    const layerCtx = layer.getContext('2d')!;
    drawStroke(layerCtx, item, scale, area);
    layerCtx.globalCompositeOperation = 'source-in';
    const mosaic = document.createElement('canvas');
    mosaic.width = area.width;
    mosaic.height = area.height;
    mosaic.getContext('2d')!.putImageData(patch, 0, 0);
    layerCtx.drawImage(mosaic, 0, 0);
    ctx.drawImage(layer, area.x, area.y);
  }
}

export function redactedName(name: string, type: string): string {
  const extension = { 'image/jpeg': 'jpg', 'image/webp': 'webp' }[type] ?? 'png';
  return `${name.replace(/\.[^.]+$/, '') || 'image'}-redacted.${extension}`;
}
