import type { Size } from './crop-box';
import { overlap, type Area, type Letter, type Shape } from './page-marks';
import { addRun, BULLET, textOf, type SourcePage, type TextRun } from './pdf-blocks';
import { garbledPages, isDot, styleLine } from './pdf-document';
import { tableArea, toPage } from './pdf-figures';
import { BLANK, fillsOf, panelAt, toPieces, type StyledPiece } from './pdf-looks';
import { directionOf, ITEM, joinLines, segmentsOf, WIDE, type TextLine } from './pdf-text';
import { slideWidth } from './slide-fonts';

/** 投影片上的一段；`left` 是文字從方塊的哪裡開始，`hang` 是項目符號在文字前面多遠，負的是第一行往右縮排多少。 */
export interface SlideParagraph {
  runs: TextRun[];
  /** 由 PowerPoint 產生的項目符號；編號留在文字裡，後面接定位點。 */
  bullet: { mark: string; color: string; scale: number } | null;
  left: number;
  hang: number;
  /** 第一行的基線離上一段最後一行多遠；第一段是 0。 */
  step: number;
  /** 寫到邊界自動換行的段落，行與行的距離；只有一行時是 null。 */
  pitch: number | null;
  /** 這一段有幾行。 */
  lines: number;
  /** 代用的字型比較寬時，每個字的間距縮小多少，才放得進原本的寬度；0 或負數。 */
  fit: number;
}
/** 一個文字方塊。位置是轉正之後的，再繞著原點順時針轉 `turn` 度。 */
export interface SlideText {
  turn: number;
  /** 直書：字是正的，由上往下寫。 */
  vertical: boolean;
  left: number;
  right: number;
  /** 第一行與最後一行的基線。 */
  base: number;
  last: number;
  align: 'left' | 'center' | 'right' | 'justify';
  /** 有段落需要自動換行。 */
  wraps: boolean;
  paragraphs: SlideParagraph[];
}
/** 可以單獨移動的圖片；`only` 是畫它的指令。 */
export interface SlidePhoto extends Area { only: number[]; /** 一點有幾個像素。 */ density: number }
export interface Slide {
  page: number;
  size: Size;
  texts: SlideText[];
  photos: SlidePhoto[];
  /** 已經變成文字或圖片，背景裡不要再畫的指令。 */
  except: number[];
  /** 文字讀不出來，和其他東西一起畫進背景。 */
  flat: boolean;
}

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[(values.length - 1) >> 1] ?? 0;
const width = ({ left, right }: Area) => right - left;
const height = ({ top, bottom }: Area) => bottom - top;

/** 一行字；位置是轉正之後的。 */
interface Line extends Area {
  base: number;
  size: number;
  runs: TextRun[];
  /** `drawn` 是畫出小圓點的指令。 */
  item: { mark: string; left: number; text: number; drawn?: number } | null;
  /** 換了字型之後，每個字要靠近多少。 */
  fit: number;
  /** 在哪一個色塊上，或在哪一個表格裡；不同的不能放進同一個方塊。 */
  place: string;
}

/** 有自己的位置、不必猜的底線，改用文字的底線；猜不準的留在背景裡。 */
function takeRules(pieces: readonly StyledPiece[], shapes: readonly Shape[]): number[] {
  const taken: number[] = [];
  const kept = new Set<StyledPiece>();
  for (const shape of shapes) {
    if (shape.kind !== 'line' || width(shape) < 3 || height(shape) > 3) continue;
    const at = (shape.top + shape.bottom) / 2;
    const own = pieces.filter(({ look, angle, x, y, width: length, size }) => angle === 0 && (look.underline || look.strike) && x < shape.right && x + length > shape.left
      && (look.underline ? at > y && at < y + size * 0.25 : at < y - size * 0.15 && at > y - size * 0.45));
    if (!own.length || own.reduce((sum, piece) => sum + Math.min(shape.right, piece.x + piece.width) - Math.max(shape.left, piece.x), 0) < width(shape) * 0.8) continue;
    if (shape.drawn !== undefined) taken.push(shape.drawn);
    own.forEach((piece) => kept.add(piece));
  }
  for (const piece of pieces) if (!kept.has(piece)) piece.look = { ...piece.look, underline: false, strike: false };
  return taken;
}

/** 單獨的照片：畫在後面的圖形沒有蓋到它，移動之後才不會露出奇怪的地方。切成一條一條的圖片合成一張。 */
function takePhotos(shapes: readonly Shape[], size: Size): SlidePhoto[] {
  const paper = { left: 0, top: 0, right: size.width, bottom: size.height };
  const strips: Array<Area & { shapes: Shape[] }> = [];
  for (const shape of shapes) {
    const seen = shape.kind === 'image' && shape.drawn !== undefined ? overlap(shape, paper) : null;
    if (!seen || width(seen) < 1 || height(seen) < 1) continue;
    const next = strips.find((each) => (Math.abs(each.left - seen.left) < 1 && Math.abs(each.right - seen.right) < 1 && (Math.abs(each.bottom - seen.top) < 1 || Math.abs(each.top - seen.bottom) < 1))
      || (Math.abs(each.top - seen.top) < 1 && Math.abs(each.bottom - seen.bottom) < 1 && (Math.abs(each.right - seen.left) < 1 || Math.abs(each.left - seen.right) < 1)));
    if (next) Object.assign(next, { left: Math.min(next.left, seen.left), top: Math.min(next.top, seen.top), right: Math.max(next.right, seen.right), bottom: Math.max(next.bottom, seen.bottom), shapes: [...next.shapes, shape] });
    else strips.push({ ...seen, shapes: [shape] });
  }
  return strips.flatMap((strip): SlidePhoto[] => {
    if (width(strip) < 12 || height(strip) < 12 || width(strip) * height(strip) > size.width * size.height * 0.85) return [];
    const only = strip.shapes.map(({ drawn }) => drawn!);
    const first = Math.min(...only);
    const covers = shapes.some((shape) => {
      if (shape.kind === 'image' || !(shape.drawn !== undefined && shape.drawn > first)) return false;
      const both = overlap(shape, strip);
      // 邊框與貼著邊的線不算。
      return both !== null && (shape.kind === 'line' ? width(both) + height(both) > 8 && both.top > strip.top + 2 && both.bottom < strip.bottom - 2 && both.left > strip.left - 2 : width(both) > 2 && height(both) > 2);
    });
    // 同一個指令畫好幾張時分不開。
    const shared = shapes.some((shape) => !strip.shapes.includes(shape) && shape.drawn !== undefined && only.includes(shape.drawn));
    if (covers || shared) return [];
    const { left, top, right, bottom } = strip;
    return [{ left, top, right, bottom, only, density: Math.max(...strip.shapes.map((shape) => (shape.pixels ? shape.pixels / Math.max(1, width(shape)) : 2))) }];
  });
}

/** 換了字型之後比原本寬多少，平均分給每個字；差一點點的不管，也不縮到擠在一起。 */
function fitOf(runs: readonly TextRun[], room: number, size: number): number {
  let [natural, count] = [0, 0];
  for (const { text, look } of runs) {
    const each = slideWidth(text, look);
    if (each === null) return 0;
    natural += each;
    count += Array.from(text).length;
  }
  const fit = count > 1 ? (room - natural) / count : 0;
  return fit < -size * 0.004 ? Math.max(-size * 0.06, fit) : 0;
}

/** 項目符號或編號後面的字實際從哪裡開始；兩者常常寫在同一段裡。 */
function afterMark(letters: readonly Letter[], mark: string, { left, right, size }: { left: number; right: number; size: number }, base: number): number | null {
  const row = letters.filter(({ x, y, angle, text }) => Math.abs(angle) < 3 && Math.abs(y - base) < size * 0.3 && x > left - size * 0.1 && x < right && text.trim()).sort((a, b) => a.x - b.x);
  let length = 0;
  for (const letter of row) {
    if (length >= mark.length) return letter.x;
    length += letter.text.trim().length;
  }
  return null;
}

function linesOf(pieces: readonly StyledPiece[], turn: number, letters: readonly Letter[], dots: readonly Shape[], place: string): Line[] {
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  return segmentsOf(pieces, turn).map((segment): Line => {
    const { left, right, top, bottom, size } = segment;
    const line: TextLine = { ...segment, alone: false, apart: false, flows: null, edge: Infinity };
    const { runs } = styleLine(line, pieces, [], 0);
    const own = segment.from.map((index) => pieces[index]!);
    // 項目符號的基線常常和文字不同，照最長的那一段。
    const longest = own.reduce((best, piece) => (piece.width > best.width ? piece : best));
    const base = longest.y * cos - longest.x * sin;
    // 瀏覽器輸出的 PDF 把項目符號畫成小圓點。
    const dot = dots.find((each) => turn === 0 && each.right < left && each.right > left - size * 3 && (each.top + each.bottom) / 2 > top && (each.top + each.bottom) / 2 < bottom);
    let item: Line['item'] = null;
    if (dot) item = { mark: dot.color ? (dot.kind === 'box' ? '▪' : '•') : dot.kind === 'box' ? '□' : '○', left: dot.left, text: left, drawn: dot.drawn! };
    else {
      const mark = ITEM.exec(segment.text)?.[0].trim();
      const text = mark && turn === 0 && segment.text.trim().length > mark.length ? afterMark(letters, mark, segment, base) : null;
      if (mark && text && text - left < size * 5) item = { mark, left, text };
    }
    return { left, right, top, bottom, base, size, runs, item, fit: fitOf(runs, right - left, size), place };
  });
}

const near = (a: number, b: number, slack: number) => Math.abs(a - b) < slack;
const startOf = (line: Line) => line.item?.text ?? line.left;

interface Group {
  lines: Line[];
  /** 還可能是對齊哪一邊。 */
  align: Array<'left' | 'center' | 'right'>;
  /** 有的行往右縮排，是新段落的開頭。 */
  indented: boolean;
}
/** 名片、標籤的短句不知道邊界在哪裡，寬到這個程度才當成一段文章。 */
const isWide = ({ left, right, size }: Pick<Line, 'left' | 'right' | 'size'>) => right - left > size * 14;

/** 上下相鄰、對齊同一邊的放進同一個方塊。 */
function groupLines(lines: readonly Line[]): Group[] {
  const groups: Group[] = [];
  for (const line of [...lines].sort((a, b) => a.base - b.base || a.left - b.left)) {
    let best: { group: Group; align: Group['align']; step: number; indented: boolean } | null = null;
    for (const group of groups) {
      const last = group.lines.at(-1)!;
      const step = line.base - last.base;
      const size = Math.max(line.size, last.size);
      if (line.place !== last.place || step < size * 0.7 || step > size * 2.2) continue;
      const slack = size * 0.35;
      const listed = group.lines.some(({ item }) => item);
      const alike = near(line.size, last.size, size * 0.18);
      const edge = Math.min(...group.lines.map((each) => each.left));
      let indented = false;
      const align = group.align.filter((side) => {
        if (side === 'center') return alike && !line.item && !listed && near(line.left + line.right, last.left + last.right, slack * 2);
        if (side === 'right') return alike && !line.item && !listed && near(line.right, last.right, slack * 0.6);
        // 項目可以有好幾層，每一層的縮排與字級不同。
        if (listed) return group.lines.some((each) => near(startOf(line), startOf(each), slack)) || (line.item !== null && Math.abs(startOf(line) - startOf(last)) < size * 5 && line.size > last.size * 0.6);
        if (!alike) return false;
        if (near(startOf(line), edge, slack) || (line.item !== null && near(line.item.left, edge, slack))) return true;
        // 段落的第一行縮排：後面的行退回左邊，或是下一段又縮排。
        const shift = Math.abs(line.left - edge);
        indented = !line.item && shift > size * 0.8 && shift < size * 4.5 && (line.left > edge ? group.lines.length > 1 && isWide(group.lines[0]!) : group.lines.length === 1 && isWide(last));
        return indented;
      });
      if (align.length && (!best || step < best.step)) best = { group, align, step, indented };
    }
    // 中間隔著別的字就不是同一塊。
    if (best && !lines.some((each) => each !== line && !best!.group.lines.includes(each) && each.base > best!.group.lines.at(-1)!.base && each.base < line.base && each.left < line.right && each.right > line.left)) {
      best.group.lines.push(line);
      best.group.align = best.align;
      best.group.indented ||= best.indented;
    } else groups.push({ lines: [line], align: ['left', 'center', 'right'], indented: false });
  }
  return groups;
}

/** 去掉前面的項目符號。 */
function dropMark(runs: readonly TextRun[], mark: string): TextRun[] {
  let left = mark.length;
  const rest: TextRun[] = [];
  for (const run of runs) {
    const cut = Math.min(left, run.text.trimStart().length ? run.text.length - run.text.trimStart().length + left : run.text.length);
    const text = left > 0 ? run.text.slice(cut) : run.text;
    left = Math.max(0, left - run.text.trim().length);
    const shown = rest.length ? text : text.trimStart();
    if (shown) rest.push({ ...run, text: shown });
  }
  return rest;
}

/** 目錄用一整排的點把標題和頁碼連起來。 */
const LEADER = /(?:[.．·…]\s?){6}/;

/** 前一行寫滿了才換行，兩行是同一段。 */
function isWrapped(before: Line, after: Line, [left, right]: readonly [number, number], align: 'left' | 'center' | 'right', pitch: number): boolean {
  if (after.item || !near(before.size, after.size, before.size * 0.12) || !isWide({ left, right, size: before.size })) return false;
  const [head, text] = [textOf(before.runs), textOf(after.runs).trim()];
  if (LEADER.test(head) || LEADER.test(text)) return false;
  // 段落之間空得比較開。
  if (after.base - before.base > pitch * 1.25) return false;
  // 置中的常常是一行一件事，字型不同就是另一件。
  if (align === 'center' && before.runs.at(-1)!.look.font !== after.runs[0]!.look.font) return false;
  if (/[。！？.!?:：]$/.test(head) && right - before.right > before.size * 2) return false;
  // 又縮排了，是下一段的開頭。
  if (align === 'left' && after.left > Math.min(startOf(before), before.left) + before.size * 0.8 && after.left > left + before.size * 0.8 && !before.item) return false;
  const word = WIDE.test(text[0] ?? '') ? 1 : /^\S*/.exec(text)![0].length;
  const room = align === 'center' ? right - left - width(before) : align === 'right' ? before.left - left : right - before.right;
  return room < (width(after) * word) / Math.max(1, text.length) + before.size * 0.6;
}

/** 接上同一段的下一行；行尾的連字號拿掉，英文之間補空白。 */
function append(runs: TextRun[], more: readonly TextRun[]): void {
  const [head, tail] = [textOf(runs), textOf(more)];
  const extra = joinLines(head, tail).length - head.length - tail.length;
  if (extra < 0) runs.at(-1)!.text = runs.at(-1)!.text.slice(0, extra);
  more.forEach((run, at) => addRun(runs, !at && extra > 0 && !/\s$/.test(head) ? ` ${run.text}` : run.text, run.look));
}

/** 只有一行，或每行一樣寬時，看不出對齊哪裡；放在頁面或色塊正中間的，當作置中。 */
function alignOf({ lines, align, indented }: Group, middles: readonly number[], room: number): 'left' | 'center' | 'right' {
  const [first] = lines as [Line];
  const middle = middles.some((each) => near(first.left + first.right, each * 2, first.size * 0.3));
  if (lines.length === 1) return !first.item && middle && width(first) < room * 0.7 ? 'center' : 'left';
  const uneven = Math.max(...lines.map(width)) - Math.min(...lines.map(width)) > first.size;
  if (align.includes('center') && uneven && (indented || middle || !align.includes('left'))) return 'center';
  return align.includes('left') ? 'left' : align[0]!;
}

function toText(group: Group, turn: number, vertical: boolean, middles: readonly number[], room: number): SlideText {
  const { lines } = group;
  const align = alignOf(group, middles, room);
  const [left, right] = [Math.min(...lines.map((line) => line.item?.left ?? line.left)), Math.max(...lines.map((line) => line.right))];
  const paragraphs: SlideParagraph[] = [];
  /** 最近的兩行離多遠。 */
  const nearest = Math.min(...lines.slice(1).map((line, index) => line.base - lines[index]!.base));
  let steps: number[] = [];
  /** 後面還接著寫的那幾行，右邊有多不整齊。 */
  const full: number[] = [];
  lines.forEach((line, index) => {
    const before = lines[index - 1];
    const step = before ? line.base - before.base : 0;
    const open = paragraphs.at(-1);
    if (before && open && isWrapped(before, line, [left, right], align, nearest)) {
      append(open.runs, line.runs);
      open.fit = Math.min(open.fit, line.fit);
      // 第一行縮排，後面的行才是真正的左邊。
      if (align === 'left' && !before.item && open.lines === 1 && line.left < before.left - line.size * 0.8) Object.assign(open, { left: line.left - left, hang: line.left - before.left });
      steps.push(step);
      full.push(right - before.right);
      open.pitch = median(steps);
      open.lines++;
      return;
    }
    steps = [];
    const { item } = line;
    const bullet = item && BULLET.test(item.mark) ? item.mark : null;
    // 單獨一行的編號照原本的寫法，不必用定位點對齊。
    const listed = item && (bullet || lines.length > 1);
    const rest = listed && item.drawn === undefined ? dropMark(line.runs, item.mark) : line.runs.map((run) => ({ ...run }));
    const look = line.runs[0]!.look;
    const drawn = item?.drawn !== undefined;
    paragraphs.push({
      runs: listed && !bullet ? [{ text: `${item.mark}\t`, look }, ...rest] : rest,
      bullet: bullet ? { mark: bullet, color: look.color, scale: drawn ? 1 : look.size / Math.max(1, rest[0]?.look.size ?? look.size) } : null,
      left: align === 'left' ? (listed ? item.text : line.left) - left : 0, hang: listed ? item.text - item.left : 0, step, pitch: null, lines: 1, fit: line.fit,
    });
  });
  const wraps = paragraphs.some((paragraph) => paragraph.lines > 1);
  const even = align === 'left' && full.length > 1 && full.every((rest) => rest < lines[0]!.size * 0.08);
  return { turn, vertical, left, right, base: lines[0]!.base, last: lines.at(-1)!.base, align: even ? 'justify' : align, wraps, paragraphs };
}

/** 斜的字：同一條線上接著寫的放進同一個方塊。 */
function slanted(pieces: readonly StyledPiece[]): SlideText[] {
  const texts: SlideText[] = [];
  let last: { angle: number; size: number; text: SlideText } | null = null;
  for (const { text, look, angle, x, y, width: length, size } of pieces) {
    if (directionOf(angle) !== null) continue;
    const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    const [left, base] = [x * cos + y * sin, y * cos - x * sin];
    const gap = last && Math.abs(last.angle - angle) < 1 && Math.abs(last.text.base - base) < size * 0.2 ? left - last.text.right : Infinity;
    if (last && gap > -size * 0.3 && gap < size * 0.6) {
      const { runs } = last.text.paragraphs[0]!;
      addRun(runs, `${gap > size * 0.15 && !/\s$/.test(textOf(runs)) ? ' ' : ''}${text}`, look);
      last.text.right = left + length;
      continue;
    }
    const made: SlideText = {
      turn: angle, vertical: false, left, right: left + length, base, last: base, align: 'left', wraps: false,
      paragraphs: [{ runs: [{ text, look }], bullet: null, left: 0, hang: 0, step: 0, pitch: null, lines: 1, fit: 0 }],
    };
    texts.push(made);
    last = { angle, size, text: made };
  }
  return texts;
}

function readSlide({ content, size, links, parts }: SourcePage, page: number, flat: boolean, movable: boolean): Slide {
  const photos = movable ? takePhotos(content.shapes, size) : [];
  const except = photos.flatMap(({ only }) => only);
  if (flat) return { page, size, texts: [], photos: [], except: [], flat };
  // 掃描檔辨識出來的字疊在影像上，看不到，也不必搬。
  const letters = content.letters.filter(({ look }) => !look?.hidden);
  const fills = fillsOf(content);
  const paper = { left: -1e4, top: -1e4, right: 1e4, bottom: 1e4 };
  // 顏色不必調整：後面的底色也會一起搬過去。
  const pieces = toPieces(content, links, letters, fills, [paper], true).filter(({ text }) => text.trim() && !text.includes(BLANK));
  except.push(...takeRules(pieces, content.shapes));
  const tables = parts.tables.map(tableArea);
  const spotOf = (piece: StyledPiece): string => {
    const [x, y] = [piece.x + Math.min(piece.width, piece.size) / 2, piece.y - piece.size * 0.3];
    const table = tables.findIndex((area) => x >= area.left && x <= area.right && y >= area.top && y <= area.bottom);
    // 表格的每一行各自一個方塊，才不會整欄連在一起。
    if (table >= 0) return `table ${table} ${piece.y}`;
    const panel = panelAt(fills, x, y);
    // 只比字高一點的是螢光筆或行內的底色，不必拆開。
    return panel && height(panel) > piece.size * 1.8 ? [panel.left, panel.top, panel.right, panel.bottom].map(Math.round).join() : '';
  };
  const dots = content.shapes.filter((shape) => shape.drawn !== undefined && isDot(shape));
  const middles = [size.width / 2, ...fills.filter((shape) => width(shape) > 40).map(({ left, right }) => (left + right) / 2)];
  const texts = [0, 90, 180, 270].flatMap((turn) => [false, true].flatMap((vertical) => {
    // 不同色塊上的字靠得再近，也不是同一行。
    const places = new Map<string, StyledPiece[]>();
    for (const piece of pieces) {
      if (directionOf(piece.angle) !== turn || Boolean(piece.look.vertical) !== vertical) continue;
      const spot = spotOf(piece);
      places.set(spot, [...places.get(spot) ?? [], piece]);
    }
    const lines = [...places].flatMap(([place, own]) => linesOf(own, turn, letters, dots, place));
    return groupLines(lines).map((group) => {
      except.push(...group.lines.flatMap(({ item }) => item?.drawn ?? []));
      return toText(group, turn, vertical, turn === 0 ? middles : [], size.width);
    });
  }));
  texts.push(...slanted(pieces));
  return { page, size, texts, photos, except, flat };
}

/** 每一頁變成一張投影片：文字方塊、可以移動的照片，其他的是背景。 */
export function readSlides(sources: readonly SourcePage[], { photos }: { photos: boolean }): Slide[] {
  const garbled = garbledPages(sources);
  return sources.map((source, page) => readSlide(source, page, garbled.includes(page), photos));
}

/** 文字方塊的中心在頁面上的哪裡。 */
export function centreOf({ turn, left, right }: Pick<SlideText, 'turn' | 'left' | 'right'>, top: number, bottom: number) {
  return toPage((left + right) / 2, (top + bottom) / 2, turn);
}
