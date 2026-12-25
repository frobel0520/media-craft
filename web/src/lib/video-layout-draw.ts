import type { Box, Size } from './crop-box';
import { placeInside, type LayoutPlan } from './video-layout-plan';

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface LayoutPicture {
  /** 轉正後的大小；還沒有畫面，或已經播完要收起來時是 null。 */
  size: Size | null;
  /** 把整格畫到指定的位置。WebKit 只畫一部分時會忽略範圍，所以一律畫整格再裁掉。 */
  draw: (context: Context, box: Box) => void;
  label: string;
}

const font = (size: number) => `600 ${size}px system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif`;

/** 兩個範圍重疊的部分。 */
function overlap(one: Box, other: Box): Box {
  const [x, y] = [Math.max(one.x, other.x), Math.max(one.y, other.y)];
  return { x, y, width: Math.min(one.x + one.width, other.x + other.width) - x, height: Math.min(one.y + one.height, other.y + other.height) - y };
}

/** 畫面左上角的說明文字，例如「前」「後」。太長時縮小。 */
function drawLabel(context: Context, text: string, picture: Box, canvas: Size) {
  const side = Math.min(canvas.width, canvas.height);
  const inset = Math.min(side * 0.025, picture.width * 0.05);
  let size = Math.min(side * 0.05, picture.width * 0.14);
  context.font = font(size);
  const room = picture.width - 2 * inset - size;
  const wide = context.measureText(text).width;
  if (wide > room) {
    size *= room / wide;
    context.font = font(size);
  }
  const [left, top] = [picture.x + inset, picture.y + inset];
  context.fillStyle = 'rgb(0 0 0 / 60%)';
  context.beginPath();
  context.roundRect(left, top, Math.min(wide, room) + size, size * 1.6, size * 0.35);
  context.fill();
  context.fillStyle = '#fff';
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  context.fillText(text, left + size / 2, top + size * 0.84);
}

/** 畫出一格：預覽與輸出共用，畫面才會一樣。 */
export function paintLayout(context: Context, { width, height, cells }: LayoutPlan, pictures: readonly LayoutPicture[], background: string) {
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);
  for (const [index, cell] of cells.entries()) {
    const { size, draw, label } = pictures[index]!;
    if (!size) continue;
    context.save();
    context.beginPath();
    if (cell.radius) context.roundRect(cell.x, cell.y, cell.width, cell.height, cell.radius);
    else context.rect(cell.x, cell.y, cell.width, cell.height);
    context.clip();
    const placed = placeInside(size, cell, cell.fit);
    draw(context, placed);
    context.restore();
    if (label) drawLabel(context, label, overlap(placed, cell), { width, height });
  }
}
