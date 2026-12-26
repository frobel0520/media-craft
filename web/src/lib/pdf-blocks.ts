import type { Size } from './crop-box';
import type { Area, PageContent } from './page-marks';
import type { Figure, PageParts } from './pdf-figures';
import { sameLook, type Panel, type TextLook } from './pdf-looks';
import type { PdfTable } from './pdf-table';
import type { TextLine } from './pdf-text';

export interface PageLink extends Area { url: string }
/** 一頁裡讀得到的所有東西。 */
export interface SourcePage { content: PageContent; size: Size; links: readonly PageLink[]; parts: PageParts }

/** 一張要從頁面上取下來的圖。 */
export interface Picture { page: number; figure: Figure }
export interface TextRun {
  text: string;
  look: TextLook;
  /** 頁首頁尾裡的頁碼，由 Word 自己算。 */
  field?: 'page' | 'pages';
  /** 和文字排在同一行的小圖，例如標題旁邊的商標；這時 `text` 是一個佔位的字。 */
  picture?: Picture;
}
export type Align = 'left' | 'center' | 'right' | 'both';

export interface Rule { space: number; color: string; width: number }

export interface Placed { /** 離上面的內容多遠，單位是點。 */ before: number; /** 從新的一頁開始。 */ newPage: boolean; /** 離左邊界多遠。 */ indent: number }
export interface Paragraph extends Placed {
  kind: 'text';
  runs: TextRun[];
  /** 從第幾頁的哪裡開始；頁首頁尾沒有。 */
  at?: { page: number; top: number };
  /** 標題的層級，1 最大；0 是內文。 */
  level: 0 | 1 | 2 | 3;
  /** 項目符號，由 Word 產生，不在文字裡。 */
  bullet: string | null;
  align: Align;
  /** 第一行比其他行多縮排多少，負的是往外凸。 */
  first: number;
  /** 行距。 */
  pitch: number;
  /** 文字後面的底色，以及底色比文字多出來多少；`inset` 是底色離右邊界多遠。 */
  shade: { color: string; left: number; right: number; top: number; inset: number; /** 左邊有一條不同顏色的粗線。 */ accent?: Rule } | null;
  /** 放在文字後面的照片，離段落的左上角多遠。 */
  behind: Array<Picture & { x: number; y: number }>;
  /** 段落上面或下面的橫線，例如標題下的分隔線；`space` 是離文字多遠。 */
  rules: { top?: Rule; bottom?: Rule };
  /** 一行裡隔得很開的幾段，用定位點對齊；`dots` 是目錄那種點點點。 */
  stops: Array<{ at: number; right: boolean; dots?: boolean }>;
}
export interface Cell { runs: TextRun[]; align: Align; shade: string | null }
export interface TableBlock extends Placed {
  kind: 'table';
  cells: Cell[][];
  merges: PdfTable['merges'];
  widths: number[];
  borders: 'all' | 'rows' | 'none';
  /** 框線的顏色。 */
  line: string;
  /** 每一列至少多高。 */
  heights: number[];
}
export interface PictureBlock extends Placed, Picture { kind: 'picture'; align: Align }
/** 從新的一頁開始，把整頁的圖鋪在文字後面。 */
export interface CoverBlock extends Placed, Picture { kind: 'cover' }
/** 左右並排的幾塊，各自有自己的段落。 */
export interface ColumnsBlock extends Placed {
  kind: 'columns';
  cells: Array<{ width: number; blocks: Block[]; shade: string | null; /** 內容離左右兩邊多遠。 */ pad: number; /** 內容下面多留多少。 */ below: number; /** 左邊的粗線。 */ accent?: Rule }>;
  /** 至少多高。 */
  height: number;
}
export type Block = Paragraph | TableBlock | PictureBlock | ColumnsBlock | CoverBlock;
export interface Section { size: Size; margin: { left: number; right: number; top: number; bottom: number }; blocks: Block[] }
export interface PdfDocument {
  sections: Section[];
  header: Paragraph[];
  footer: Paragraph[];
  /** 每頁都在同樣位置的圖，例如信紙的商標。 */
  floats: Picture[];
  /** 第一頁沒有頁首頁尾，通常是封面。 */
  bareFirst: boolean;
  /** 第一頁的頁碼。 */
  firstNumber: number;
  /** 內文用的字，當作文件的預設。 */
  body: TextLook;
  /** 文字讀不出來、改放整頁圖片的頁；從 0 開始。 */
  asPicture: number[];
  /** 超過 Word 紙張上限、縮小後整頁放圖片的頁；從 0 開始。 */
  oversized: number[];
}
/** Word 的紙張最大 22 吋。 */
export const PAPER_MAX = 1584;

export const BULLET = /^[•●○■□◆◇▪▫‣·※★☆✓✔➤➢❖➔–—-]$/;
/** 一行字拆回一段一段，並記下每一段從哪裡開始。 */
export interface StyledLine {
  line: TextLine;
  runs: TextRun[];
  /** 每一個定位點後面的字從哪裡開始。 */
  starts: number[];
  block: PdfTable | Figure | null;
  /** 文字後面的色塊。 */
  panel: Panel | null;
  rules: Paragraph['rules'];
  /** 同一行裡有小圖。 */
  inline: boolean;
  /** 這一行後面的照片。 */
  behind?: Figure[];
  /** 前面的項目符號或編號：是什麼、從哪裡開始、後面的文字從哪裡開始。畫成圖形的符號不在文字裡，`drawn` 是真的。 */
  item: { mark: string; left: number; text: number; drawn: boolean } | null;
}

export function addRun(runs: TextRun[], text: string, look: TextLook) {
  const last = runs.at(-1);
  if (last && !last.field && !last.picture && sameLook(last.look, look)) last.text += text;
  else if (text) {
    // 底線後面的空白不要跟著畫線。
    const space = last && !last.field && !last.picture && last.look.underline && !look.underline ? / +$/.exec(last.text)?.[0] ?? '' : '';
    if (space && space.length < last!.text.length) last!.text = last!.text.slice(0, -space.length);
    runs.push({ text: space && space.length < last!.text.length + space.length ? space + text : text, look });
  }
}
export const textOf = (runs: readonly TextRun[]) => runs.map(({ text }) => text).join('');

/** 一頁由上往下讀的內容，或左右並排的幾塊。 */
export type PageRegion = { lines: StyledLine[] } | { cells: Array<{ regions: PageRegion[]; bounds: Area; panel: Area | null }> };
export const isTable = (block: StyledLine['block']): block is PdfTable => block !== null && 'rows' in block;

/** 同一塊文字裡每一行對齊哪裡。 */
export function alignOf(lines: readonly Pick<TextLine, 'left' | 'right' | 'size'>[], [left, right]: readonly [number, number]): Align {
  const size = lines[0]!.size;
  const gaps = lines.map((line) => [line.left - left, right - line.right] as const);
  const full = right - left;
  if (gaps.every(([before, after]) => Math.abs(before - after) < Math.max(size * 0.8, full * 0.02)) && gaps.some(([before]) => before > size * 1.2)) return 'center';
  if (gaps.every(([before, after]) => after < size * 0.6 && before > full * 0.25)) return 'right';
  return lines.length > 1 && lines.slice(0, -1).every((line) => Math.abs(line.right - lines[0]!.right) < 0.8 && right - line.right < size) ? 'both' : 'left';
}

/** 表格裡的橫線。 */
export const rulesOf = (table: PdfTable, { across }: PageContent) => (table.turn === 0 ? across.filter(({ at, from, to }) => at > table.top - 9 && at < table.bottom + 9 && to - from > 12 && to > table.columns[0]![0] && from < table.columns.at(-1)![1]) : []);
/** 表格最外面的範圍。沒有直線的表格，橫線常常比字寬一點。 */
export function outerOf(table: PdfTable, content: PageContent): Area {
  const bounds = { left: table.columns[0]![0], right: table.columns.at(-1)![1], top: table.top, bottom: table.bottom };
  if (table.ruled) return bounds;
  const lines = rulesOf(table, content).filter(({ from, to }) => from > bounds.left - 24 && to < bounds.right + 24);
  return { left: Math.min(bounds.left, ...lines.map(({ from }) => from)), right: Math.max(bounds.right, ...lines.map(({ to }) => to)), top: Math.min(bounds.top, ...lines.map(({ at }) => at)), bottom: Math.max(bounds.bottom, ...lines.map(({ at }) => at)) };
}

/** 出現最多次的；`weight` 是每一個算幾次。 */
export function most<T, K>(values: readonly T[], key: (value: T) => K, weight: (value: T) => number = () => 1): K | undefined {
  const counts = new Map<K, number>();
  for (const value of values) counts.set(key(value), (counts.get(key(value)) ?? 0) + weight(value));
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}
