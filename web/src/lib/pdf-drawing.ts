import type { Annotation } from './annotate';
import type { Point } from './retouch';

/** 頁面上的一個記號。單位是點，以畫面上看到的頁面左上角為原點。 */
export type PdfDrawing = Exclude<Annotation, { kind: 'text' }> & { page: number };

/** 蓋在字上面、要看得到底下的，和紙的顏色相乘，黑字才不會變淡。 */
export const isSheer = (item: PdfDrawing) => item.kind === 'marker' || (item.kind === 'lines' && item.style === 'highlight');

/** 差不多水平或垂直的一筆換成直線，用滑鼠也能畫得整齊。 */
export function straighten(points: readonly Point[], size: number): Point[] {
  const [across, down] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  const [width, height] = [across, down].map((values) => values.reduce((a, b) => Math.max(a, b)) - values.reduce((a, b) => Math.min(a, b)));
  const middle = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const [first, last] = [points[0], points[points.length - 1]];
  if (height <= size && width > height * 4) return [{ x: first.x, y: middle(down) }, { x: last.x, y: middle(down) }];
  if (width <= size && height > width * 4) return [{ x: middle(across), y: first.y }, { x: middle(across), y: last.y }];
  return [...points];
}
