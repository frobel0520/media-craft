import type { Area, Shape } from './page-marks';
import { middleOf, type Figure } from './pdf-figures';
import { addRun, alignOf, BULLET, isTable, most, outerOf, rulesOf, textOf, type Align, type Block, type Cell, type ColumnsBlock, type PageRegion, type Paragraph, type Placed, type SourcePage, type StyledLine, type TableBlock, type TextRun } from './pdf-blocks';
import { fillsOf, panelAt, toPieces, type TextLook } from './pdf-looks';
import { isNumber, type PdfTable, type Spot } from './pdf-table';
import { continues, joinLines } from './pdf-text';

/** 整份文件共用的資訊。 */
export interface FlowContext {
  sources: readonly SourcePage[];
  body: TextLook;
  levels: ReadonlyMap<number, 1 | 2 | 3>;
  /** 行距通常是字的幾倍。 */
  usualPitch: number;
  /** 跨頁的表格接好之後的樣子；接在前一頁後面的那一段是 null。 */
  tables: ReadonlyMap<PdfTable, PdfTable | null>;
}

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[(values.length - 1) >> 1] ?? 0;
const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** 框線和文字之間最多能空幾點，是 Word 的上限。 */
const MOST_PAD = 31;
/** 程式碼一行就是一行，不接成段落。 */
const isCode = ({ runs }: StyledLine) => runs.every(({ look, text }) => look.font === 'mono' || !text.trim());
/** 目錄：標題、點點點、頁碼。 */
const LEADER = /(?:[.·…‧﹒]\s?){5,}/;

const sameArea = (one: Area | null | undefined, other: Area | null) => Boolean(one && other && one.left === other.left && one.top === other.top && one.right === other.right && one.bottom === other.bottom);

/** 把一行一行接成段落，和表格、圖片一起由上往下放。 */
export class Flow {
  private open: {
    block: Paragraph;
    lines: StyledLine[];
    page: number;
    frame: readonly [number, number];
    /** 離上一行或下一行多遠，只有一行的段落用來當行距。 */
    near: number;
    /** 底色比第一行高多少。 */
    pad: number;
    /** 和上一段在同一個色塊裡。 */
    continued: boolean;
  } | null = null;
  private last: { styled: StyledLine; page: number } | null = null;
  /** 上一個內容結束在哪裡。 */
  private ended: { page: number; bottom: number } | null = null;
  /** 上一段後面的色塊。 */
  private behind: { panel: Area; pad: number } | null = null;
  /** 哪幾段在哪個色塊裡。 */
  private readonly panels = new Map<Block, Area>();
  private newPage = false;
  /** 這一頁有整頁的背景，下一頁一定要換頁。 */
  private covered = false;
  private page = 0;
  private area: Area = { left: 0, right: 0, top: 0, bottom: 0 };

  constructor(private readonly context: FlowContext, readonly blocks: Block[], /** 整塊的底色，裡面的文字不用再加一次。 */ private readonly ground: Area | null = null) {}

  startPage(page: number, area: Area, breaks: boolean, cover: Figure | null = null) {
    // 前一頁還空著很多就換頁，是作者自己分的頁。
    this.newPage = this.blocks.length > 0 && (breaks || cover !== null || this.covered || (this.ended !== null && this.ended.bottom < area.bottom - (area.bottom - area.top) * 0.15));
    this.page = page;
    this.area = area;
    this.covered = cover !== null;
    if (!cover) return;
    this.finish();
    this.last = this.behind = null;
    this.put({ kind: 'cover', page, figure: cover, before: 0, newPage: this.newPage, indent: 0 }, area.top);
  }

  addRegions(regions: readonly PageRegion[]) {
    for (const region of regions) {
      if ('lines' in region) for (const line of region.lines) this.add(line);
      else this.addColumns(region.cells);
    }
  }

  /** 這一塊的位置：離上面多遠，要不要換頁。 */
  private place(top: number, panel: Area | null = null): Placed {
    const { ended, page, area, behind, newPage } = this;
    const above = ended?.page === page ? Math.max(ended.bottom, behind && !sameArea(behind.panel, panel) && behind.panel.bottom < top ? behind.panel.bottom : 0) : null;
    const gap = above === null ? (this.blocks.length === 0 || newPage ? top - area.top : 0) : top - above;
    return { before: between(gap, 0, 240), newPage, indent: 0 };
  }

  private put(block: Block, bottom: number) {
    this.blocks.push(block);
    this.newPage = false;
    this.ended = { page: this.page, bottom };
  }

  private addColumns(cells: ReadonlyArray<{ regions: PageRegion[]; bounds: Area; panel: Area | null }>) {
    this.finish();
    this.last = null;
    const { area, page, context } = this;
    const [top, bottom] = [Math.min(...cells.map(({ bounds }) => bounds.top)), Math.max(...cells.map(({ bounds }) => bounds.bottom))];
    // 靠右的那一塊從中間開始算，字型寬一點也放得下；其他的從自己的左邊開始。
    const starts = cells.map(({ bounds, panel }, index) => {
      const before = cells[index - 1];
      if (panel) return panel.left;
      if (!before) return Math.min(...contentLefts(cells[index]!.regions), area.left);
      if (before.panel) return before.panel.right;
      const lefts = contentLefts(cells[index]!.regions);
      return area.right - bounds.right < 12 && lefts.some((left) => left - bounds.left > 12) ? (before.bounds.right + bounds.left) / 2 : Math.min(bounds.left, ...lefts);
    });
    const end = Math.max(area.right, cells.at(-1)!.panel?.right ?? cells.at(-1)!.bounds.right);
    const block: ColumnsBlock = {
      ...this.place(top), kind: 'columns', indent: starts[0]! - area.left, height: cells.some(({ panel }) => panel) ? Math.min(bottom - top, area.bottom - area.top - 4) : 0,
      cells: cells.map(({ regions, bounds, panel }, index) => {
        const [left, right] = [starts[index]!, starts[index + 1] ?? end];
        const pad = panel ? between(Math.min(...contentLefts(regions)) - panel.left, 0, (right - left) * 0.3) : 0;
        const inner = new Flow(context, [], panel);
        inner.startPage(page, { left: left + pad, right: panel ? right - pad : index === cells.length - 1 ? end : Math.max(bounds.right, left + 1), top, bottom }, false);
        inner.addRegions(regions);
        inner.close();
        const middle = panel && { x: panel.left + 1, y: (panel.top + panel.bottom) / 2 };
        return { width: right - left, blocks: inner.blocks, shade: middle && (panelAt(fillsOf(context.sources[page]!.content), middle.x, middle.y)?.color ?? null), pad, below: 0 };
      }),
    };
    this.behind = null;
    this.put(block, bottom);
  }

  private add(styled: StyledLine) {
    const { line, block, runs } = styled;
    const { page, area, context } = this;
    const source = context.sources[page]!;
    const frame = line.column ?? [area.left, area.right] as const;
    if (block) {
      this.finish();
      this.last = null;
      const own = isTable(block) ? outerOf(block, source.content) : block;
      const placed = this.place(own.top);
      this.behind = null;
      if (!isTable(block)) this.put({ ...placed, before: placed.newPage || !this.blocks.length ? placed.before : Math.max(6, placed.before), kind: 'picture', page, figure: block, align: alignOf([{ left: own.left, right: own.right, size: 10 }], frame) }, own.bottom);
      else {
        const whole = context.tables.get(block);
        if (whole) this.put({ ...placed, ...tableBlock(whole, source, context.body), indent: own.left - frame[0] - (block.ruled || own.left < block.columns[0]![0] ? 0 : CELL_PAD) }, own.bottom);
        else this.ended = { page, bottom: own.bottom };
      }
      return;
    }
    if (!runs.length) return;
    const panel = sameArea(styled.panel, this.ground) ? null : styled.panel;
    const { open, last, behind } = this;
    const samePage = last?.page === page && line.top > last.styled.line.top;
    if (open && last && !this.newPage && !styled.item?.drawn && !last.styled.rules.bottom && !styled.rules.top && last.styled.panel?.color === styled.panel?.color && !LEADER.test(last.styled.line.text) && !(isCode(last.styled) && isCode(styled) && context.body.font !== 'mono') && continues(last.styled.line, line, last.page !== page) && Math.abs(last.styled.runs[0]!.look.size - runs[0]!.look.size) < 1.5) {
      appendLine(open.block.runs, runs);
      if (styled.rules.bottom) open.block.rules = { ...open.block.rules, bottom: styled.rules.bottom };
      // 跨頁或跨欄之後位置換成和第一行同一欄，才能比較對齊。
      open.lines.push({ ...styled, line: { ...line, left: line.left - frame[0] + open.frame[0], right: line.right - frame[1] + open.frame[1] } });
      open.page = page;
    } else {
      const continued = sameArea(behind?.panel, panel);
      const placed = this.place(line.top, panel);
      const step = last && samePage && Math.abs(last.styled.line.size - line.size) < 0.5 ? line.top - last.styled.line.top : Infinity;
      if (open) open.near = Math.min(open.near, step);
      this.finish();
      const pad = continued ? behind!.pad : panel ? between(Math.min(line.top, ...runs.flatMap(({ picture }) => picture?.figure.top ?? [])) - panel.top, 0, MOST_PAD) : 0;
      this.behind = panel && { panel, pad };
      const isShort = (!line.alone || styled.inline) && textOf(runs).length <= 60 && !LEADER.test(line.text);
      const paragraph: Paragraph = {
        ...placed, kind: 'text', at: { page, top: line.top }, runs: runs.map((run) => ({ ...run })), level: isShort ? context.levels.get(runs[0]!.look.size) ?? 0 : 0, bullet: null, align: 'left', first: 0, pitch: 0, shade: null, behind: [], rules: { ...styled.rules },
        stops: styled.starts.map((at, index) => (index === styled.starts.length - 1 && frame[1] - line.right < line.size * 0.6 ? { at: frame[1] - frame[0], right: true } : { at: at - frame[0], right: false })),
      };
      this.put(paragraph, line.bottom);
      this.open = { block: paragraph, lines: [styled], page, frame, near: step, pad, continued };
    }
    const { block: paragraph, lines: [start] } = this.open!;
    for (const figure of styled.behind ?? []) paragraph.behind.push({ page, figure, x: figure.left - area.left, y: figure.top - (samePage ? start!.line.top : line.top) });
    this.last = { styled, page };
    this.ended = { page, bottom: Math.max(line.bottom, ...runs.flatMap(({ picture }) => picture?.figure.bottom ?? [])) };
  }

  /** 色塊左邊那一條不同顏色的粗線。 */
  private accentOf(panel: Area) {
    const bar = this.context.sources[this.page]!.content.shapes.find(({ kind, color, left, right, top, bottom }) => kind !== 'image' && color && right - left > 0.8 && right - left <= 8 && Math.abs(left - panel.left) < 4 && bottom - top > (panel.bottom - panel.top) * 0.9 && bottom - top < (panel.bottom - panel.top) * 1.1);
    return bar?.color ? { accent: { space: 0, color: bar.color, width: bar.right - bar.left } } : {};
  }

  /** 內容都放完了。同一個色塊裡的段落縮排不一樣時，底色會斷開，改放進一格的表格裡。 */
  close(): Block[] {
    this.finish();
    const result: Block[] = [];
    for (let from = 0; from < this.blocks.length;) {
      const panel = this.panels.get(this.blocks[from]!);
      let to = from + 1;
      while (panel && to < this.blocks.length && sameArea(panel, this.panels.get(this.blocks[to]!) ?? null)) to++;
      const group = this.blocks.slice(from, to);
      const paragraphs = group.filter((block) => block.kind === 'text');
      if (panel && new Set(paragraphs.map(({ indent, first }) => `${Math.round(indent)}/${Math.round(first)}`)).size > 1) result.push(boxed(paragraphs, panel, this.area.left));
      else result.push(...group);
      from = to;
    }
    this.blocks.splice(0, this.blocks.length, ...result);
    return this.blocks;
  }

  /** 段落的行都到齊了，決定對齊、縮排與行距。 */
  finish() {
    if (!this.open) return;
    const { block, lines, frame, near, pad, continued } = this.open;
    this.open = null;
    const [first] = lines as [StyledLine, ...StyledLine[]];
    const own = lines.map(({ line }) => line);
    const { size } = first.line;
    const steps = own.slice(1).map((line, index) => line.top - own[index]!.top).filter((step) => step > 0);
    const { usualPitch } = this.context;
    block.pitch = steps.length ? median(steps) : Math.min(size * (block.level ? Math.min(usualPitch, 1.35) : usualPitch), ...(near > size ? [near] : []));
    block.align = first.line.alone ? 'left' : alignOf(own, frame);
    // 清單每一項的長短剛好對稱時，不是置中。
    if (first.item && block.align !== 'both') block.align = 'left';
    if (block.align === 'left' || block.align === 'both') {
      const { item } = first;
      // 標題的編號和文字放在一起，不用定位點。
      const mark = item && !block.level && (BULLET.test(item.mark) || item.text - first.line.left > size) ? item : null;
      const start = (mark?.left ?? first.line.left) - frame[0];
      block.indent = own.length > 1 ? Math.min(...own.slice(1).map(({ left }) => left)) - frame[0] : mark ? mark.text - frame[0] : start;
      block.first = start - block.indent;
      if (Math.abs(block.first) < size * 0.3) block.first = 0;
      block.indent = Math.max(0, block.indent);
      if (mark && block.first < 0) {
        hang(block, mark);
        block.stops = block.stops.filter(({ at }) => at > block.indent + 1);
      }
    }
    leaders(block, frame[1] - frame[0]);
    const panel = sameArea(first.panel, this.ground) ? null : first.panel;
    if (panel) {
      this.panels.set(block, panel);
      const space = (value: number) => between(value, 0, MOST_PAD);
      block.shade = { color: panel.color, left: space(frame[0] + block.indent + Math.min(0, block.first) - panel.left), right: space(panel.right - frame[1]), top: pad, inset: Math.max(0, frame[1] - panel.right), ...this.accentOf(panel) };
      if (!continued) block.before = Math.max(0, block.before - pad);
    }
    // 量到的距離包含行距多出來的部分，扣掉之後才是段落前面的空白。
    const extra = (each: Block | undefined) => (each?.kind === 'text' ? Math.max(0, each.pitch - (each.runs[0]?.look.size ?? 10) * 1.08) / 2 : 0);
    const at = this.blocks.indexOf(block);
    const space = block.before - extra(block) - (at > 0 && !block.newPage ? extra(this.blocks[at - 1]) : 0);
    block.before = space < 1.5 ? 0 : Math.round(space * 2) / 2;
  }
}

/** 幾段文字放進一格有底色的表格。 */
function boxed(paragraphs: readonly Paragraph[], panel: Area, start: number): ColumnsBlock {
  const [{ before, newPage, shade }] = paragraphs as [Paragraph, ...Paragraph[]];
  const { color, top, accent } = shade!;
  const pad = between(start + Math.min(...paragraphs.map(({ indent, first }) => indent + Math.min(0, first))) - panel.left, 0, MOST_PAD);
  const shift = panel.left + pad - start;
  return {
    kind: 'columns', before, newPage, indent: panel.left - start, height: 0,
    cells: [{
      width: panel.right - panel.left, shade: color, pad, below: top, ...(accent && { accent }),
      blocks: paragraphs.map((block, index) => ({ ...block, shade: null, newPage: false, before: index ? block.before : top, indent: Math.max(0, block.indent - shift), stops: block.stops.map((stop) => ({ ...stop, at: stop.at - shift })) })),
    }],
  };
}

/** 一塊裡每一行從哪裡開始。 */
const contentLefts = (regions: readonly PageRegion[]): number[] => regions.flatMap((region) => ('lines' in region ? region.lines.map(({ line, block, item }) => (block && !isTable(block) ? block.left : item?.drawn ? item.left : line.left)) : region.cells.map(({ bounds }) => bounds.left)));

/** 項目符號與編號後面改用定位點，換行的文字才會對齊。 */
function hang(block: Paragraph, { mark, drawn }: NonNullable<StyledLine['item']>) {
  if (drawn) {
    block.bullet = mark;
    return;
  }
  const [first] = block.runs as [TextRun, ...TextRun[]];
  let drop = mark.length;
  const runs = block.runs.map((run) => {
    const cut = Math.min(drop, run.text.length);
    drop -= cut;
    return { ...run, text: run.text.slice(cut) };
  });
  const from = runs.findIndex(({ text }) => text.trim());
  if (from < 0) return;
  runs[from] = { ...runs[from]!, text: runs[from]!.text.trimStart() };
  if (BULLET.test(mark)) {
    block.bullet = mark;
    block.runs = runs.slice(from);
  } else block.runs = [{ text: `${mark}\t`, look: { ...first.look, underline: false } }, ...runs.slice(from)];
}

/** 目錄的點點點換成靠右的定位點，換了字型頁碼還是對齊。 */
function leaders(block: Paragraph, width: number) {
  const text = textOf(block.runs);
  if (!LEADER.test(text) || !/[\divxlc]\s*$/i.test(text)) return;
  const at = block.runs.findIndex((run) => LEADER.test(run.text));
  if (at < 0) return;
  const run = block.runs[at]!;
  block.runs[at] = { ...run, text: run.text.replace(new RegExp(`\\s*${LEADER.source}\\s*`), '\t') };
  Object.assign(block, { align: 'left', stops: [...block.stops.filter((stop) => !stop.right), { at: width, right: true, dots: true }] });
}

/** 後面這一行接到段落裡：中文直接接，英文補空白，斷字的連字號拿掉。 */
function appendLine(runs: TextRun[], more: readonly TextRun[]) {
  const [before, after] = [textOf(runs), textOf(more)];
  const whole = joinLines(before, after);
  const last = runs.at(-1)!;
  if (whole.length === before.length + after.length - 1) last.text = last.text.slice(0, -1);
  else if (whole.length > before.length + after.length) last.text += ' ';
  for (const { text, look, picture } of more) {
    if (picture) runs.push({ text, look, picture });
    else addRun(runs, text, look);
  }
}

/** 沒有框線的表格，文字和儲存格的邊隔這麼多。 */
export const CELL_PAD = 4;

/** 沒有橫線時，用最矮的一列當作每一列的高度；換頁的地方不算。 */
function rowHeight(spots: PdfTable['spots']): number {
  const tops = spots.flatMap((row) => {
    const found = row.flatMap((spot) => spot ?? []);
    return found.length ? [{ top: Math.min(...found.map(({ top }) => top)), size: found[0]!.first.size }] : [];
  });
  const steps = tops.slice(1).flatMap(({ top, size }, index) => (top - tops[index]!.top > size ? [top - tops[index]!.top] : []));
  return steps.length ? Math.min(60, ...steps) : 0;
}

/** 一格的字離左右兩邊多遠，看得出對齊哪裡；剛好寫滿時看不出來。 */
function alignIn(spot: { left: number; right: number }, left: number, right: number, size: number): Align | null {
  const [before, after] = [spot.left - left, right - spot.right];
  if (before + after < size * 0.5) return null;
  if (Math.abs(before - after) < size * 0.3) return before > size * 0.8 ? 'center' : null;
  return after < before ? 'right' : 'left';
}

/** 一格的字：粗體、顏色與連結照原本的，中間隔開的地方照原本的寬度，填寫的「年 月 日」才有位置。 */
function cellRuns(text: string, { letters, left }: Spot, edge: number | null, links: SourcePage['links'], fills: readonly Shape[], body: TextLook): TextRun[] {
  if (!text) return [];
  const pieces = toPieces({ across: [] }, links, letters, fills);
  const parts = pieces.flatMap((piece) => Array.from(piece.text.replace(/\s/g, ''), () => piece));
  const places = letters.flatMap((letter) => Array.from(letter.text.normalize('NFKC').replace(/\s/g, ''), () => letter));
  const count = Array.from(text.replace(/\s/g, '')).length;
  const plain = (look: TextLook) => ({ ...look, underline: false });
  if (parts.length !== count) return [{ text, look: plain(pieces[0]?.look ?? body) }];
  const runs: TextRun[] = [];
  let at = 0;
  let wide = false;
  for (const letter of Array.from(text)) {
    const look = plain(parts[Math.min(at, count - 1)]!.look);
    const [before, after] = [places[at - 1], places[at]];
    const gap = letter === ' ' && before && after && places.length === count && before.angle === 0 && Math.abs(before.y - after.y) < after.size * 0.3 ? Math.floor((after.x - before.x - before.width) / after.size + 0.3) : 0;
    if (gap > 1) wide = true;
    addRun(runs, gap > 0 ? '\u3000'.repeat(gap) : letter, look);
    if (letter.trim()) at++;
  }
  const lead = edge === null || !wide ? 0 : Math.round((left - edge) / letters[0]!.size);
  if (lead > 1) runs[0] = { ...runs[0]!, text: `${'\u3000'.repeat(lead)}${runs[0]!.text}` };
  return runs;
}

/** 表格的樣子：每一格的字、對齊、底色與欄寬。 */
function tableBlock(table: PdfTable, { content, links }: SourcePage, body: TextLook): Omit<TableBlock, keyof Placed> {
  const { columns, rows, spots, merges } = table;
  const fills = fillsOf(content);
  const size = median(spots.flat().flatMap((spot) => (spot ? [spot.first.size] : []))) || body.size;
  // 有格線時看字在格子裡的位置；沒有格線時，和同一欄最寬的字比。
  const spread = (values: readonly number[]) => median(values.map((value) => Math.abs(value - median(values))));
  const usual = columns.map(([left, right], column): Align => {
    const cells = spots.flatMap((row, at) => (at && row[column] ? [row[column]] : []));
    const votes = cells.flatMap((spot) => alignIn(spot, left, right, size) ?? []);
    const most = (['left', 'center', 'right'] as const).map((align) => votes.filter((vote) => vote === align).length);
    if (table.ruled && votes.length) return (['left', 'center', 'right'] as const)[most.indexOf(Math.max(...most))]!;
    const [lefts, rights, middles] = [spread(cells.map((cell) => cell.left)), spread(cells.map((cell) => cell.right)), spread(cells.map((cell) => (cell.left + cell.right) / 2))];
    if (cells.length > 2 && middles < size * 0.15 && lefts > size * 0.3 && rights > size * 0.3) return 'center';
    const numbers = rows.filter((row, at) => at && isNumber(row[column]!)).length > (rows.length - 1) * 0.5;
    return rights < lefts - size * 0.2 || (numbers && rights <= lefts) ? 'right' : 'left';
  });
  const cells = rows.map((row, at) => row.map((text, column): Cell => {
    const spot = spots[at]?.[column];
    if (!spot) return { runs: [], align: usual[column]!, shade: null };
    const [x, y] = middleOf(spot.first);
    // 標題與合併的格子常常和下面的資料對齊不同的邊。
    const merge = merges.find((each) => each.row === at && each.column === column);
    const right = columns[column + (merge?.columns ?? 1) - 1]?.[1] ?? columns[column]![1];
    const own = at === 0 || merge ? alignIn(spot, columns[column]![0], right, size) : null;
    const align = own ?? usual[column]!;
    return { runs: cellRuns(text, spot, table.ruled && align === 'left' ? columns[column]![0] : null, links, fills, body), align, shade: panelAt(fills, x, y)?.color ?? null };
  }));
  // 沒有字的格子跟著同一列的底色。
  for (const row of cells) {
    const shades = row.flatMap(({ shade, runs }) => (runs.length ? [shade] : []));
    if (shades.length && shades.every((shade) => shade === shades[0])) for (const cell of row) cell.shade = shades[0]!;
  }
  const outer = outerOf(table, content);
  const pad = table.ruled ? 0 : CELL_PAD;
  // 沒有直線時，靠左的欄從字的左邊開始，靠右的欄到字的右邊結束。
  const inner = columns.slice(1).map(([left], index) => (table.ruled ? left : usual[index + 1] === 'left' ? left - pad : usual[index] === 'right' ? Math.min(columns[index]![1] + pad, left) : (columns[index]![1] + left) / 2));
  const cuts = [outer.left < columns[0]![0] ? outer.left : columns[0]![0] - pad, ...inner, outer.right > columns.at(-1)![1] ? outer.right : columns.at(-1)![1] + pad];
  const least = rowHeight(spots);
  const colors = content.shapes.flatMap((shape) => (shape.kind === 'line' && shape.color && shape.left > outer.left - 3 && shape.right < outer.right + 3 && shape.top > outer.top - 3 && shape.bottom < outer.bottom + 3 ? [shape.color] : []));
  const levels = new Set(rulesOf(table, content).map(({ at }) => Math.round(at)));
  return {
    kind: 'table', cells, merges, borders: table.ruled ? 'all' : levels.size >= Math.max(2, rows.length * 0.3) ? 'rows' : 'none', line: most(colors, (color) => color) ?? '#a6a6a6', heights: table.heights.map((height) => height || Math.min(least, 60)),
    widths: cuts.slice(1).map((cut, index) => Math.max(12, cut - cuts[index]!)),
  };
}
