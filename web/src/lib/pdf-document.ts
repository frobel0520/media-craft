import type { Size } from './crop-box';
import { arrange, isColumned, type Box, type LayoutPart } from './page-layout';
import type { Area, Shape } from './page-marks';
import { addRun, alignOf, BULLET, isTable, most, outerOf, PAPER_MAX, textOf, type PageRegion, type Paragraph, type PdfDocument, type Picture, type Section, type SourcePage, type StyledLine, type TextRun } from './pdf-blocks';
import { coverOf, middleOf, tableArea, toPage, type Figure, type PageParts } from './pdf-figures';
import { Flow, type FlowContext } from './pdf-flow';
import { BLANK, fillsOf, fontKind, panelAt, PLAIN, toPieces, type StyledPiece, type TextLook } from './pdf-looks';
import { flowGutter, joinTables, type PdfTable } from './pdf-table';
import { ITEM, looksGarbled, marginKey, readPage, segmentsOf, directionOf, type TextLine } from './pdf-text';

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[(values.length - 1) >> 1] ?? 0;

type HeldPiece = StyledPiece & { block?: PdfTable | Figure };
/** 表格與圖用一個看不見的字佔位置，和文字一起排順序。 */
const HOLDER = '\ufffc';

/** `line.text` 已經排好空白與定位點，把每個字的樣子對回去。 */
export function styleLine(line: TextLine, pieces: readonly HeldPiece[], dots: readonly Shape[], page: number): Pick<StyledLine, 'runs' | 'starts' | 'item' | 'inline'> {
  const runs: TextRun[] = [];
  const parts = line.from.map((at) => pieces[at]!);
  const letters = parts.flatMap((piece) => Array.from(piece.text.replace(/\s/g, ''), () => piece));
  const starts: number[] = [];
  const base = parts.reduce((best, piece) => (piece.size > best.size ? piece : best), parts[0]!);
  const [cos, sin] = [Math.cos((base.angle * Math.PI) / 180), Math.sin((base.angle * Math.PI) / 180)];
  let at = 0;
  let look = parts[0]!.look;
  let fresh = false;
  for (const letter of Array.from(line.text)) {
    if (letter === '\t') fresh = true;
    if (letter.trim()) {
      const piece = letters[at++];
      if (piece) {
        const lift = (base.y - piece.y) * cos - (base.x - piece.x) * sin;
        const raised = piece.size < base.size * 0.85 && piece.size > base.size * 0.4 && Math.abs(lift) > base.size * 0.1 ? (lift > 0 ? 'super' as const : 'sub' as const) : null;
        look = raised ? { ...piece.look, size: base.look.size, raised } : piece.look;
        if (fresh) starts.push(piece.x * cos + piece.y * sin);
        fresh = false;
        if (piece.block) {
          runs.push({ text: letter, look, picture: { page, figure: piece.block as Figure } });
          continue;
        }
      }
    }
    if (letter === BLANK) addRun(runs, '\u00a0', look);
    else addRun(runs, letter, letter.trim() ? look : { ...look, underline: look.underline && letter !== '\t' });
  }
  return { runs, starts, item: itemOf(line, parts, dots), inline: runs.some(({ picture }) => picture) };
}

/** 一行開頭的項目符號或編號。瀏覽器輸出的 PDF 把符號畫成小圓點，不是文字。 */
function itemOf(line: TextLine, parts: readonly StyledPiece[], dots: readonly Shape[]): StyledLine['item'] {
  const { left, top, bottom, size, text } = line;
  const dot = parts[0]!.angle === 0 && dots.find((each) => each.right < left && each.right > left - size * 3 && (each.top + each.bottom) / 2 > top && (each.top + each.bottom) / 2 < bottom);
  if (dot) return { mark: dot.color ? (dot.kind === 'box' ? '▪' : '•') : dot.kind === 'box' ? '□' : '○', left: dot.left, text: left, drawn: true };
  const mark = ITEM.exec(text)?.[0].trim();
  if (!mark) return null;
  let length = 0;
  for (const [index, piece] of parts.entries()) {
    length += piece.text.replace(/\s/g, '').length;
    const next = parts[index + 1];
    if (length > mark.length || !next) break;
    if (length === mark.length) return { mark, left, text: next.x * Math.cos((next.angle * Math.PI) / 180) + next.y * Math.sin((next.angle * Math.PI) / 180), drawn: false };
  }
  return BULLET.test(mark) ? { mark, left, text: left + size * 1.2, drawn: false } : null;
}
/** 可能是項目符號的小圖形。 */
export const isDot = (each: Shape) => {
  const [width, height] = [each.right - each.left, each.bottom - each.top];
  return each.kind !== 'image' && width > 1.2 && width < 9 && Math.abs(width - height) < width * 0.3;
};

interface ReadPage { regions: PageRegion[]; height: number; size: Size; turn: number; /** 整頁的圖。 */ cover: Figure | null; panels: readonly Area[] }
const linesOf = (regions: readonly PageRegion[]): StyledLine[] => regions.flatMap((region) => ('lines' in region ? region.lines : region.cells.flatMap(({ regions: inner }) => linesOf(inner))));
/** 程式碼與打字機文件的字一樣寬，中間隔開的地方補上一樣多的空白，換了字型還是對齊。 */
function alignCode<T extends StyledPiece>(pieces: T[], listings: readonly Area[]): T[] {
  if (!pieces.some(({ look }) => look.font === 'mono')) return pieces;
  const rows = pieces.filter(({ angle }) => angle === 0).sort((a, b) => (Math.abs(a.y - b.y) > Math.min(a.size, b.size) * 0.4 ? a.y - b.y : a.x - b.x));
  rows.forEach((piece, index) => {
    const next = rows[index + 1];
    const each = piece.width / Math.max(1, Array.from(piece.text.trimEnd()).length);
    if (!next || piece.look.font !== 'mono' || next.look.font !== 'mono' || Math.abs(next.y - piece.y) > piece.size * 0.1) return;
    const gap = next.x - piece.x - piece.width;
    const count = Math.round(gap / each);
    const inside = listings.some(({ left, right, top, bottom }) => piece.x >= left - 2 && next.x <= right && piece.y >= top - 2 && piece.y <= bottom + 2);
    if (count < 1 || (count > 8 && !inside)) return;
    piece.text = piece.text.trimEnd() + '\u00a0'.repeat(count);
    piece.width += gap;
  });
  return pieces;
}

/** 讀一頁：表格與圖已經找好，剩下的字照閱讀順序排好。 */
function readSource({ content, size, links }: SourcePage, page: number, { tables: found, figures, panels }: PageParts, cover: Figure | null): ReadPage {
  // 程式碼與打字機的文件用等寬字，左右對齊的地方留在文字裡就會對齊。
  const isMono = (table: PdfTable) => table.spots.flat().every((spot) => !spot || fontKind(spot.first.look?.font ?? {}) === 'mono');
  const tables = found.filter((table) => table.ruled || !isMono(table));
  // 照片上面寫著字：照片放在文字後面。
  const [texts, margin] = [content.letters.filter(({ angle, text }) => directionOf(angle) === 0 && text.trim()), size.width * 0.15];
  // 紙邊的小標記也不和文字排在一起。
  const isAside = (figure: Figure) => texts.length > 20 && figure.right - figure.left < 100 && (figure.left > size.width - margin || figure.right < margin)
    && texts.every(({ x, width, y }) => x + width < figure.left || x > figure.right || y < figure.top || y > figure.bottom + 20) && !texts.some(({ x, width }) => (figure.right < margin ? x < figure.right : x + width > figure.left));
  const [behind, beside] = [figures.filter((figure) => !figure.labels || isAside(figure)), figures.filter((figure) => figure.labels && !isAside(figure))];
  const taken: Area[] = [...tables.map(tableArea), ...figures.filter(({ labels }) => labels)];
  // 跨好幾行的大括號是畫上去的，不是文字。
  const usualLetter = median(content.letters.map(({ size: each }) => each)) || 10;
  const left = content.letters.filter((letter) => {
    const [x, y] = middleOf(letter);
    return !(letter.size > usualLetter * 3 && /^[{}()[\]|⎧⎨⎩⎫⎬⎭]$/.test(letter.text)) && !taken.some((area) => x >= area.left && x <= area.right && y >= area.top && y <= area.bottom);
  });
  const fills = fillsOf(content);
  const pieces: HeldPiece[] = alignCode(toPieces({ across: content.across.filter(({ at, from, to }) => !taken.some((area) => at > area.top - 2 && at < area.bottom + 2 && from > area.left - 4 && to < area.right + 4)) }, links, left, fills, cover ? [cover] : figures.filter(({ labels }) => !labels)), found.filter((table) => !tables.includes(table)).map(tableArea));
  const usual = median(pieces.map((piece) => piece.size)) || 10;
  const turn = tables[0]?.turn ?? (most(content.letters, ({ angle }) => directionOf(angle) ?? 0) ?? 0);
  const dots = content.shapes.filter(isDot);
  const rules = turn === 0 ? content.shapes.filter((shape) => shape.kind === 'line' && shape.right - shape.left > 60 && shape.bottom - shape.top < 4 && !taken.some((area) => shape.top > area.top - 9 && shape.bottom < area.bottom + 9 && shape.right > area.left && shape.left < area.right)) : [];
  const written = pieces.length;

  const hold = (block: PdfTable | Figure, area: Area, own: Set<number>) => {
    // 標題旁邊的小圖和那一行文字排在一起。
    const beside = isTable(block) || turn !== 0 || area.bottom - area.top > 90 ? [] : pieces.filter((piece, index) => own.has(index) && !piece.block && piece.angle === 0 && piece.y - piece.size * 0.35 > area.top && piece.y - piece.size * 0.35 < area.bottom && (piece.x >= area.right - 1 || piece.x + piece.width <= area.left + 1));
    if (beside.length) {
      const middle = (area.top + area.bottom) / 2;
      const next = beside.reduce((best, piece) => (Math.abs(piece.y - piece.size * 0.35 - middle) < Math.abs(best.y - best.size * 0.35 - middle) ? piece : best));
      own.add(pieces.push({ text: HOLDER, x: area.left, y: next.y, width: area.right - area.left, size: next.size, angle: 0, block, look: { ...next.look, underline: false, strike: false, link: null } }) - 1);
      return;
    }
    const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    const lefts = [area.left * cos + area.top * sin, area.right * cos + area.bottom * sin];
    const tops = [area.top * cos - area.left * sin, area.bottom * cos - area.right * sin];
    const start = Math.min(...lefts);
    own.add(pieces.push({ text: HOLDER, ...toPage(start, Math.min(...tops) + usual * 0.88, turn), width: Math.max(...lefts) - start, size: usual, angle: turn, block, look: PLAIN }) - 1);
  };
  /** 一塊裡的字、表格與圖照順序排成一行一行。 */
  const read = (texts: Iterable<number>, blocks: ReadonlyArray<PdfTable | Figure>): StyledLine[] => {
    const own = new Set(texts);
    for (const block of blocks) hold(block, isTable(block) ? tableArea(block) : block, own);
    const order = [...own];
    const { lines } = readPage(order.map((at) => pieces[at]!), size);
    const found = lines.flatMap((plain): StyledLine[] => {
      const line = { ...plain, from: plain.from.map((at) => order[at]!) };
      const held = line.from.filter((at) => pieces[at]!.block);
      // 小圖旁邊的文字被分到別的欄時，小圖還是自己一行。
      const isInline = (at: number) => !isTable(pieces[at]!.block!) && held.length < line.from.length && pieces[at]!.look !== PLAIN;
      const alone = held.filter((at) => !isInline(at));
      const holders = alone.map((at): StyledLine => ({ line, runs: [], starts: [], block: pieces[at]!.block!, panel: null, rules: {}, inline: false, item: null }));
      const from = line.from.filter((at) => !alone.includes(at));
      if (!from.length) return holders;
      const text = alone.length ? { ...line, from, text: line.text.split('\t').filter((part) => !part.includes(HOLDER)).join('\t'), left: Math.min(...from.map((at) => pieces[at]!.x)) } : line;
      const first = from.map((at) => pieces[at]!).find((piece) => !piece.block)!;
      const panel = panelAt(fills, first.x + Math.min(first.width, first.size) / 2, first.y - first.size * 0.3);
      return [...holders, { line: text, ...styleLine(text, pieces, dots, page), block: null, panel, rules: {} }];
    });
    addRules(found);
    return found;
  };

  /** 分隔線算在上面那一行的下面；上面沒有字時，算在下面那一行的上面。 */
  const addRules = (lines: readonly StyledLine[]) => {
    for (const { left, right, top, bottom, color } of rules) {
      const reach = lines.filter(({ line, block }) => !block && line.left < right - 8 && line.right > left + 8 && line.left > left - 12);
      const near = (gap: number, { line }: StyledLine) => gap > -line.size * 0.15 && gap < line.size * 1.3;
      const above = reach.filter((each) => near(top - each.line.bottom, each)).sort((a, b) => b.line.bottom - a.line.bottom)[0];
      const below = above ? undefined : reach.filter((each) => near(each.line.top - bottom, each)).sort((a, b) => a.line.top - b.line.top)[0];
      const own = (above ?? below)?.line;
      // 和文字差不多長的是底線，已經算在文字裡。
      if (!own || right - left < Math.max(60, (own.right - own.left) * 0.98)) continue;
      const rule = { space: Math.max(0, above ? top - own.bottom : own.top - bottom), color: color ?? '#000000', width: Math.max(0.5, bottom - top) };
      if (above) above.rules = { ...above.rules, bottom: rule };
      else below!.rules = { ...below!.rules, top: rule };
    }
  };
  type Item = Box & { texts: number[]; block: PdfTable | Figure | null };
  const segments: Item[] = segmentsOf(pieces, 0).map(({ from, left, right, top, bottom, size: each }) => ({ left, right, top, bottom, size: each, text: true, texts: from, block: null }));
  const rows = new Map<number, Item[]>();
  for (const segment of segments) rows.set(Math.round(segment.bottom / 4), [...(rows.get(Math.round(segment.bottom / 4)) ?? []), segment]);
  // 報紙、論文那種分欄的文章一欄接一欄讀，不是並排。
  const flows = flowGutter([...rows.values()].map((words) => ({ words: words.sort((a, b) => a.left - b.left) }))) !== null || isColumned(segments);
  const held: Item[] = [...tables, ...beside].map((block) => ({ ...(isTable(block) ? tableArea(block) : block), size: usual, text: false, texts: [], block }));
  const parts: Array<LayoutPart<Item>> = turn === 0 && (!flows || panels.length > 0) ? arrange([...segments, ...held], panels) : [{ items: [...segments, ...held] }];
  // 直的、斜的字，以及畫了兩次的字不在裡面，放在最後一塊。
  const used = new Set(segments.flatMap(({ texts }) => texts));
  const others = Array.from({ length: written }, (_, index) => index).filter((index) => !used.has(index));
  const toRegions = (list: ReadonlyArray<LayoutPart<Item>>, more: readonly number[]): PageRegion[] => list.map((part, index) => ('items' in part
    ? { lines: read([...part.items.flatMap(({ texts }) => texts), ...(index === list.length - 1 ? more : [])].sort((a, b) => a - b), part.items.flatMap(({ block }) => block ?? [])) }
    : { cells: part.cells.map((cell) => ({ regions: toRegions(cell.parts, []), bounds: cell.bounds, panel: cell.panel })) }));
  const last = parts.at(-1);
  const regions = toRegions(others.length && (!last || 'cells' in last) ? [...parts, { items: [] }] : parts, others);
  const every = linesOf(regions);
  for (const figure of behind) {
    const middle = (figure.top + figure.bottom) / 2;
    const over = every.find(({ line, block }) => !block && line.left < figure.right && line.right > figure.left && line.top < figure.bottom && line.bottom > figure.top)
      ?? every.filter(({ block }) => !block).sort((a, b) => Math.abs(a.line.top - middle) - Math.abs(b.line.top - middle))[0];
    if (over) over.behind = [...over.behind ?? [], figure];
  }
  return { regions, height: turn % 180 ? size.width : size.height, size, turn, cover, panels };
}

/** 字型沒有文字對照表的頁面，讀出來都是符號，不如放整頁的圖。同一個字型只有幾頁看得出來，其他頁也一樣讀不懂。 */
export function garbledPages(sources: readonly SourcePage[]): number[] {
  const fonts = sources.map(({ content }) => {
    const counts = new Map<string, string>();
    for (const { text, look } of content.letters) if (text.trim()) counts.set(look?.font.name ?? '', (counts.get(look?.font.name ?? '') ?? '') + text);
    return counts;
  });
  const lost = new Set(fonts.flatMap((counts) => [...counts].flatMap(([name, text]) => (looksGarbled({ lines: [{ text }] }) ? [name] : []))));
  return fonts.flatMap((counts, page) => {
    const sum = (list: Iterable<string>) => [...list].reduce((total, { length }) => total + length, 0);
    const bad = sum([...counts].flatMap(([name, text]) => (lost.has(name) ? [text] : [])));
    return bad >= 20 && bad > sum(counts.values()) * 0.3 ? [page] : [];
  });
}

/** 每頁都在同樣的位置出現、只有頁碼不同的行。 */
function repeatedKeys(pages: readonly ReadPage[]): Set<string> {
  const seen = new Map<string, number>();
  for (const { regions, height } of pages) for (const key of new Set(linesOf(regions).flatMap((styled) => keyOf(styled, height) ?? []))) seen.set(key, (seen.get(key) ?? 0) + 1);
  const enough = enoughOf(pages.length);
  return new Set([...seen].flatMap(([key, count]) => (count >= enough && (pages.length > 2 || key.includes('#')) ? [key] : [])));
}
const keyOf = ({ line, block }: StyledLine, height: number) => (block ? null : marginKey(line, height));
/** 出現在幾頁才算每頁都有；封面與章節的第一頁常常沒有。 */
const enoughOf = (count: number) => (count < 2 ? Infinity : count === 2 ? 2 : Math.max(3, count * 0.4));

/** 每頁都在同樣位置的圖：信紙的商標、旁邊的標記。 */
const placeOf = ({ left, top, right, bottom }: Area) => [left, top, right, bottom].map((value) => Math.round(value / 3)).join();
function repeatedFigures(sources: readonly SourcePage[]): Map<string, Picture> {
  const seen = new Map<string, { count: number; picture: Picture }>();
  sources.forEach(({ parts: { figures }, size: { width, height } }, page) => {
    for (const figure of figures) {
      if ((figure.right - figure.left) * (figure.bottom - figure.top) > width * height * 0.25) continue;
      const known = seen.get(placeOf(figure));
      if (known) known.count++;
      else seen.set(placeOf(figure), { count: 1, picture: { page, figure } });
    }
  });
  return new Map([...seen].flatMap(([key, { count, picture }]) => (count >= enoughOf(sources.length) ? [[key, picture] as const] : [])));
}

/** 頁首頁尾裡跟著頁次變的數字換成頁碼；`examples` 是同一行在不同頁的樣子。 */
function numberFields(runs: readonly TextRun[], examples: ReadonlyArray<{ page: number; text: string }>, pageCount: number): { runs: TextRun[]; first: number | null } {
  const numbers = examples.map(({ page, text }) => ({ page, found: [...text.matchAll(/\d+/g)].map(([value]) => Number(value)) }));
  let index = 0;
  let first: number | null = null;
  const fieldOf = (at: number): TextRun['field'] | null => {
    const start = numbers[0]!.found[at]! - numbers[0]!.page;
    if (numbers.length > 1 && numbers.every(({ page, found }) => found[at]! - page === start)) {
      first = start;
      return 'page';
    }
    return numbers.length > 1 && numbers.every(({ found }) => found[at] === pageCount) ? 'pages' : null;
  };
  const result = runs.flatMap((run): TextRun[] => (run.picture ? [run] : run.text.split(/(\d+)/).filter(Boolean).map((text) => {
    const field = /^\d+$/.test(text) ? fieldOf(index++) : null;
    return field ? { text, look: run.look, field } : { text, look: run.look };
  })));
  return { runs: result, first };
}

/** 用得最多的樣子，當作文件的預設。 */
function bodyLook(lines: readonly StyledLine[]): TextLook {
  const runs = lines.flatMap(({ runs }) => runs).filter(({ text }) => text.trim());
  const count = ({ text }: TextRun) => text.length;
  return { ...PLAIN, size: most(runs, ({ look }) => look.size, count) ?? PLAIN.size, font: most(runs, ({ look }) => look.font, count) ?? PLAIN.font, color: most(runs, ({ look }) => look.color, count) ?? PLAIN.color };
}

/** 比內文大的字是標題；大小由大到小給 1、2、3 層。 */
function headingLevels(lines: readonly StyledLine[], body: number): Map<number, 1 | 2 | 3> {
  const sizes = lines.flatMap(({ line, runs, block, inline }) => (!block && (!line.alone || inline) && textOf(runs).length <= 60 && line.size > body * 1.12 ? [runs[0]!.look.size] : []));
  const kinds = [...new Set(sizes)].sort((a, b) => b - a);
  const levels = new Map<number, 1 | 2 | 3>();
  let level = 0;
  // 差不到一點的當作同一層。
  kinds.forEach((size, index) => {
    if (index === 0 || kinds[index - 1]! - size > Math.max(0.9, size * 0.06)) level++;
    levels.set(size, Math.min(3, level) as 1 | 2 | 3);
  });
  return levels;
}

export interface DocumentOptions { /** 保留照片與圖表。 */ pictures: boolean; /** 每一頁都從新的一頁開始。 */ breaks: boolean; /** 紙張比 Word 的上限大也照樣讀文字。 */ anySize?: boolean }

/** 把 PDF 的每一頁變成段落、表格與圖片。頁數多時每隔一下讓畫面更新。 */
export async function readDocument(sources: readonly SourcePage[], { pictures, breaks, anySize = false }: DocumentOptions, signal?: AbortSignal): Promise<PdfDocument> {
  let started = performance.now();
  const rest = async () => {
    signal?.throwIfAborted();
    if (performance.now() - started < 40) return;
    await new Promise((resolve) => { setTimeout(resolve); });
    started = performance.now();
  };
  const asPicture = garbledPages(sources);
  // 海報、工程圖這種大張的，縮小之後整頁放圖片。
  const oversized = sources.flatMap(({ size }, page) => (!anySize && Math.max(size.width, size.height) > PAPER_MAX ? [page] : []));
  const covers = sources.map(({ content, size }, page) => (asPicture.includes(page) || oversized.includes(page) ? { left: 0, top: 0, right: size.width, bottom: size.height, labels: true, density: 2.5 } : pictures ? coverOf(content, size) : null));
  // 整頁是圖的頁面本來就畫著頁首，不能再放一份。
  const whole = covers.some((cover) => cover?.labels);
  const repeated = pictures && !whole ? repeatedFigures(sources) : new Map<string, Picture>();
  const pages: ReadPage[] = [];
  for (const [page, source] of sources.entries()) {
    const { size, parts } = source;
    const cover = covers[page]!;
    pages.push(cover?.labels ? { regions: [], height: size.height, size, turn: 0, cover, panels: [] }
      : readSource(source, page, { ...parts, figures: pictures ? parts.figures.filter((figure) => !repeated.has(placeOf(figure))) : [] }, cover));
    await rest();
  }

  const keys = whole ? new Set<string>() : repeatedKeys(pages);
  const drop = (regions: readonly PageRegion[], height: number): PageRegion[] => regions.map((region) => ('lines' in region
    ? { lines: region.lines.filter((styled) => !keys.has(keyOf(styled, height) ?? '')) }
    : { cells: region.cells.map((cell) => ({ ...cell, regions: drop(cell.regions, height) })) }));
  const kept = pages.map(({ regions, height }) => drop(regions, height));
  const lines = kept.map(linesOf);
  const flat = lines.flat();
  const body = bodyLook(flat.some(({ runs }) => runs.length) ? flat : pages.flatMap(({ regions }) => linesOf(regions)));
  const pitches = flat.flatMap(({ line, block }, index) => {
    const next = flat[index + 1];
    const step = next && !block && !next.block ? next.line.top - line.top : 0;
    return step > line.size && step < line.size * 2.4 && Math.abs(next!.line.size - line.size) < 0.5 ? [step / line.size] : [];
  });
  const context: FlowContext = { sources, body, levels: headingLevels(flat, body.size), usualPitch: median(pitches) || 1.4, tables: wholeTables(lines) };

  const areaFor = areaFinder(pages, lines, sources);
  const sections: Section[] = [];
  let flow: Flow | null = null;
  for (const [page, regions] of kept.entries()) {
    await rest();
    const { size, turn } = pages[page]!;
    const area = areaFor(page);
    const shown = turn % 180 ? { width: size.height, height: size.width } : size;
    if (!flow || !sameSize(sections.at(-1)!.size, shown)) {
      flow?.close();
      const origin = { x: turn === 180 || turn === 270 ? -shown.width : 0, y: turn === 90 || turn === 180 ? -shown.height : 0 };
      const section: Section = { size: shown, margin: { left: area.left - origin.x, right: shown.width - (area.right - origin.x), top: area.top - origin.y, bottom: shown.height - (area.bottom - origin.y) }, blocks: [] };
      sections.push(section);
      flow = new Flow(context, section.blocks);
    }
    flow.startPage(page, area, breaks, pages[page]!.cover);
    flow.addRegions(regions);
  }
  flow?.close();

  return { sections, ...marginParagraphs(pages, keys, areaFor, [...repeated.values()]), floats: [...repeated.values()], body, asPicture: asPicture.filter((page) => !oversized.includes(page)), oversized };
}

const sameSize = (a: Size, b: Size) => Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2;

/** 同樣大小的頁面用同樣的邊界。 */
function areaFinder(pages: readonly ReadPage[], lines: ReadonlyArray<readonly StyledLine[]>, sources: readonly SourcePage[]): (page: number) => Area {
  const extents = pages.map(({ turn, size, panels }, page) => {
    const areas = lines[page]!.flatMap(({ line, block, panel, behind = [] }): Area[] => {
      const own = isTable(block) ? outerOf(block, sources[page]!.content) : block && turn === 0 ? block : line;
      // 整頁的圖與放在紙邊的小標記不能決定邊界；橫幅的色塊比文字寬，邊界照色塊。
      if (block && !isTable(block) && (own.right - own.left) * (own.bottom - own.top) > size.width * size.height * 0.6) return [];
      if (block && !isTable(block) && own.right - own.left < 100 && lines[page]!.length > 1) return [];
      return panel && panel.right - panel.left > 200 && panel.bottom - panel.top < size.height * 0.4 ? [own, { ...own, left: panel.left, right: panel.right }] : [own, ...behind.filter((figure) => !figure.labels)];
    });
    const right = Math.max(...areas.map((each) => each.right));
    // 側欄貼著紙邊。
    if (areas.length) areas.push(...panels.map(({ top, bottom }) => ({ left: right, right: right - 9, top, bottom })));
    return {
      left: Math.min(...areas.map((each) => each.left)), right, top: Math.min(...areas.map(({ top }) => top)), bottom: Math.max(...areas.map(({ bottom }) => bottom)), any: areas.length > 0,
      // 有好幾行寫到同樣的地方才換行，那裡才是真的右邊界。
      full: areas.filter((each) => right - each.right < 3 && each.right - each.left > (turn % 180 ? size.height : size.width) * 0.4).length,
    };
  });
  return (page) => {
    const { size, turn } = pages[page]!;
    const [width, height] = turn % 180 ? [size.height, size.width] : [size.width, size.height];
    const alike = extents.filter((each, index) => each.any && sameSize(pages[index]!.size, size) && pages[index]!.turn === turn);
    const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, Number.isFinite(value) ? value : 72));
    const shift = { x: turn === 180 || turn === 270 ? -width : 0, y: turn === 90 || turn === 180 ? -height : 0 };
    const left = between(Math.min(...alike.map((each) => each.left)) - shift.x, 18, width * 0.35);
    const reach = Math.max(...alike.map((each) => each.right));
    const isEdge = alike.filter((each) => reach - each.right < 3).reduce((sum, { full }) => sum + full, 0) >= 3;
    const right = between(isEdge ? reach - shift.x : Math.max(reach - shift.x, width - Math.max(left, 36)), width * 0.65, width - 18);
    const least = alike.length && pages.some((each) => each.panels.length) ? 0 : 18;
    const top = between(Math.min(...alike.map((each) => each.top)) - shift.y, least, height * 0.25);
    const bottom = between(Math.max(...alike.map((each) => each.bottom)) - shift.y, height - Math.max(top, 56), height - least);
    return { left: left + shift.x, right: right + shift.x, top: top + shift.y, bottom: bottom + shift.y };
  };
}

/** 跨頁的表格接起來；中間隔著文字的兩個表格，欄位一樣也不是同一個。後面幾頁的那一段是 null。 */
function wholeTables(pages: ReadonlyArray<readonly StyledLine[]>): Map<PdfTable, PdfTable | null> {
  const groups: PdfTable[][] = [];
  let touching = false;
  for (const lines of pages) {
    lines.forEach(({ block }, index) => {
      if (isTable(block)) {
        if (touching && index === 0) groups.at(-1)!.push(block);
        else groups.push([block]);
      }
      touching = isTable(block) && index === lines.length - 1;
    });
  }
  return new Map(groups.flatMap((group) => {
    const joined = joinTables(group);
    return group.map((table) => [table, joined.find((each) => each.page === table.page && each.top === table.top) ?? null] as const);
  }));
}

/** 頁首與頁尾：每頁重複的那幾行，留一份放進 Word 的頁首頁尾。 */
function marginParagraphs(pages: readonly ReadPage[], keys: ReadonlySet<string>, areaFor: (page: number) => Area, floats: readonly Picture[]): Pick<PdfDocument, 'header' | 'footer' | 'firstNumber' | 'bareFirst'> {
  const found = new Map<string, Array<{ page: number; styled: StyledLine }>>();
  pages.forEach(({ regions, height }, page) => {
    for (const styled of linesOf(regions)) {
      const key = keyOf(styled, height);
      if (key !== null && keys.has(key)) found.set(key, [...(found.get(key) ?? []), { page, styled }]);
    }
  });
  const result = { header: [] as Paragraph[], footer: [] as Paragraph[], firstNumber: 1, bareFirst: pages.length > 2 && (found.size > 0 || floats.length > 0) && ![...found.values()].some((each) => each[0]!.page === 0) && !floats.some(({ page }) => page === 0) };
  for (const [key, each] of [...found].sort((a, b) => a[1][0]!.styled.line.top - b[1][0]!.styled.line.top)) {
    const [{ page, styled }] = each as [{ page: number; styled: StyledLine }];
    const { line } = styled;
    const { left, right } = areaFor(page);
    const { runs, first } = numberFields(styled.runs, each.map((one) => ({ page: one.page, text: textOf(one.styled.runs) })), pages.length);
    if (first !== null) result.firstNumber = first;
    (key.startsWith('上') ? result.header : result.footer).push({
      kind: 'text', runs, level: 0, bullet: null, before: 0, newPage: false, indent: 0, first: 0, pitch: line.size * 1.3, shade: null, behind: [], rules: styled.rules,
      align: line.alone ? 'left' : alignOf([line], [left, Math.max(right, line.right)]),
      stops: styled.starts.map((at, index) => (index === styled.starts.length - 1 ? { at: Math.max(right, line.right) - left, right: true } : { at: at - left, right: false })),
    });
  }
  return result;
}
