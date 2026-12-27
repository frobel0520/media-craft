/** PDF 裡連在一起畫出來的一小段文字。單位是點，左上角為原點。 */
export interface TextPiece {
  text: string;
  /** 第一個字的基線起點。 */
  x: number;
  y: number;
  /** 沿著書寫方向的長度。 */
  width: number;
  /** 字級。 */
  size: number;
  /** 書寫方向，順時針的角度；0 是由左往右，直書是 90。 */
  angle: number;
  /** 畫面上用來代替的字型，量每個字的寬度時用。 */
  family?: string;
}

/** 一行裡的一段。座標已經轉成橫排：`left` 沿著書寫方向，`top` 是換行的方向。 */
interface Segment {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  size: number;
  /** 由哪幾段組成：在原本清單裡的位置，照順序。 */
  from: number[];
}

/** 照閱讀順序排好的一行。 */
export interface TextLine extends Segment {
  /** 不能和前後接成同一段，例如表格的一列。 */
  alone: boolean;
  /** 和前一行不在同一塊，或離得比較遠。 */
  apart: boolean;
  /** 一塊的第一行而且沒有縮排，可能接著前面的文字：前一欄的最後一行，或前一頁的。 */
  flows: 'column' | 'page' | null;
  /** 這一塊文字的右邊界，寫到這裡才換行的才接得起來；不知道時是無限大。 */
  edge: number;
  /** 分欄時，這一欄從哪裡到哪裡。 */
  column?: readonly [left: number, right: number];
}

export interface PageText {
  lines: TextLine[];
  /** 頁面在換行方向的長度，用來找頁首與頁尾。 */
  height: number;
}

export interface TextOptions {
  /** 把排版造成的換行接起來。 */
  join: boolean;
  /** 每一頁前面標上頁碼。 */
  mark: boolean;
  /** 去掉每頁重複的頁首、頁尾與頁碼。 */
  trim: boolean;
}

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[(values.length - 1) >> 1] ?? 0;

/** 中文、日文、韓文與全形標點：字和字之間不加空白。 */
export const WIDE = /[\u2e80-\u303f\u3040-\u30ff\u3100-\u312f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\ud840-\ud87f][\udc00-\udfff]/;
const lastOf = (text: string) => Array.from(text.slice(-2)).at(-1) ?? '';
const firstOf = (text: string) => Array.from(text.slice(0, 2))[0] ?? '';

/** 有些軟體存出的 PDF 用部首代替一般的字，看起來一樣，卻搜尋不到。 */
const RADICALS: Record<string, string> = {
  '⻁': '虎', '⻄': '西', '⻅': '见', '⻆': '角', '⻋': '车', '⻑': '長', '⻓': '长', '⻔': '门', '⻘': '青', '⻙': '韦', '⻚': '页', '⻛': '风',
  '⻜': '飞', '⻝': '食', '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼', '⻦': '鸟', '⻨': '麦', '⻩': '黄', '⻬': '齐', '⻮': '齿', '⻰': '龙',
};
/** 舊的 TeX 檔案沒有附對照表，引號與連在一起的字母會讀成控制字元。 */
const TEX: Record<string, string> = { '\u0010': '“', '\u0011': '”', '\u001b': 'ff', '\u001c': 'fi', '\u001d': 'fl', '\u001e': 'ffi', '\u001f': 'ffl' };
export const clean = (text: string) => text
  .replace(/[\u2e80-\u2fdf\uf900-\ufaff\ufb00-\ufb06\ufe10-\ufe19\ufe30-\ufe4f]/g, (letter) => RADICALS[letter] ?? letter.normalize('NFKC'))
  .replace(/[\u0010\u0011\u001b-\u001f]/g, (letter) => TEX[letter]!)
  .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b\ufeff]/g, '').replace(/[\u00a0\u2000-\u200a\t\n]/g, ' ');

/** 兩段文字上下重疊超過一半，就是同一行。 */
const sameLine = (a: Segment, b: Segment) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;

/** 兩段之間要不要補空白；字型或顏色不同時，同一個字也會分成好幾段。 */
export function spaceBetween(before: string, after: string, gap: number, size: number): string {
  if (/\s$/.test(before) || /^\s/.test(after)) return '';
  return gap > size * (WIDE.test(lastOf(before)) && WIDE.test(firstOf(after)) ? 0.6 : 0.15) ? ' ' : '';
}

type PlacedPiece = TextPiece & { index: number };

/** 相鄰的碎片接成線段，隔得遠的（另一欄、表格的另一格）分開。 */
function toSegments(pieces: readonly PlacedPiece[]): Segment[] {
  const parts: Segment[] = [];
  for (const { text, x, y, width, size, angle, index } of pieces) {
    const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    const left = x * cos + y * sin;
    const base = y * cos - x * sin;
    parts.push({ text, left, right: left + width, top: base - size * 0.88, bottom: base + size * 0.2, size, from: [index] });
  }
  parts.sort((a, b) => a.left - b.left);
  const segments: Segment[] = [];
  for (const part of parts) {
    let near: Segment | null = null;
    let nearest = Infinity;
    let drawnTwice = false;
    for (const each of segments) {
      if (!sameLine(each, part)) continue;
      const gap = part.left - each.right;
      const size = Math.max(each.size, part.size);
      // 用重疊的字當粗體或陰影時，同樣的字會畫兩次。
      if (gap < -part.size * 0.5 && Math.abs(each.top - part.top) < part.size * 0.2 && part.right <= each.right + part.size * 0.3 && each.text.includes(part.text.trim())) drawnTwice = true;
      if (gap > -size * 0.5 && gap < size && Math.abs(gap) < nearest) [near, nearest] = [each, Math.abs(gap)];
    }
    if (drawnTwice) continue;
    if (!near) {
      segments.push({ ...part });
      continue;
    }
    near.text += spaceBetween(near.text, part.text, part.left - near.right, Math.min(near.size, part.size)) + part.text;
    near.from.push(...part.from);
    // 上標與註解編號比較小，不影響這一行的位置。
    if (part.right - part.left > near.right - near.left && part.size > near.size) [near.top, near.bottom, near.size] = [part.top, part.bottom, part.size];
    near.right = Math.max(near.right, part.right);
  }
  return segments.map((segment) => ({ ...segment, text: segment.text.trim() })).filter(({ text }) => text);
}

/** 朝同一個方向的字接成一段一段，隔得遠的分開；`from` 是用到的 `pieces` 編號。 */
export const segmentsOf = (pieces: readonly TextPiece[], turn: number) => toSegments(pieces.flatMap((piece, index) => (piece.text.trim() && piece.size > 0 && directionOf(piece.angle) === turn ? [{ ...piece, angle: turn, index }] : [])));

/** 同一行的線段放在一起，由上往下、由左往右。 */
function toRows(segments: readonly Segment[]): Segment[][] {
  const rows: Segment[][] = [];
  for (const segment of [...segments].sort((a, b) => a.top - b.top)) {
    const row = rows.slice(-3).find(([first]) => sameLine(first!, segment));
    if (row) row.push(segment);
    else rows.push([segment]);
  }
  return rows.map((row) => row.sort((a, b) => a.left - b.left));
}

const MIN_ROWS = 3;

/** 看起來是一欄文章：好幾行、夠寬，而且大多寫滿。表格的欄位通常很短。 */
function isProse(segments: readonly Segment[]): boolean {
  if (segments.length < MIN_ROWS) return false;
  const [left, right] = [Math.min(...segments.map((each) => each.left)), Math.max(...segments.map((each) => each.right))];
  const width = right - left;
  return width > median(segments.map(({ size }) => size)) * 8 && toRows(segments).length * 1.3 >= segments.length
    && median(segments.map((each) => each.right - each.left)) > width * 0.6;
}

/** 圖和文字混在一起的一欄：只要有連續好幾行寫滿就算。 */
function hasProse(segments: readonly Segment[]): boolean {
  const width = Math.max(...segments.map((each) => each.right)) - Math.min(...segments.map((each) => each.left));
  if (width <= median(segments.map(({ size }) => size)) * 8) return false;
  let full = 0;
  return toRows(segments).some((row) => {
    full = row.length === 1 && row[0]!.right - row[0]!.left > width * 0.8 ? full + 1 : 0;
    return full >= MIN_ROWS + 1;
  });
}

interface Band {
  left: Segment[];
  right: Segment[];
}

/** 橫跨兩欄的標題、圖說把頁面分成好幾段，每一段各自分左右。`across` 是橫跨的那一行。 */
function bandsAt(sorted: readonly Segment[], edge: number, gutter: number): Array<Band | { across: Segment }> {
  const found: Array<Band | { across: Segment }> = [];
  for (const segment of sorted) {
    const side = segment.right <= edge ? 'left' : segment.left >= edge + gutter ? 'right' : null;
    const last = found.at(-1);
    if (!side) found.push({ across: segment });
    else if (last && 'left' in last) last[side].push(segment);
    else found.push({ left: [], right: [], [side]: [segment] } as unknown as Band);
  }
  return found;
}

interface Block {
  segments: Segment[];
  /** 是好幾欄裡的一欄。 */
  column: boolean;
}

/** 找出欄與欄之間的空白帶，把文字分成照順序讀的幾塊；沒有分欄就是一塊。 */
function toBlocks(segments: readonly Segment[], depth = 0): Block[] {
  const whole = [{ segments: [...segments], column: depth > 0 }];
  if (segments.length < MIN_ROWS * 2 || depth > 4) return whole;
  const sorted = [...segments].sort((a, b) => a.top - b.top || a.left - b.left);
  const gutter = median(segments.map(({ size }) => size)) * 0.8;
  const isColumn = (side: Segment[]) => isProse(side) || hasProse(side) || (side.length >= MIN_ROWS * 2 && toBlocks(side, depth + 1).length > 1);
  let best: { bands: ReturnType<typeof bandsAt>; count: number } | null = null;
  for (const edge of new Set(segments.map(({ right }) => Math.ceil(right / 4) * 4))) {
    const before = segments.filter(({ right }) => right <= edge).length;
    if (before < MIN_ROWS || segments.filter(({ left }) => left >= edge + gutter).length < MIN_ROWS) continue;
    const bands = bandsAt(sorted, edge, gutter);
    let count = 0;
    for (const band of bands) if ('left' in band && isColumn(band.left) && isColumn(band.right)) count += band.left.length + band.right.length;
    if (count > (best?.count ?? 0)) best = { bands, count };
  }
  if (!best) return whole;
  const blocks: Block[] = [];
  let plain: Segment[] = [];
  const flush = () => {
    if (plain.length) blocks.push({ segments: plain, column: false });
    plain = [];
  };
  for (const band of best.bands) {
    if ('across' in band) plain.push(band.across);
    else if (isColumn(band.left) && isColumn(band.right)) {
      flush();
      blocks.push(...toBlocks(band.left, depth + 1), ...toBlocks(band.right, depth + 1));
    } else plain.push(...band.left, ...band.right);
  }
  flush();
  return blocks;
}

/** 一塊文字變成一行一行，並記下哪些地方隔得比較開。 */
function toLines({ segments: block, column }: Block): TextLine[] {
  const rows = toRows(block);
  const steps = rows.slice(1).map((row, index) => row[0]!.bottom - rows[index]![0]!.bottom);
  const usual = Math.min(median(steps), median(block.map(({ size }) => size)) * 2.8);
  const left = Math.min(...block.map((each) => each.left));
  const right = Math.max(...block.map((each) => each.right));
  const prose = isProse(block);
  // 名片、投影片的短句不知道邊界在哪裡，不能接。
  const edge = right - left < median(block.map(({ size }) => size)) * 14 ? Infinity : right;
  const lines = rows.map((row, index): TextLine => {
    const [first] = row as [Segment, ...Segment[]];
    const last = row.at(-1)!;
    // 文章裡字距被拉寬的一行，不是表格。
    const spread = isMarked(row) || prose && row.every((each, at) => at === 0 || each.left - row[at - 1]!.right < each.size * 2.5);
    return {
      text: row.map(({ text }) => text).join(spread ? ' ' : '\t'), left: first.left, right: last.right, top: first.top, bottom: first.bottom, size: first.size, from: row.flatMap(({ from }) => from),
      alone: row.length > 1 && !spread, apart: index === 0 || steps[index - 1]! > Math.max(usual * 1.45, first.size * 1.9), edge, ...(column && { column: [left, right] as const }),
      flows: index > 0 || first.left > left + first.size * 0.8 ? null : column ? 'column' : 'page',
    };
  });
  // 引言、註解這類比較窄的文字，用自己的寬度判斷。
  for (let from = 0; from < lines.length;) {
    let to = from + 1;
    while (to < lines.length && !lines[to]!.apart && !lines[to]!.alone && Math.abs(lines[to]!.size - lines[from]!.size) < lines[from]!.size * 0.15) to++;
    const run = lines.slice(from, to);
    const own = Math.max(...run.map((line) => line.right));
    if (run.length >= 4 && run.filter((line) => own - line.right < line.size * 2).length >= run.length * 0.6 && own - Math.min(...run.map((line) => line.left)) > run[0]!.size * 12) for (const line of run) line.edge = own;
    from = to;
  }
  return lines;
}

/** 項目符號或編號後面隔一段空白才是文字，仍然是同一句。 */
const isMarked = ([mark, text, ...more]: readonly Segment[]) => Boolean(mark && text && !more.length && text.left - mark.right < mark.size * 3 && ITEM.exec(mark.text)?.[0].trim() === mark.text.trim());

/** 書寫方向取最接近的 90 度；斜的（例如浮水印）另外放。 */
export const directionOf = (angle: number) => {
  const turned = ((angle % 360) + 360) % 360;
  const nearest = Math.round(turned / 90) * 90;
  return Math.abs(turned - nearest) <= 3 ? nearest % 360 : null;
};

/** 直書有時是一個字一個字往下擺，方向仍然寫成橫的；改成直的才接得起來。 */
function standUp(pieces: readonly TextPiece[]): readonly TextPiece[] {
  const cells = new Set(pieces.filter(({ text }) => Array.from(text.trim()).length === 1 && WIDE.test(text)));
  const near = (a: number, b: number, size: number) => Math.abs(a - b) < size * 0.15;
  const byColumn = [...cells].sort((a, b) => a.x - b.x || a.y - b.y);
  const stacked = new Set<TextPiece>();
  let sideways = 0;
  byColumn.forEach((piece, index) => {
    const below = byColumn[index + 1];
    if (below && near(below.x, piece.x, piece.size) && below.y > piece.y && below.y - piece.y < piece.size * 1.4) stacked.add(piece).add(below);
  });
  if (stacked.size * 2 < pieces.length) return pieces;
  const byRow = [...cells].sort((a, b) => a.y - b.y || a.x - b.x);
  byRow.forEach((piece, index) => {
    const next = byRow[index + 1];
    if (next && near(next.y, piece.y, piece.size) && next.x - piece.x < piece.size * 1.4) sideways++;
  });
  if (sideways * 2 > stacked.size) return pieces;
  return pieces.map((piece) => (cells.has(piece) ? { ...piece, text: piece.text.trim(), x: piece.x + piece.size * 0.12, y: piece.y - piece.size * 0.88, width: piece.size, angle: 90 } : piece));
}

/** 依版面排好一頁的文字。 */
export function readPage(pieces: readonly TextPiece[], { width, height }: { width: number; height: number }): PageText {
  const groups = new Map<number | null, PlacedPiece[]>();
  const upright = pieces.filter(({ angle, text, size }) => directionOf(angle) === 0 && text.trim() && size > 0);
  const standing = new Map(standUp(upright).map((piece, index) => [upright[index]!, piece]));
  for (const [index, original] of pieces.entries()) {
    const piece = standing.get(original) ?? original;
    const text = clean(piece.text);
    if (!text.trim() || piece.size <= 0) continue;
    const direction = directionOf(piece.angle);
    const group = groups.get(direction) ?? [];
    groups.set(direction, group);
    group.push({ ...piece, text, angle: direction ?? piece.angle, index });
  }
  const amount = (list: readonly TextPiece[]) => list.reduce((sum, { text }) => sum + text.length, 0);
  // 字最多的方向先讀，斜的放最後。
  const ordered = [...groups].sort(([a, one], [b, other]) => Number(a === null) - Number(b === null) || amount(other) - amount(one));
  const lines = ordered.flatMap(([direction, list]) => {
    const segments = toSegments(list);
    if (direction === null) return segments.map((segment) => ({ ...segment, alone: true, apart: true, flows: null, edge: segment.right }));
    return toBlocks(segments).flatMap(toLines);
  });
  const main = ordered[0]?.[0] ?? 0;
  return { lines, height: main === 90 || main === 270 ? width : height };
}

/** 新的一段開頭：項目符號或編號。 */
export const ITEM = /^(?:[•●○■□◆◇▪▫‣·※★☆✓✔➤➢\-–—*]\s?|[(（]?(?:\d{1,3}|[一二三四五六七八九十]{1,3})[)）.、．](?!\d)|[(（]?(?:[a-zA-Z]|[ivxIVX]{1,4})(?:[)）、．](?!\d)|\.(?![\da-zA-Z]))|第[一二三四五六七八九十百\d]+[章節條項款])/;

/** 後面這一行是不是接著前面寫下來的，只是寫到邊界才換行。 */
export function continues(before: TextLine, after: TextLine, newPage: boolean): boolean {
  const flows = after.flows === 'column' || (newPage && after.flows !== null);
  if (flows && /[。！？.!?:：」』]$/.test(before.text)) return false;
  if (before.alone || after.alone || (after.apart && !flows) || Math.abs(before.size - after.size) > before.size * 0.15 || ITEM.test(after.text)) return false;
  const { size } = before;
  // 開頭縮排是新的一段；項目的第二行對齊文字，不算。
  if (!flows && after.left > before.left + size * (ITEM.test(before.text) ? 4 : 0.8)) return false;
  const wide = WIDE.test(firstOf(after.text));
  const word = wide ? firstOf(after.text) : after.text.split(/\s/, 1)[0]!;
  const letters = after.text.length || 1;
  const needed = wide ? size : ((after.right - after.left) * word.length) / letters + size * 0.25;
  // 後面第一個字詞放得下卻換行，就是作者自己換的。
  return before.right + needed > before.edge - size * (wide ? 1.2 : 0.4);
}

/** 接起來：中文直接接，英文補空白，斷字的連字號拿掉。 */
export function joinLines(before: string, after: string): string {
  if (/\u00ad$/.test(before) || (/[A-Za-z][-\u2010]$/.test(before) && /^[a-z]/.test(after))) return before.slice(0, -1) + after;
  return before + (WIDE.test(lastOf(before)) || WIDE.test(firstOf(after)) || /[A-Za-z]-$/.test(before) ? '' : ' ') + after;
}

/** 頁首或頁尾的一行，換頁時只有數字會變；一樣的行會得到一樣的結果，不在頁首頁尾時是 null。 */
export function marginKey({ top, bottom, text }: TextLine, height: number): string | null {
  if (bottom > height * 0.12 && top < height * 0.88) return null;
  return `${top < height / 2 ? '上' : '下'}${text.replace(/\d+|[ivxlc]+(?=\W*$)/gi, '#').replace(/\s+/g, ' ')}`;
}

/** 每頁都在同樣的位置出現、只有數字不同的行。 */
function repeated(pages: readonly PageText[]): Set<TextLine> {
  const seen = new Map<string, TextLine[]>();
  for (const { lines, height } of pages) {
    const found = new Set<string>();
    for (const line of lines) {
      const key = marginKey(line, height);
      if (key === null || found.has(key)) continue;
      found.add(key);
      seen.set(key, [...(seen.get(key) ?? []), line]);
    }
  }
  return new Set([...seen.values()].filter((lines) => lines.length >= 3 && lines.length >= pages.length * 0.4).flat());
}

/** 選到的幾頁變成純文字。`numbers` 是每一頁的頁碼。 */
export function toText(pages: readonly PageText[], numbers: readonly number[], { join, mark, trim }: TextOptions): string {
  const dropped = trim ? repeated(pages) : null;
  const output: string[] = [];
  let last: { line: TextLine; page: number } | null = null;
  pages.forEach(({ lines }, page) => {
    if (mark) {
      if (output.length) output.push('');
      output.push(`【第 ${numbers[page]!.toLocaleString()} 頁】`);
      last = null;
    }
    for (const line of lines) {
      if (dropped?.has(line)) continue;
      const newPage: boolean = last !== null && last.page !== page;
      if (join && last && (!newPage || numbers[page]! - numbers[last.page]! === 1) && continues(last.line, line, newPage)) output.push(joinLines(output.pop()!, line.text));
      else {
        if (last && (line.apart || newPage)) output.push('');
        output.push(line.text);
      }
      last = { line, page };
    }
  });
  return output.join('\n').replace(/\u00ad/g, '');
}

/** 字型沒有附文字對照表時，取出來的會是看不懂的符號，幾乎沒有字。 */
export function looksGarbled({ lines }: { lines: ReadonlyArray<Pick<TextLine, 'text'>> }): boolean {
  // 目錄的點點點、填空的底線、要打勾的格子，以及用部首代替的字不算。
  const letters = lines.map(({ text }) => text).join('').replace(/\s/g, '').replace(/[□■☐☑☒○●\u2e80-\u2fdf]/g, '').replace(/(.)\1{2,}/g, '$1');
  const odd = letters.match(/[\p{P}\p{S}\p{Co}\p{Cc}\ufffd]/gu)?.length ?? 0;
  if (odd >= 20 && odd > letters.length * 0.3) return true;
  // 也有把字型裡的編號當成文字的，讀出來是好幾國的字母混在一起。
  return new Set((letters.match(/[\u0250-\u036f\u0530-\u1dff]/g) ?? []).map((letter) => letter.charCodeAt(0) >> 7)).size >= 5;
}

/** 文字檔的檔名。 */
export const textName = (name: string) => name.replace(/(\.pdf)?$/i, '.txt');
