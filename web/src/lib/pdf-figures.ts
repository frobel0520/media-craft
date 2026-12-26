import type { Size } from './crop-box';
import type { Area, Letter, PageContent, Shape } from './page-marks';
import { findTables, type PdfTable } from './pdf-table';

/** 頁面上的一張圖：照片、圖表，或好幾個圖形組成的圖。 */
export interface Figure extends Area {
  /** 圖裡的字（座標軸、標籤）一起畫進去；照片上疊著的大段文字則留在文章裡。 */
  labels: boolean;
  /** 一點有幾個像素才不會比原本的圖片模糊。 */
  density: number;
  /** 整張都是照片，存成 JPEG 比較小。 */
  photo?: boolean;
  /** 只畫這幾個繪圖指令，不畫疊在上面的東西。 */
  only?: readonly number[];
}

const width = ({ left, right }: Area) => right - left;
const height = ({ top, bottom }: Area) => bottom - top;
const area = (each: Area) => width(each) * height(each);
const near = (a: Area, b: Area, x: number, y = x) => a.left - x <= b.right && a.right + x >= b.left && a.top - y <= b.bottom && a.bottom + y >= b.top;
const join = (a: Area, b: Area): Area => ({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) });
const holds = (each: Area, x: number, y: number) => x >= each.left && x <= each.right && y >= each.top && y <= each.bottom;

/** 一個字的中間；`angle` 不是 0 時沿著書寫方向算。 */
export function middleOf({ x, y, width, size, angle }: Letter): readonly [x: number, y: number] {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  return [x + (width / 2) * cos + size * 0.34 * sin, y + (width / 2) * sin - size * 0.34 * cos];
}

/** 靠得近的圖形放在一起。先由左到右排，只和還碰得到的比。 */
function cluster(shapes: readonly Shape[], gap: number): Shape[][] {
  const parent = shapes.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]!]!;
    return index;
  };
  const order = shapes.map((_, index) => index).sort((a, b) => shapes[a]!.left - shapes[b]!.left);
  let open: number[] = [];
  for (const index of order) {
    const shape = shapes[index]!;
    open = open.filter((other) => shapes[other]!.right + gap >= shape.left);
    for (const other of open) if (find(other) !== find(index) && near(shapes[other]!, shape, gap)) parent[find(index)] = find(other);
    open.push(index);
  }
  const groups = new Map<number, Shape[]>();
  shapes.forEach((shape, index) => groups.set(find(index), [...(groups.get(find(index)) ?? []), shape]));
  return [...groups.values()];
}

/** 一行裡連在一起的字。 */
interface Label extends Area { text: string; size: number }
function labelsOf(letters: readonly Letter[]): Label[] {
  const labels: Label[] = [];
  let last: Letter | null = null;
  for (const letter of letters) {
    if (!letter.text.trim()) continue;
    const [cos, sin] = [Math.cos((letter.angle * Math.PI) / 180), Math.sin((letter.angle * Math.PI) / 180)];
    const end = [letter.x + letter.width * cos, letter.y + letter.width * sin] as const;
    const box = {
      left: Math.min(letter.x, end[0]) - Math.max(0, -sin) * letter.size * 0.88, right: Math.max(letter.x, end[0]) + Math.max(0, sin) * letter.size * 0.88,
      top: Math.min(letter.y, end[1]) - Math.max(0, cos) * letter.size * 0.88, bottom: Math.max(letter.y, end[1]) + Math.max(0, cos) * letter.size * 0.2,
    };
    const open = labels.at(-1);
    const along = last ? (letter.x - last.x) * cos + (letter.y - last.y) * sin - last.width : Infinity;
    const off = last ? Math.abs((letter.y - last.y) * cos - (letter.x - last.x) * sin) : Infinity;
    if (open && last && Math.abs(last.angle - letter.angle) < 1 && off < letter.size * 0.2 && along > -letter.size * 0.5 && along < letter.size * 1.2) Object.assign(open, join(open, box), { text: open.text + letter.text });
    else labels.push({ ...box, text: letter.text, size: letter.size });
    last = letter;
  }
  return labels;
}

/** 圖說留在文章裡。 */
const CAPTION = /^(?:[圖图表]\s*[\d一二三四五六七八九十A-Z]|Fig(?:ure|\.)?\s*\d|Table\s*\d|資料來源|来源|來源|Source)/i;
/** 圖形太多時不逐一比對，例如地圖與工程圖，整塊當成一張。 */
const MOST_SHAPES = 20_000;

/** 整頁都是圖，或文字後面有整頁的背景：簡報、海報、掃描檔。`labels` 是真的時，整頁就是一張圖。 */
export function coverOf({ letters, shapes }: PageContent, page: Size): Figure | null {
  const behind = shapes.filter((shape) => shape.kind !== 'line' && width(shape) * height(shape) > page.width * page.height * 0.85 && !/^#f[c-f]f[c-f]f[c-f]$/i.test(shape.color ?? ''));
  if (!behind.length) return null;
  const written = letters.filter(({ text }) => text.trim());
  const image = behind.find(({ kind }) => kind === 'image');
  const density = image?.pixels ? image.pixels / page.width : 2;
  const whole = { left: 0, top: 0, right: page.width, bottom: page.height, density: Math.min(3, density), photo: true };
  if (written.length <= 10) return image ? { ...whole, labels: true } : null;
  // 掃描檔辨識過的文字看不到，和影像疊在一起會變成兩份。
  if (written.filter(({ look }) => look?.hidden).length > written.length * 0.5) return null;
  return { ...whole, labels: false, only: behind.flatMap(({ drawn }) => drawn ?? []) };
}

/** 看起來是圖，不是裝飾用的線或色塊。 */
function isDrawing(shapes: readonly Shape[]): boolean {
  const whole = shapes.reduce<Area>(join, shapes[0]!);
  const [long, short] = [Math.max(width(whole), height(whole)), Math.min(width(whole), height(whole))];
  if (shapes.some(({ kind }) => kind === 'image')) return long >= 24 && short >= 12;
  if (shapes.some((shape) => shape.kind === 'path')) return long >= 24 && short >= 14;
  return long >= 48 && short >= 36 && shapes.filter(({ kind }) => kind === 'box').length >= 3;
}

/**
 * 找出頁面上的圖。圖片、曲線與好幾個色塊靠在一起就算；`tables` 是已經找到的表格，裡面的線不算。
 * 文字後面的底色、整頁的背景與分隔線都不是圖。
 */
export function findFigures({ letters, shapes }: PageContent, page: Size, tables: ReadonlyArray<Area & { /** 有格線的表格，裡面的曲線也是表格的一部分。 */ ruled: boolean }>): Figure[] {
  const paper = { left: 0, top: 0, right: page.width, bottom: page.height };
  const written = letters.filter(({ text }) => text.trim());
  const middles = written.map(middleOf);
  const lettersIn = (each: Area) => middles.reduce((count, [x, y]) => count + Number(holds(each, x, y)), 0);
  let parts = shapes.flatMap((shape) => {
    const seen = { ...shape, left: Math.max(0, shape.left), top: Math.max(0, shape.top), right: Math.min(page.width, shape.right), bottom: Math.min(page.height, shape.bottom) };
    return seen.right > seen.left - 0.01 && seen.bottom > seen.top - 0.01 && Math.max(width(seen), height(seen)) > 1 ? [seen] : [];
  });
  if (parts.length > MOST_SHAPES) {
    const whole = parts.reduce<Area>(join, parts[0]!);
    return [{ ...whole, labels: true, density: 3 }];
  }
  // 流程圖的外框裡還有好幾個方塊。
  const frames = (shape: Shape) => parts.filter((each) => each.kind !== 'line' && each.left >= shape.left && each.right <= shape.right && each.top >= shape.top && each.bottom <= shape.bottom && area(each) < area(shape) * 0.6 && width(each) > 12 && height(each) > 8).length >= 4;
  parts = parts.filter((shape) => {
    const share = area(shape) / area(paper);
    if (share > 0.85) return false;
    if (share > 0.5 && lettersIn(shape) >= 100) return false;
    if (shape.kind === 'image') return true;
    if (tables.some((table) => (table.ruled || shape.kind !== 'path') && near(table, shape, 2) && shape.left >= table.left - 4 && shape.right <= table.right + 4 && shape.top >= table.top - 4 && shape.bottom <= table.bottom + 4)) return false;
    // 文字後面的底色與外框。
    return shape.kind === 'line' || width(shape) < 12 || height(shape) < 8 || lettersIn(shape) < (width(shape) > page.width * 0.4 ? 1 : 12) || ((!shape.color || share < 0.2) && frames(shape));
  });

  const labels = labelsOf(letters);
  const usual = [...written].map(({ size }) => size).sort((a, b) => a - b)[written.length >> 1] ?? 10;
  const found = cluster(parts, 8).filter(isDrawing).map((group): Figure => {
    const photo = group.every(({ kind }) => kind === 'image');
    let whole = group.reduce<Area>(join, group[0]!);
    const density = Math.max(...group.map((shape) => (shape.kind === 'image' && shape.pixels ? shape.pixels / Math.max(1, width(shape)) : photo ? 1 : 3)));
    if (photo) return { ...whole, labels: lettersIn(whole) < 20, density, photo };
    // 座標軸與圖例的字在圖形外面一點點的地方。
    for (let round = 0; round < 3; round++) {
      const before = whole;
      for (const label of labels) {
        if (label.text.length > 16 || label.size > usual * 1.1 || CAPTION.test(label.text) || !near(whole, label, 12, label.bottom < whole.top ? 6 : 12)) continue;
        if (width(label) > width(whole) * 0.6 && !(label.left >= whole.left && label.right <= whole.right)) continue;
        // 一段文章的最後一行也很短，但上面緊接著比較長的一行。
        const tail = labels.some((each) => each !== label && Math.abs(each.left - label.left) < label.size * 2.5 && each.text.length > 16 && Math.abs(each.top - label.top) < label.size * 2.4 && Math.abs(each.top - label.top) > label.size * 0.5);
        if (!tail) whole = join(whole, label);
      }
      if (area(before) === area(whole)) break;
    }
    return { ...whole, labels: true, density };
  });

  // 加上標籤之後疊在一起的，合成一張。
  const merged: Figure[] = [];
  for (const figure of found.sort((a, b) => area(b) - area(a))) {
    const other = merged.find((each) => near(each, figure, 0));
    if (other) Object.assign(other, join(other, figure), { labels: other.labels && figure.labels, density: Math.max(other.density, figure.density), photo: other.photo && figure.photo });
    else merged.push(figure);
  }
  // 圖形裡有大段文字時，是文章旁邊或後面的裝飾。
  const isText = (figure: Figure) => lettersIn(figure) > 40 + area(figure) / 60
    || labels.filter((label) => near(figure, label, 0) && label.text.length + (label.text.match(/[\u2e80-\uffef]/g)?.length ?? 0) >= 25 && width(label) > width(figure) * 0.5).length >= 3;
  // 並排的小圖常常是同一張圖的 (a) 與 (b)。
  for (let again = true; again;) {
    again = false;
    for (const one of merged) {
      const other = merged.find((each) => each !== one && each.labels && one.labels && near(each, one, 30, 0) && Math.min(each.bottom, one.bottom) - Math.max(each.top, one.top) > Math.min(height(each), height(one)) * 0.6);
      const both = other && { ...one, ...join(one, other), density: Math.max(one.density, other.density), photo: one.photo && other.photo };
      if (!both || isText(both) || tables.some((table) => table.ruled && near(table, both, 0))) continue;
      merged.splice(merged.indexOf(other), 1);
      Object.assign(one, both);
      again = true;
      break;
    }
  }
  return merged.filter((figure) => !figure.labels || !isText(figure)).sort((a, b) => a.top - b.top);
}

/** 側欄這類直的色塊，裡面和外面各有自己的文字。 */
export function findPanels({ letters, shapes }: PageContent, page: Size): Area[] {
  const middles = letters.filter(({ text }) => text.trim()).map(middleOf);
  const panels: Area[] = [];
  for (const shape of shapes) {
    if (shape.kind !== 'box' || !shape.color || /^#f[a-f]f[a-f]f[a-f]$/i.test(shape.color) || height(shape) < page.height * 0.45 || width(shape) < page.width * 0.12 || width(shape) > page.width * 0.6) continue;
    const count = middles.filter(([x, y]) => holds(shape, x, y)).length;
    const beside = middles.filter(([x, y]) => (x < shape.left || x > shape.right) && y > shape.top && y < shape.bottom).length;
    if (count >= 10 && beside >= 10 && !panels.some((each) => near(each, shape, 0))) panels.push(shape);
  }
  return panels;
}

const boundsOf = ({ columns, top, bottom }: PdfTable): Area => ({ left: columns[0]![0], right: columns.at(-1)![1], top, bottom });
/** 轉正之後的位置換回頁面上的位置。 */
export const toPage = (left: number, base: number, turn: number) => {
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  return { x: left * cos - base * sin, y: left * sin + base * cos };
};
/** 表格在頁面上的範圍。 */
export function tableArea(table: PdfTable): Area {
  const { left, right, top, bottom } = boundsOf(table);
  const corners = [toPage(left, top, table.turn), toPage(right, bottom, table.turn)];
  return { left: Math.min(...corners.map(({ x }) => x)), right: Math.max(...corners.map(({ x }) => x)), top: Math.min(...corners.map(({ y }) => y)), bottom: Math.max(...corners.map(({ y }) => y)) };
}

/** 一頁裡找到的表格、圖與側欄。 */
export interface PageParts { tables: PdfTable[]; figures: Figure[]; panels: Area[] }
/** 一頁裡的表格與圖。流程圖與圖表裡的字常常排得整齊，先看是不是圖，剩下的才找表格。 */
export function findParts(all: PageContent, size: Size, page: number): PageParts {
  // 超出頁面的線看不到，不能當成格線。
  const cut = (lines: PageContent['across'], end: number, side: number) => lines.flatMap(({ at, from, to }) => (at < -1 || at > side + 1 || to < 0 || from > end ? [] : [{ at, from: Math.max(0, from), to: Math.min(end, to) }]));
  // 大片的白底沒有框線，邊緣也看不到。
  const blank = all.shapes.filter((shape) => shape.kind === 'box' && shape.color === '#ffffff' && area(shape) > size.width * size.height * 0.15);
  const edge = (value: number, from: number, to: number, sides: (shape: Shape) => readonly number[], ends: (shape: Shape) => readonly [number, number]) => blank.some((shape) => sides(shape).some((side) => Math.abs(side - value) < 0.5) && from <= ends(shape)[0] + 1 && to >= ends(shape)[1] - 1);
  const across = all.across.filter(({ at, from, to }) => !edge(at, from, to, ({ top, bottom }) => [top, bottom], ({ left, right }) => [left, right]));
  const down = all.down.filter(({ at, from, to }) => !edge(at, from, to, ({ left, right }) => [left, right], ({ top, bottom }) => [top, bottom]));
  const content = { ...all, across: cut(across, size.width, size.height), down: cut(down, size.height, size.width) };
  const panels = findPanels(content, size);
  const within = (one: Area, other: Area) => one.left > other.left - 4 && one.right < other.right + 4 && one.top > other.top - 4 && one.bottom < other.bottom + 4;
  let tables = findTables(content, page, panels);
  const figures = findFigures(content, size, tables.map((table) => ({ ...tableArea(table), ruled: table.ruled })));
  const drawings = figures.filter(({ labels }) => labels);
  const mixed = tables.some((table) => !table.ruled && drawings.some((figure) => near(tableArea(table), figure, 0)));
  if (mixed) {
    const rest = content.letters.filter((letter) => !drawings.some((figure) => holds(figure, ...middleOf(letter))));
    tables = findTables({ ...content, letters: rest }, page, panels);
  }
  const areas = tables.map(tableArea);
  return { tables, figures: figures.filter((figure) => !areas.some((each) => within(figure, each))), panels };
}
