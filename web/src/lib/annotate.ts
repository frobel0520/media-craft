import { moveBox, resizeBox, type Box, type Handle, type Size } from './crop-box';
import type { Point } from './retouch';

export type TextStyle = 'outline' | 'label' | 'plain';
export type LineStyle = 'highlight' | 'underline' | 'strike';
/** 圖片上的一個標註。座標與大小都以原圖的像素計算，預覽和輸出才會一樣。 */
export type Annotation = {
  id: number;
  color: string;
  /** 線條的粗細；文字則是字的高度。 */
  size: number;
} & (
  | { kind: 'arrow'; from: Point; to: Point }
  | { kind: 'box'; box: Box }
  | { kind: 'ring'; box: Box }
  | { kind: 'pen' | 'marker'; points: Point[] }
  /** 對齊文字的記號，每一行一塊。位置跟著文字，所以不能移動。 */
  | { kind: 'lines'; style: LineStyle; boxes: Box[] }
  /** `at` 是文字的中心。 */
  | { kind: 'text'; text: string; style: TextStyle; at: Point }
);
type TextAnnotation = Extract<Annotation, { kind: 'text' }>;

export const MAX_TEXT = 200;
const LINE_HEIGHT = 1.25;
/** 文字四周的空間，以字的高度計算。底色要留得比較寬。 */
const PADDING: Record<TextStyle, { x: number; y: number }> = {
  outline: { x: 0.12, y: 0.05 }, label: { x: 0.45, y: 0.2 }, plain: { x: 0.05, y: 0 },
};
/** 螢光筆要看得到底下的字。深色與淺色的畫面都要能用，所以用半透明，不用色彩增值。 */
const MARKER_ALPHA = 0.45;

const CORNER_HANDLES: ReadonlyArray<Handle & { label: string }> = [
  { dx: -1, dy: -1, label: '左上角' }, { dx: 1, dy: -1, label: '右上角' }, { dx: -1, dy: 1, label: '左下角' }, { dx: 1, dy: 1, label: '右下角' },
];

const font = (size: number) => `700 ${size}px system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif`;

let ruler: CanvasRenderingContext2D | null | undefined;
/** 字高 1 px 時每一行的寬度。用大字量，才不會有四捨五入的誤差。 */
function lineWidth(line: string): number {
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler) return line.length;
  ruler.font = font(100);
  return ruler.measureText(line).width / 100;
}

/** 文字實際的大小與位置。放不下時縮小到整段都在圖片裡，`size` 不變，刪短之後會恢復。 */
export function layoutText({ text, style, size, at }: TextAnnotation, image: Size) {
  const lines = text.split('\n');
  const padding = PADDING[style];
  const width = Math.max(...lines.map(lineWidth), 0.5) + padding.x * 2;
  const height = lines.length * LINE_HEIGHT + padding.y * 2;
  const fontSize = Math.min(size, image.width / width, image.height / height);
  const box = { x: 0, y: 0, width: width * fontSize, height: height * fontSize };
  return { lines, fontSize, box: moveBox(box, at.x - box.width / 2, at.y - box.height / 2, image) };
}

const center = ({ x, y, width, height }: Box): Point => ({ x: x + width / 2, y: y + height / 2 });

const boundsOfPoints = (points: readonly Point[]): Box => {
  if (!points.length) return { x: 0, y: 0, width: 0, height: 0 };
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const { x, y } of points) {
    box.left = Math.min(box.left, x);
    box.top = Math.min(box.top, y);
    box.right = Math.max(box.right, x);
    box.bottom = Math.max(box.bottom, y);
  }
  return { x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top };
};

/** 標註的範圍，不含線條的粗細。 */
export function boundsOf(item: Annotation, image: Size): Box {
  if (item.kind === 'box' || item.kind === 'ring') return item.box;
  if (item.kind === 'text') return layoutText(item, image).box;
  if (item.kind === 'lines') return boundsOfPoints(item.boxes.flatMap(({ x, y, width, height }) => [{ x, y }, { x: x + width, y: y + height }]));
  return boundsOfPoints(item.kind === 'arrow' ? [item.from, item.to] : item.points);
}

/** 移動整個標註，不會移出圖片。 */
export function moveAnnotation<T extends Annotation>(item: T, dx: number, dy: number, image: Size): T;
export function moveAnnotation(item: Annotation, dx: number, dy: number, image: Size): Annotation {
  if (item.kind === 'lines') return item;
  const bounds = boundsOf(item, image);
  const moved = moveBox(bounds, bounds.x + dx, bounds.y + dy, image);
  if (item.kind === 'box' || item.kind === 'ring') return { ...item, box: moved };
  if (item.kind === 'text') return { ...item, at: center(moved) };
  const shift = ({ x, y }: Point) => ({ x: x + moved.x - bounds.x, y: y + moved.y - bounds.y });
  return item.kind === 'arrow' ? { ...item, from: shift(item.from), to: shift(item.to) } : { ...item, points: item.points.map(shift) };
}

/** 可以拖曳的控制點；手繪的線只能整條移動。 */
export function handlesOf(item: Annotation, image: Size): ReadonlyArray<{ label: string; at: Point; dx?: number; dy?: number }> {
  if (item.kind === 'pen' || item.kind === 'marker' || item.kind === 'lines') return [];
  if (item.kind === 'arrow') return [{ label: '箭頭起點', at: item.from }, { label: '箭頭尖端', at: item.to }];
  const { x, y, width, height } = boundsOf(item, image);
  return CORNER_HANDLES.map(({ dx, dy, label }) => ({ label, dx, dy, at: { x: dx < 0 ? x : x + width, y: dy < 0 ? y : y + height } }));
}

/** 把第幾個控制點移到指定的位置。文字的比例固定，拖曳角落就是改字的大小。 */
export function moveHandle<T extends Annotation>(item: T, index: number, to: Point, image: Size): T;
export function moveHandle(item: Annotation, index: number, to: Point, image: Size): Annotation {
  if (item.kind === 'arrow') return index === 0 ? { ...item, from: to } : { ...item, to };
  if (item.kind === 'box' || item.kind === 'ring') return { ...item, box: resizeBox(item.box, CORNER_HANDLES[index], to.x, to.y, image, null) };
  if (item.kind !== 'text') return item;
  const { box, fontSize } = layoutText(item, image);
  const next = resizeBox(box, CORNER_HANDLES[index], to.x, to.y, image, box.width / box.height);
  return { ...item, size: (fontSize * next.width) / box.width, at: center(next) };
}

function distanceToLine({ x, y }: Point, from: Point, to: Point): number {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const along = Math.max(0, Math.min(1, ((x - from.x) * dx + (y - from.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - from.x - along * dx, y - from.y - along * dy);
}

const RING_SIDES = 48;
const ringPath = ({ x, y, width, height }: Box): Point[] => Array.from({ length: RING_SIDES + 1 }, (_, index) => {
  const angle = (index / RING_SIDES) * Math.PI * 2;
  return { x: x + (width / 2) * (1 + Math.cos(angle)), y: y + (height / 2) * (1 + Math.sin(angle)) };
});

/** 這個位置按到哪一個標註，後畫的優先。方框與圓圈只算邊線，框裡面才能繼續畫別的。 */
export function annotationAt<T extends Annotation>(items: readonly T[], at: Point, tolerance: number, image: Size): T | undefined {
  const inside = ({ x, y, width, height }: Box) => at.x >= x && at.x <= x + width && at.y >= y && at.y <= y + height;
  return [...items].reverse().find((entry) => {
    const item: Annotation = entry;
    if (item.kind === 'text') return inside(layoutText(item, image).box);
    if (item.kind === 'lines') return item.boxes.some(inside);
    let path: readonly Point[] = item.kind === 'arrow' ? [item.from, item.to] : [];
    if (item.kind === 'pen' || item.kind === 'marker') path = item.points;
    if (item.kind === 'box') {
      const { x, y, width, height } = item.box;
      path = [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }, { x, y }];
    }
    if (item.kind === 'ring') path = ringPath(item.box);
    return path.some((point, index) => distanceToLine(at, path[Math.max(0, index - 1)], point) <= tolerance + item.size / 2);
  });
}

/** 文字的描邊與底色上的字用黑或白；大字的對比至少 3:1 才看得清楚，夠清楚時優先用白色。 */
export function contrastColor(color: string): '#000000' | '#ffffff' {
  const [red, green, blue] = [1, 3, 5].map((at) => {
    const value = parseInt(color.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.3 ? '#000000' : '#ffffff';
}

/** 畫圖形用到的功能；PDF 也照這個介面寫，畫面和輸出才會一樣。 */
export type Pen = Pick<CanvasRenderingContext2D,
  'beginPath' | 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'ellipse' | 'closePath' | 'stroke' | 'fill' | 'strokeRect' | 'fillRect'
  | 'lineWidth' | 'lineCap' | 'lineJoin' | 'fillStyle' | 'strokeStyle'>;

function drawArrow(ctx: Pen, from: Point, to: Point, size: number) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (!length) return;
  const head = Math.min(size * 4, length * 0.7);
  const [alongX, alongY] = [(to.x - from.x) / length, (to.y - from.y) / length];
  const base = { x: to.x - alongX * head, y: to.y - alongY * head };
  ctx.lineWidth = Math.min(size, head / 2);
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  // 線畫到箭頭裡面一點，兩者才不會有縫。
  ctx.lineTo(base.x + alongX * head * 0.2, base.y + alongY * head * 0.2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(base.x - alongY * head * 0.5, base.y + alongX * head * 0.5);
  ctx.lineTo(base.x + alongY * head * 0.5, base.y - alongX * head * 0.5);
  ctx.closePath();
  ctx.fill();
}

function drawPath(ctx: Pen, points: readonly Point[]) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  // 經過每兩點的中間，手繪的線才平滑。
  for (let index = 1; index < points.length; index++) {
    const [previous, { x, y }] = [points[index - 1], points[index]];
    ctx.quadraticCurveTo(previous.x, previous.y, (previous.x + x) / 2, (previous.y + y) / 2);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

function drawText(ctx: CanvasRenderingContext2D, item: TextAnnotation, image: Size) {
  const { lines, fontSize, box } = layoutText(item, image);
  if (item.style === 'label') {
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, fontSize * 0.25);
    ctx.fill();
    ctx.fillStyle = contrastColor(item.color);
  }
  ctx.font = font(fontSize);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = contrastColor(item.color);
  ctx.lineWidth = fontSize * 0.2;
  lines.forEach((line, index) => {
    const x = box.x + box.width / 2;
    const y = box.y + (PADDING[item.style].y + (index + 0.5) * LINE_HEIGHT) * fontSize;
    if (item.style === 'outline') ctx.strokeText(line, x, y);
    ctx.fillText(line, x, y);
  });
}

/** 依序把標註畫到已經有圖片的畫布上。`scale` 是畫布和原圖的比例；`solid` 時螢光筆不變透明。 */
export function drawAnnotations(ctx: CanvasRenderingContext2D, items: readonly Annotation[], image: Size, scale: number, solid = false): void {
  for (const item of items) {
    ctx.save();
    ctx.scale(scale, scale);
    if (item.kind === 'marker' && !solid) ctx.globalAlpha = MARKER_ALPHA;
    if (item.kind === 'text') {
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.fillStyle = item.color;
      drawText(ctx, item, image);
    } else drawShape(ctx, item);
    ctx.restore();
  }
}

/** 文字以外的標註，不透明。 */
export function drawShape(ctx: Pen, item: Exclude<Annotation, TextAnnotation>): void {
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.fillStyle = ctx.strokeStyle = item.color;
  ctx.lineWidth = item.size;
  if (item.kind === 'arrow') drawArrow(ctx, item.from, item.to, item.size);
  else if (item.kind === 'box') ctx.strokeRect(item.box.x, item.box.y, item.box.width, item.box.height);
  else if (item.kind === 'ring') {
    const { x, y, width, height } = item.box;
    ctx.beginPath();
    ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (item.kind === 'lines') {
    for (const { x, y, width, height } of item.boxes) {
      const thick = Math.max(0.6, height * 0.07);
      if (item.style === 'highlight') ctx.fillRect(x, y, width, height);
      else ctx.fillRect(x, y + height * (item.style === 'underline' ? 0.95 : 0.56) - thick / 2, width, thick);
    }
  } else drawPath(ctx, item.points);
}
