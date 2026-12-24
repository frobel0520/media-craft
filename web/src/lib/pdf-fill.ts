import { moveBox, type Box, type Size } from './crop-box';
import type { PdfStamp } from './pdf-stamp';

/** 填在頁面上的一項。單位都是點（1/72 吋），左上角為原點，和頁面的旋轉、裁切無關。 */
export type Filled = { id: number; page: number; color: string } & (
  /** `x`、`y` 是文字的左上角。 */
  | { kind: 'text'; text: string; size: number; x: number; y: number }
  | { kind: Sign; box: Box }
);
export type Sign = 'check' | 'cross' | 'ring';

export const FILL_MAX_TEXT = 500;
const LINE_HEIGHT = 1.25;
const FAMILY = 'system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif';
/** A3 的短邊。更大的頁面多半是照片轉成的，字要跟著放大才看得到。 */
const LARGE_PAGE = 842;
export const enlargeFor = ({ width, height }: Size) => Math.max(1, Math.min(width, height) / LARGE_PAGE);

export const DATE_FORMATS = [
  { id: 'slash', write: (year: number, month: string, day: string) => `${year}/${month}/${day}` },
  { id: 'words', write: (year: number, month: string, day: string) => `${year} 年 ${Number(month)} 月 ${Number(day)} 日` },
  { id: 'roc-words', write: (year: number, month: string, day: string) => `民國 ${year - 1911} 年 ${Number(month)} 月 ${Number(day)} 日` },
  { id: 'roc-slash', write: (year: number, month: string, day: string) => `${year - 1911}/${month}/${day}` },
] as const;
export type DateFormat = (typeof DATE_FORMATS)[number]['id'];

export function writeDate(format: DateFormat, date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return DATE_FORMATS.find(({ id }) => id === format)!.write(date.getFullYear(), two(date.getMonth() + 1), two(date.getDate()));
}

let ruler: CanvasRenderingContext2D | null | undefined;
/** 字級 1 點時每一行的寬度。用大字量，才不會有四捨五入的誤差。 */
function lineWidth(line: string): number {
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler) return line.length;
  ruler.font = `100px ${FAMILY}`;
  return ruler.measureText(line).width / 100;
}

/** 這一項的範圍與實際字級。太長時往左移，還是放不下才縮小；`size` 不變，刪短之後會恢復。 */
export function layoutFilled(item: Filled, sheet: Size): { box: Box; fontSize: number } {
  if (item.kind !== 'text') return { box: item.box, fontSize: 0 };
  const lines = item.text.split('\n');
  const width = Math.max(...lines.map(lineWidth), 0.5);
  const height = lines.length * LINE_HEIGHT;
  const fontSize = Math.min(item.size, sheet.width / width, sheet.height / height);
  return { fontSize, box: moveBox({ x: 0, y: 0, width: width * fontSize, height: height * fontSize }, item.x, item.y, sheet) };
}

/** 移動或拉角之後的樣子；文字的比例固定，拉角就是改字級。 */
export function reshapeFilled(item: Filled, box: Box, sheet: Size): Filled {
  if (item.kind !== 'text') return { ...item, box };
  const before = layoutFilled(item, sheet);
  const scale = box.width / before.box.width;
  return { ...item, x: box.x, y: box.y, size: Math.abs(scale - 1) < 1e-6 ? item.size : before.fontSize * scale };
}

/** 畫一項；`ctx` 的單位要先換成點。預覽和輸出都用這個。 */
export function drawFilled(ctx: CanvasRenderingContext2D, item: Filled, sheet: Size) {
  const { box: { x, y, width, height }, fontSize } = layoutFilled(item, sheet);
  ctx.save();
  ctx.fillStyle = ctx.strokeStyle = item.color;
  ctx.lineCap = ctx.lineJoin = 'round';
  if (item.kind === 'text') {
    ctx.font = `${fontSize}px ${FAMILY}`;
    ctx.textBaseline = 'middle';
    item.text.split('\n').forEach((line, index) => ctx.fillText(line, x, y + (index + 0.5) * LINE_HEIGHT * fontSize));
  } else {
    const line = Math.min(width, height) * (item.kind === 'ring' ? 0.07 : 0.13);
    ctx.lineWidth = Math.max(1, line);
    ctx.beginPath();
    const path = (points: ReadonlyArray<readonly [number, number]>) => points.forEach(([across, down], index) => {
      if (index) ctx.lineTo(x + across * width, y + down * height);
      else ctx.moveTo(x + across * width, y + down * height);
    });
    if (item.kind === 'check') path([[0.1, 0.55], [0.4, 0.85], [0.92, 0.14]]);
    else if (item.kind === 'cross') {
      path([[0.15, 0.15], [0.85, 0.85]]);
      path([[0.85, 0.15], [0.15, 0.85]]);
    } else ctx.ellipse(x + width / 2, y + height / 2, Math.max(0.1, (width - ctx.lineWidth) / 2), Math.max(0.1, (height - ctx.lineWidth) / 2), 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/** 放大或列印都清楚；太長的文字才降低解析度。 */
const DPI = 600;
const MAX_SIDE = 4000;

async function toPng(item: Filled, area: Box, sheet: Size): Promise<ArrayBuffer> {
  const scale = Math.min(DPI / 72, MAX_SIDE / Math.max(area.width, area.height));
  const canvas = document.createElement('canvas');
  try {
    canvas.width = Math.max(1, Math.round(area.width * scale));
    canvas.height = Math.max(1, Math.round(area.height * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.scale(canvas.width / area.width, canvas.height / area.height);
    ctx.translate(-area.x, -area.y);
    drawFilled(ctx, item, sheet);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Cannot encode the text');
    return await blob.arrayBuffer();
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/** 內容與大小都一樣的只存一張圖，例如同一種打勾。 */
export function pictureKey(item: Filled, { box, fontSize }: { box: Box; fontSize: number }): string {
  const size = [box.width, box.height, fontSize].map((value) => value.toFixed(2));
  return [item.kind, item.color, ...size, item.kind === 'text' ? item.text : ''].join('|');
}

/** 換成要蓋到 PDF 上的圖片與位置。 */
export async function toStamps(items: readonly Filled[], sheetOf: (page: number) => Size): Promise<{ images: ArrayBuffer[]; stamps: PdfStamp[] }> {
  const images: ArrayBuffer[] = [];
  const stamps: PdfStamp[] = [];
  const known = new Map<string, number>();
  for (const item of items) {
    const sheet = sheetOf(item.page);
    const layout = layoutFilled(item, sheet);
    // 有些字會超出自己的範圍一點，四周留空間才不會被切掉。
    const spare = item.kind === 'text' ? layout.fontSize * 0.2 : 1;
    const area = { x: layout.box.x - spare, y: layout.box.y - spare, width: layout.box.width + spare * 2, height: layout.box.height + spare * 2 };
    const key = pictureKey(item, layout);
    let image = known.get(key);
    if (image === undefined) {
      image = images.push(await toPng(item, area, sheet)) - 1;
      known.set(key, image);
    }
    stamps.push({
      page: item.page, image,
      x: area.x / sheet.width, y: area.y / sheet.height, width: area.width / sheet.width, height: area.height / sheet.height,
    });
  }
  return { images, stamps };
}
