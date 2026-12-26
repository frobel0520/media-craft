import { covered, mergeLines, turnLines, type Area, type Letter, type Line, type PageMarks, type PageLines } from './page-marks';
import { clean, directionOf, joinLines, spaceBetween, WIDE } from './pdf-text';

/** 合併的儲存格：從第幾列第幾欄開始，佔幾列幾欄。 */
export interface Merge { row: number; column: number; rows: number; columns: number }
export interface PdfTable {
  /** 從哪一頁開始，到哪一頁結束；從 0 算起。 */
  page: number;
  lastPage: number;
  rows: string[][];
  merges: Merge[];
  /** 每一欄的左右邊界，用來判斷下一頁是不是同一個表格。 */
  columns: Array<readonly [number, number]>;
  top: number;
  bottom: number;
  /** 前幾列每一格的第一個詞有多寬，最後一列每一格後面還剩多寬；換頁時用來判斷是不是同一列被切開。 */
  heads: number[][];
  room: number[];
  /** 每一格的字從哪裡寫到哪裡，和 `rows` 一樣排；沒有字的是 null。 */
  spots: Array<Array<Spot | null>>;
  /** 每一列有多高；沒有橫線、量不出來的是 0。 */
  heights: number[];
  /** 有畫線分欄。 */
  ruled: boolean;
  /** 字轉了幾度；位置都是轉正之後的。 */
  turn: number;
}
/** 一格裡最寬的範圍、第一個字，以及照順序的每一個字。 */
export interface Spot { left: number; right: number; top: number; first: Letter; letters: Letter[] }

interface Word {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  size: number;
  /** 和前一個詞之間只有一個空白字元；等寬字的空白和字一樣寬，光看距離會誤認成兩欄。 */
  spaced: boolean;
  first: Letter;
  letters: Letter[];
}
interface Row { words: Word[]; top: number; bottom: number }

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[(values.length - 1) >> 1] ?? 0;

/** 舊系統的報表用一整排減號或等號當分隔線。 */
const RULE = /^[-=_*─━═]{4,}$/;

/** 頁面上的字轉成正的，照空白分成一個一個詞。 */
function placeWords(letters: readonly Letter[], turn: number): Word[] {
  const words: Word[] = [];
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  let open: Word | null = null;
  /** 前一個詞的後面緊接著一個空白，下一個字會在這裡。 */
  let after = NaN;
  for (const letter of letters) {
    const text = clean(letter.text).trim();
    if (!text || letter.size <= 0 || directionOf(letter.angle) !== turn) {
      if (!text) {
        after = open ? open.right + letter.width : NaN;
        open = null;
      }
      continue;
    }
    const { size } = letter;
    const left = letter.x * cos + letter.y * sin;
    const base = letter.y * cos - letter.x * sin;
    const top = base - size * 0.88;
    // 重新定位的字另外算一個詞：前一欄的字太長被截斷時，會緊貼著下一欄。
    if (open && !letter.starts && Math.abs(left - open.right) < size * 0.18 && Math.abs(top - open.top) < size * 0.1 && Math.abs(open.size - size) < 0.1) {
      open.text += text;
      open.letters.push(letter);
      open.right = left + letter.width;
    } else words.push(open = { text, left, right: left + letter.width, top, bottom: base + size * 0.2, size, spaced: Math.abs(left - after) < size * 0.05, first: letter, letters: [letter] });
    after = NaN;
  }
  const rules = words.filter(({ text }) => RULE.test(text));
  return rules.length ? words.filter(({ text, top }) => !/^[-=_*─━═]+$/.test(text) || !rules.some((rule) => Math.abs(rule.top - top) < 1)) : words;
}

type ColumnOf = (word: Word) => number;
const inCell = (row: Row, column: number, columnOf: ColumnOf) => row.words.filter((word) => columnOf(word) === column);
/** 換行之後，這一列在這一欄的第一個詞有多寬。 */
const headOf = (row: Row, column: number, columnOf: ColumnOf) => {
  const [word] = inCell(row, column, columnOf);
  return word ? (WIDE.test(word.text) ? word.size : word.right - word.left) : 0;
};
/** 這一筆在這一欄的最後一行後面，還能再寫多寬；`edge` 是這一欄最右邊的字。 */
const roomOf = (record: readonly Row[], column: number, edge: number, columnOf: ColumnOf) => {
  const line = record.map((row) => inCell(row, column, columnOf)).filter((words) => words.length).at(-1);
  return line ? edge - line.at(-1)!.right - line[0]!.size * 0.6 : Infinity;
};
/** 每一欄的字寫到哪裡。 */
function edgesOf(words: readonly Word[], columnOf: ColumnOf, columns: number): number[] {
  const edges = Array.from({ length: columns }, () => 0);
  for (const word of words) edges[columnOf(word)] = Math.max(edges[columnOf(word)]!, word.right);
  return edges;
}
/** 表格開頭與結尾的寬度，見 `PdfTable`。 */
const ends = (records: ReadonlyArray<readonly Row[]>, edges: readonly number[], columnOf: ColumnOf): Pick<PdfTable, 'heads' | 'room'> => ({
  heads: records.slice(0, 4).map(([row]) => edges.map((_, column) => headOf(row!, column, columnOf))),
  room: edges.map((edge, column) => roomOf(records.at(-1)!, column, edge, columnOf)),
});

const sameRow = (a: Pick<Row, 'top' | 'bottom'>, b: Pick<Row, 'top' | 'bottom'>) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.bottom - a.top, b.bottom - b.top) / 2;

/** 同一個高度的詞放成一列；粗體有時是同樣的字畫兩次，只留一個。 */
function toRows(words: readonly Word[]): Row[] {
  const rows: Row[] = [];
  for (const word of [...words].sort((a, b) => a.top - b.top)) {
    const row = rows.slice(-4).find((each) => sameRow(each, word));
    if (row) {
      row.words.push(word);
      if (word.size > row.bottom - row.top) [row.top, row.bottom] = [word.top, word.bottom];
    } else rows.push({ words: [word], top: word.top, bottom: word.bottom });
  }
  for (const row of rows) {
    row.words.sort((a, b) => a.left - b.left);
    row.words = row.words.filter((word, index) => !row.words.slice(Math.max(0, index - 2), index).some((each) => each.text === word.text && Math.abs(each.left - word.left) < word.size * 0.2));
  }
  return rows.sort((a, b) => a.top - b.top);
}

/** 同一列的詞接成文字。 */
const textOf = (words: readonly Word[]) => words.reduce((text, word, index) => {
  if (!index) return word.text;
  const before = words[index - 1]!;
  return text + spaceBetween(text, word.text, word.left - before.right, Math.min(word.size, before.size)) + word.text;
}, '');

/** 一格裡的文字。寫到邊界才換行的接起來，自己換行的保留；`right` 是這一欄最右邊的字。 */
function cellText(words: readonly Word[], right: number): string {
  let text = '';
  let end = -Infinity;
  for (const row of toRows(words)) {
    const [first] = row.words as [Word, ...Word[]];
    const next = textOf(row.words);
    // 標點不能放在一行的開頭，會和前一個字一起換行。
    const needed = WIDE.test(first.text) ? first.size * (1 + /^.([，。、；：！？）」』》％]*)/.exec(first.text)![1]!.length) : first.right - first.left;
    if (!text) text = next;
    else text = end + needed > right - first.size * 0.6 ? joinLines(text, next) : `${text}\n${next}`;
    end = row.words.at(-1)!.right;
  }
  return text;
}

function spotOf(words: readonly Word[]): Spot | null {
  if (!words.length) return null;
  const first = words.reduce((best, word) => (word.top < best.top - best.size * 0.5 || (word.left < best.left && word.top < best.bottom) ? word : best));
  return { left: Math.min(...words.map(({ left }) => left)), right: Math.max(...words.map(({ right }) => right)), top: first.top, first: first.first, letters: toRows(words).flatMap((row) => row.words.flatMap(({ letters }) => letters)) };
}

const NUMBER = /^[-+−(（]?\s*(?:NT\$|US\$|HK\$|\$|￥|¥|€|£)?\s*[-−]?\d[\d,]*(?:\.\d+)?\s*[%)）元]?$/;
export const isNumber = (text: string) => NUMBER.test(text.trim());

/** 兩條格線中間的文字，是好幾筆資料，還是一格裡換行的同一筆。`loose` 是整個表格沒有畫橫線分列。 */
function toRecords(rows: readonly Row[], columnOf: ColumnOf, columns: number, loose: boolean): Row[][] {
  if (rows.length < 2) return rows.length ? [[...rows]] : [];
  const filled = rows.map(({ words }) => new Set(words.map(columnOf)).size);
  const used = new Set(rows.flatMap(({ words }) => words.map(columnOf))).size;
  const strong = filled.filter((count) => count >= 2 && count >= used * 0.6).length;
  if (loose ? strong < 2 : strong < 3 || strong < rows.length * 0.7) return [[...rows]];
  return mergeWraps(rows, columnOf, columns);
}

/** 同一筆裡換行的行距比較小，兩筆之間比較大；分得出兩種行距時回傳界線。 */
function stepLimit(rows: readonly Row[], fill: readonly number[]): number | null {
  const steps = rows.slice(1).map((row, index) => row.top - rows[index]!.top);
  const sorted = [...steps].sort((a, b) => a - b);
  let limit: number | null = null;
  let widest = 0;
  for (let index = 1; index < sorted.length; index++) {
    const [small, large] = [sorted[index - 1]!, sorted[index]!];
    // 至少要有兩筆，才看得出規律。
    if (large - small <= widest || large - small < Math.max(0.6, small * 0.05) || sorted.length - index < 2) continue;
    [limit, widest] = [(small + large) / 2, large - small];
  }
  if (limit === null) return null;
  // 每五列空一點的表格也有兩種行距；換行的那幾列，字會比第一行少。
  let head = 0;
  const wrapped = steps.flatMap((step, index) => {
    if (step >= limit) head = index + 1;
    return step < limit ? [fill[index + 1]! < fill[head]!] : [];
  });
  return wrapped.filter(Boolean).length >= wrapped.length * 0.7 ? limit : null;
}

/** 把一行一行分成一筆一筆。寫不下而換行的那一行，行距比較小，或是第一欄空著、只有一兩欄有字。 */
function mergeWraps(rows: readonly Row[], columnOf: ColumnOf, columns: number): Row[][] {
  const records: Row[][] = [];
  const cells = rows.map(({ words }) => new Set(words.map(columnOf)));
  const first = Math.min(...cells.flatMap((filled) => [...filled]));
  const limit = stepLimit(rows, cells.map(({ size }) => size));
  const edges = edgesOf(rows.flatMap(({ words }) => words), columnOf, columns);
  let before = new Set<number>();
  rows.forEach((row, index) => {
    const filled = cells[index]!;
    const last = records.at(-1);
    const step = index ? row.top - rows[index - 1]!.top : Infinity;
    const text = (column: number) => textOf(row.words.filter((word) => columnOf(word) === column));
    // 看不出行距的規律時：上一行已經寫滿，或是第一欄空著、只有一兩欄有字。
    const wraps = last && (limit !== null
      ? step < limit
      : row.top - last.at(-1)!.bottom < (row.bottom - row.top) * 0.9 && filled.size < before.size && [...filled].every((column) => before.has(column) && !isNumber(text(column)))
        && ((!filled.has(first) && filled.size <= Math.max(1, columns * 0.4)) || [...filled].every((column) => headOf(row, column, columnOf) > roomOf(last, column, edges[column]!, columnOf))));
    if (wraps || (last && step < (row.bottom - row.top) * 0.7)) {
      last.push(row);
      for (const column of filled) before.add(column);
    } else {
      records.push([row]);
      before = filled;
    }
  });
  return records;
}

/** 差不多一樣的位置只留一個。 */
function distinct(values: readonly number[], slack: number): number[] {
  const found: number[] = [];
  for (const value of [...values].sort((a, b) => a - b)) if (found.length === 0 || value - found.at(-1)! > slack) found.push(value);
  return found;
}

/** 互相碰到的直線與橫線是同一個表格。 */
function connect({ across, down }: PageLines): PageLines[] {
  const all = [...across, ...down];
  const parent = all.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index]!)));
  across.forEach((row, index) => down.forEach((column, other) => {
    if (column.at >= row.from - 3 && column.at <= row.to + 3 && row.at >= column.from - 3 && row.at <= column.to + 3) parent[find(index)] = find(across.length + other);
  }));
  const groups = new Map<number, PageLines>();
  all.forEach((line, index) => {
    const key = find(index);
    if (!groups.has(key)) groups.set(key, { across: [], down: [] });
    groups.get(key)![index < across.length ? 'across' : 'down'].push(line);
  });
  return [...groups.values()];
}

/** 有沒有連著寫的字跨過欄與欄的界線；有的話是一般文章，不是表格的一列。 */
const crosses = (words: readonly Word[], edges: readonly number[]) => edges.some((edge) => words.some((word, index) => (word.left < edge && word.right > edge)
  || (word.right <= edge + 2 && words[index + 1] && words[index + 1]!.left >= edge - 2 && words[index + 1]!.left - word.right < word.size * 0.3)));

/** 只有隔列塗底色的表格，每一塊底色是分開的；上下對齊的接起來，中間沒塗的那一列也算在裡面。 */
function stack(groups: readonly PageLines[], words: readonly Word[]): PageLines[] {
  const stacked: Array<{ lines: PageLines; xs: number[]; top: number; bottom: number; plain: number }> = [];
  const withTop = groups.filter(({ down }) => down.length).map((lines) => ({
    lines, xs: distinct(lines.down.map(({ at }) => at), 3), top: Math.min(...lines.down.map(({ from }) => from)), bottom: Math.max(...lines.down.map(({ to }) => to)),
  })).sort((a, b) => a.top - b.top);
  for (const { lines, xs, top, bottom } of withTop) {
    const height = bottom - top;
    const above = stacked.find((each) => each.xs.length === xs.length && xs.length > 1 && each.xs.every((x, index) => Math.abs(x - xs[index]!) < 2) && top - each.bottom < Math.max(height, 20) * 4);
    if (!above) {
      stacked.push({ lines, xs, top, bottom, plain: 0 });
      continue;
    }
    const bridge = top > above.bottom ? xs.map((at): Line => ({ at, from: above.bottom - 1, to: top + 1 })) : [];
    above.lines = { across: mergeLines([...above.lines.across, ...lines.across]), down: mergeLines([...above.lines.down, ...bridge, ...lines.down]) };
    if (bridge.length && top - above.bottom > 6) above.plain = above.plain ? Math.min(above.plain, top - above.bottom) : top - above.bottom;
    above.bottom = Math.max(above.bottom, bottom);
  }
  for (const group of stacked) {
    // 最上面或最下面那一列剛好沒塗底色時，也算在表格裡。
    const { xs, plain, top, bottom } = group;
    if (!plain) continue;
    for (const [from, edge] of [[top - plain, top], [bottom, bottom + plain]] as const) {
      const wrapped = words.filter((word) => from === bottom && word.top > edge - word.size * 0.6 && word.top < edge + word.size * 0.5 && word.left >= xs[0]! && word.right <= xs[1]!);
      const to = Math.max(edge, ...wrapped.map((word) => word.bottom));
      const own = words.filter((word) => (word.top + word.bottom) / 2 > from && (word.top + word.bottom) / 2 < to);
      const cells = own.map((word) => xs.findIndex((edge, index) => index > 0 && word.left >= xs[index - 1]! - 2 && word.right <= edge + 2));
      if (cells.includes(-1) || toRows(own).some((row) => crosses(row.words, xs)) || new Set(cells).size < Math.max(2, (xs.length - 1) * 0.5)) continue;
      group.lines = { across: [...group.lines.across, { at: from === bottom ? to : from, from: xs[0]!, to: xs.at(-1)! }], down: mergeLines([...group.lines.down, ...xs.map((at) => ({ at, from: from - 1, to: to + 1 }))]) };
    }
  }
  return stacked.map(({ lines }) => lines);
}

const inside = (word: Word, left: number, right: number, top: number, bottom: number) => {
  const [x, y] = [(word.left + word.right) / 2, (word.top + word.bottom) / 2];
  return x >= left && x <= right && y >= top && y <= bottom;
};

/** 有直線分欄的表格。 */
function ruledTable({ across, down }: PageLines, words: readonly Word[], page: number): PdfTable | null {
  const xs = distinct(down.map(({ at }) => at), 3);
  const ys = distinct(across.map(({ at }) => at), 3);
  // 兩側或上下沒有畫線的表格，用其他線的長度補上。
  const [left, right] = [Math.min(...across.map(({ from }) => from)), Math.max(...across.map(({ to }) => to))];
  const [top, bottom] = [Math.min(...down.map(({ from }) => from)), Math.max(...down.map(({ to }) => to))];
  if (across.length && left < xs[0]! - 6) xs.unshift(left);
  if (across.length && right > xs.at(-1)! + 6) xs.push(right);
  if (top < (ys[0] ?? Infinity) - 6) ys.unshift(top);
  if (bottom > (ys.at(-1) ?? -Infinity) + 6) ys.push(bottom);
  if (xs.length < 3 || ys.length < 2) return null;
  const own = words.filter((word) => inside(word, xs[0]!, xs.at(-1)!, ys[0]!, ys.at(-1)!));
  if (!own.length) return null;
  const [width, height] = [xs.length - 1, ys.length - 1];
  const has = (lines: readonly Line[], at: number, from: number, to: number) => covered(lines, at, from + 1, to - 1, 3) > 0.5;

  // 中間沒有線的格子是合併的。
  const owner = Array.from({ length: height }, () => Array.from({ length: width }, () => [0, 0] as [number, number]));
  const cells: Merge[] = [];
  const taken = new Set<number>();
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      if (taken.has(row * width + column)) continue;
      let columns = 1;
      while (column + columns < width && !taken.has(row * width + column + columns) && !has(down, xs[column + columns]!, ys[row]!, ys[row + 1]!)) columns++;
      let rows = 1;
      const open = (below: number) => Array.from({ length: columns }, (_, step) => column + step).every((each) => !taken.has(below * width + each)
        && !has(across, ys[below]!, xs[each]!, xs[each + 1]!)) && Array.from({ length: columns - 1 }, (_, step) => column + step + 1).every((each) => !has(down, xs[each]!, ys[below]!, ys[below + 1]!));
      while (row + rows < height && open(row + rows)) rows++;
      for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
        taken.add((row + y) * width + column + x);
        owner[row + y]![column + x] = [row, column];
      }
      cells.push({ row, column, rows, columns });
    }
  }

  const columnOf = (word: Word) => {
    const x = (word.left + word.right) / 2;
    const at = xs.findIndex((edge, index) => index > 0 && x <= edge) - 1;
    return Math.max(0, at < 0 ? width - 1 : at);
  };
  const rowAt = (word: Word) => {
    const y = (word.top + word.bottom) / 2;
    const at = ys.findIndex((edge, index) => index > 0 && y <= edge) - 1;
    return at < 0 ? height - 1 : at;
  };
  const bands = Array.from({ length: height }, (_, row) => own.filter((word) => rowAt(word) === row));
  const table: PdfTable = { page, lastPage: page, rows: [], merges: [], columns: xs.slice(1).map((edge, index) => [xs[index]!, edge] as const), top: ys[0]!, bottom: ys.at(-1)!, heads: [], room: [], spots: [], heights: [], ruled: true, turn: 0 };
  const put = (cells: ReadonlyArray<readonly [words: readonly Word[], right: number]>) => {
    table.rows.push(cells.map(([words, right]) => cellText(words, right)));
    table.spots.push(cells.map(([words]) => spotOf(words)));
  };
  Object.assign(table, ends(bands.filter((band) => band.length).map(toRows), edgesOf(own, columnOf, width), columnOf));
  const edges = edgesOf(own, columnOf, width);
  const starts: number[] = [];
  const blanks: number[] = [];
  // 橫線不多，但裡面有很多列字。
  const loose = ys.length <= 4 || toRows(own).length > height * 4;
  bands.forEach((band, row) => {
    starts.push(table.rows.length);
    const height = ys[row + 1]! - ys[row]!;
    // 畫好格子但沒有字的列，是留著填寫的。
    if (height > 9 && new Set(owner[row]!.map(String)).size > 1) blanks.push(table.rows.length);
    const tall = cells.some((cell) => cell.rows > 1 && cell.row <= row && cell.row + cell.rows > row);
    const records = tall ? [] : toRecords(toRows(band), columnOf, width, loose);
    if (records.length > 1) {
      for (const record of records) put(edges.map((edge, column) => [record.flatMap((each) => each.words).filter((word) => columnOf(word) === column), edge]));
      table.heights.push(...records.map(() => 0));
      return;
    }
    table.heights.push(height);
    put(edges.map((_, column) => {
      const cell = cells.find((each) => each.row === row && each.column === column);
      return cell ? [own.filter((word) => inside(word, xs[column]!, xs[column + cell.columns]!, ys[row]!, ys[row + cell.rows]!)), Math.max(...edges.slice(column, column + cell.columns))] : [[], 0];
    }));
  });
  starts.push(table.rows.length);
  for (const { row, column, rows, columns } of cells) {
    const [from, to] = [starts[row]!, starts[row + rows]!];
    if (columns > 1 || (rows > 1 && to - from > 1)) if (to - from === rows) table.merges.push({ row: from, column, rows, columns });
  }
  return tidy(table, blanks);
}

/** 沒有字的列與欄拿掉；有些表格用兩條很近的線畫邊框。`blanks` 是沒有字也要留的列。 */
function tidy(table: PdfTable, blanks: readonly number[]): PdfTable | null {
  const { rows, merges, columns } = table;
  const keepRows = rows.map((row) => row.some(Boolean));
  const keepColumns = columns.map((_, column) => rows.some((row) => row[column]));
  // 空白的欄位可能是留著填寫的，夠寬就保留。
  columns.forEach(([left, right], column) => { if (right - left > 24) keepColumns[column] = true; });
  if (keepColumns.filter(Boolean).length < 2 || !keepRows.some(Boolean)) return null;
  for (const row of blanks) keepRows[row] = true;
  const place = (keep: readonly boolean[], at: number) => keep.slice(0, at).filter(Boolean).length;
  return {
    ...table, rows: rows.filter((_, row) => keepRows[row]).map((row) => row.filter((_, column) => keepColumns[column])),
    spots: table.spots.filter((_, row) => keepRows[row]).map((row) => row.filter((_, column) => keepColumns[column])),
    heights: table.heights.filter((_, row) => keepRows[row]),
    columns: columns.filter((_, column) => keepColumns[column]),
    heads: table.heads.map((widths) => widths.filter((_, column) => keepColumns[column])), room: table.room.filter((_, column) => keepColumns[column]),
    merges: merges.map((merge) => {
      const [row, column] = [place(keepRows, merge.row), place(keepColumns, merge.column)];
      return { row, column, rows: place(keepRows, merge.row + merge.rows) - row, columns: place(keepColumns, merge.column + merge.columns) - column };
    }).filter((merge) => merge.rows > 0 && merge.columns > 0 && merge.rows * merge.columns > 1),
  };
}

type Span = readonly [number, number];
/** 這一列的字蓋住的範圍，併進前面幾列的。 */
function cover(spans: readonly Span[], { words }: Row): Span[] {
  const merged: Array<[number, number]> = [];
  for (const [from, to] of [...spans, ...words.map(({ left, right }) => [left, right] as const)].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}
/** 從上到下都空著的地方。 */
const gapsIn = (spans: readonly Span[], least: number) => spans.slice(1).flatMap(([from], index): Span[] => (from - spans[index]![1] >= least ? [[spans[index]![1], from]] : []));

/** 一列裡隔得很開的有幾段。 */
const partsOf = ({ words }: Row) => words.reduce((count, word, index) => count + Number(index > 0 && word.left - words[index - 1]!.right > word.size * 0.9), 1);

const MARKER = /^(?:[•●○■□◆◇▪▫‣·※★☆✓✔➤➢*–—-]|[(（]?[\dA-Za-z一二三四五六七八九十]{1,4}[)）.、．]?)$/;

/** 項目符號或帶標點的編號；只有數字的欄位可能是表格的編號。 */
const BULLET = /^(?:[•●○■□◆◇▪▫‣·※★☆✓✔➤➢*–—\-\ue000-\uf8ff]|[(（]?[\dA-Za-z一二三四五六七八九十]{1,4}[)）.、．])$/;

/** 兩欄或三欄的文章也會左右對齊，但每一行都寫滿；前面有編號的條列也是文章。 */
function isProse(rows: readonly Row[], columns: PdfTable['columns']): boolean {
  if (rows.length < 3) return false;
  const size = rows[0]!.bottom - rows[0]!.top;
  if (columns.length === 2 && rows.every(({ words }) => words[0]!.left >= columns[1]![0] - 1 || BULLET.test(textOf(words.filter((word) => word.right <= columns[0]![1] + 1))))) return true;
  const kinds = columns.map(([left, right]) => {
    const parts = rows.map(({ words }) => words.filter((word) => word.left >= left - 1 && word.right <= right + 1)).filter((words) => words.length);
    if (right - left < size * 3 && parts.every((words) => MARKER.test(textOf(words)))) return 'marker';
    const full = parts.filter((words) => words.at(-1)!.right - words[0]!.left > (right - left) * 0.75).length;
    return right - left > size * 8 && full >= parts.length * (right - left > size * 14 ? 0.35 : 0.5) ? 'prose' : 'cells';
  });
  return kinds.includes('prose') && !kinds.includes('cells');
}

/** 分成兩欄的文章，中間的空白在哪裡；兩邊都要有很多行寫滿。沒有分欄是 null。 */
export function flowGutter(rows: ReadonlyArray<{ words: ReadonlyArray<Pick<Word, 'left' | 'right' | 'size'>> }>): { edge: number; widths: [left: number, right: number] } | null {
  if (rows.length < 12) return null;
  // 同一頁也可能有欄位很多的表格，不拿來判斷。
  const parts = rows.map((row) => splitRow(row).map((words) => [words[0]!.left, words.at(-1)!.right] as const)).filter((row) => row.length <= 3);
  const counts = new Map<number, number>();
  for (const row of parts) row.slice(1).forEach(([left], index) => {
    for (let at = Math.ceil(row[index]![1] / 4); at * 4 <= left; at++) counts.set(at, (counts.get(at) ?? 0) + 1);
  });
  const size = median(rows.flatMap(({ words }) => words.map((word) => word.size)));
  for (const [at] of [...counts].filter(([, count]) => count >= 6).sort((a, b) => b[1] - a[1])) {
    const edge = at * 4;
    const sides = [
      parts.flatMap((row) => row.filter(([, right]) => right <= edge).slice(-1)),
      parts.flatMap((row) => row.filter(([left]) => left >= edge).slice(0, 1)),
    ];
    const widths = sides.map((side) => {
      if (side.length < 10) return 0;
      const start = median(side.map(([left]) => left));
      const end = side.map(([, right]) => right).sort((a, b) => a - b)[Math.floor(side.length * 0.9)]!;
      return end - start > size * 12 && side.filter(([left, right]) => right - left > (end - start) * 0.8).length >= side.length * 0.5 ? end - start : 0;
    }) as [number, number];
    if (widths[0] && widths[1]) return { edge, widths };
  }
  return null;
}

/** 兩欄的文章左右分開看，才不會把兩邊對齊的行當成表格；橫跨兩欄的標題與表格照原樣。 */
function flowParts(rows: readonly Row[], depth = 0): Row[][] {
  const flow = depth < 2 ? flowGutter(rows) : null;
  if (!flow) return [[...rows]];
  const { edge, widths } = flow;
  // 連續幾列都分成很多格，兩邊又都沒有寫滿，是橫跨兩欄的表格。
  const cells = rows.map((row) => {
    const parts = splitRow(row).map((words) => [words[0]!.left, words.at(-1)!.right] as const);
    return parts.length > 3 && !parts.some(([left, right]) => right - left > widths[left < edge ? 0 : 1] * 0.7);
  });
  const isWide = (at: number) => cells[at] && [-2, -1, 0].some((from) => [0, 1, 2].every((step) => cells[at + from + step]));
  const whole: Row[] = [];
  const sides: [Word[], Word[]] = [[], []];
  for (const [index, row] of rows.entries()) {
    const at = row.words.findIndex((word) => word.right > edge);
    const crossed = isWide(index) || at >= 0 && (row.words[at]!.left < edge || (at > 0 && row.words[at]!.left - row.words[at - 1]!.right < row.words[at]!.size * 0.9));
    if (crossed) whole.push(row);
    else for (const word of row.words) sides[word.left < edge ? 0 : 1].push(word);
  }
  // 橫跨的那幾列中間隔著兩欄的文章，不能接在一起。
  const spans = whole.reduce<Row[][]>((found, row) => {
    const last = found.at(-1)?.at(-1);
    if (last && !rows.some((each) => each.top > last.top && each.top < row.top && !whole.includes(each))) found.at(-1)!.push(row);
    else found.push([row]);
    return found;
  }, []);
  return [...spans, ...sides.flatMap((side) => flowParts(toRows(side), depth + 1))];
}

/** 直書有時是一個字一個字往下擺；這種頁面左右對齊的字不是表格。 */
function isStacked(letters: readonly Letter[], turn: number): boolean {
  const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  let below = 0;
  letters.forEach((letter, index) => {
    const next = letters[index + 1];
    if (!next) return;
    const [x, y] = [next.x - letter.x, next.y - letter.y];
    const down = y * cos - x * sin;
    if (Math.abs(x * cos + y * sin) < letter.size * 0.15 && down > 0 && down < letter.size * 1.5) below++;
  });
  return below > letters.length * 0.4;
}

/** 有幾列在這個空隙的兩邊都有字。剛好每一列都在同一個地方有字詞之間的空白時，不是欄與欄的分隔，回傳 0。 */
function support([from, to]: Span, rows: readonly Row[]): number {
  const middle = (from + to) / 2;
  const across = rows.flatMap(({ words }) => {
    const at = words.findIndex((word) => word.left > middle);
    const word = words[at];
    return at > 0 && word ? [{ gap: (word.left - words[at - 1]!.right) / word.size, spaced: word.spaced }] : [];
  });
  // 欄位剛好寫滿的那幾列，和下一欄也可能只隔一個空白，所以少數幾列不算。
  const [spaced, tight] = [across.filter((each) => each.spaced).length, across.filter(({ gap }) => gap < 0.45).length];
  return spaced > across.length * 0.08 || tight > across.length * 0.2 ? 0 : across.length;
}

const PAGE_NUMBER = /^(?:[-–—(（\s]*\d+[-–—)）\s]*|\d+\s*[/／]\s*\d+|第\s*\d+\s*頁.*|page\s*\d+.*)$/i;

interface Range { from: number; to: number; plain: Row[]; wide: Set<Row>; spaces: Span[]; score: number }

/** 從這一列往下，找出能一直維持同樣空隙的最長一段；分數沒有超過 `least` 的不必細看。 */
function rangeFrom(rows: readonly Row[], from: number, usual: number, least: number): Range | null {
  const [first] = [rows[from]!];
  const size = first.bottom - first.top;
  if (partsOf(first) < 2) return null;
  let spans = cover([], first);
  let count = gapsIn(spans, size * 0.8).length;
  const plain = [first];
  const wide = new Set<Row>();
  let best: Range | null = null;
  let odd = 0;
  for (let at = from + 1; at < rows.length; at++) {
    const row = rows[at]!;
    if (row.top - rows[at - 1]!.top > Math.max(usual * 2.4, size * 3.4)) break;
    const next = cover(spans, row);
    const left = gapsIn(next, size * 0.5).length;
    if (left === 0 || (left < count && partsOf(row) < 2)) {
      // 跨欄的小標題或合計可以有一列，連續兩列就是表格結束了。
      if (left === 0 && partsOf(row) > 1) break;
      if (++odd > 1) break;
      wide.add(row);
      continue;
    }
    odd = 0;
    [spans, count] = [next, left];
    plain.push(row);
    const found = gapsIn(spans, size * (plain.length >= 8 ? 0.35 : plain.length >= 4 ? 0.5 : 0.8)).map((space) => ({ space, rows: support(space, plain) }));
    const headed = found.filter(({ space }) => support(space, [first]) > 0).length * 2 > found.length && found.length > 2;
    /** 標題裡只隔一個空白的地方，是同一個名稱裡的空白。 */
    const inHeading = ({ space: [left, right] }: (typeof found)[number]) => first.words.some((word, index) => word.spaced && word.left > left && first.words[index - 1]!.right < right);
    const counts = (each: (typeof found)[number]) => !inHeading(each) && (each.rows > 1 || (each.rows === 1 && headed && support(each.space, [first]) > 0));
    const spaces = found.filter(counts).map(({ space }) => space);
    // 只有一列用到的空隙，是只有標題的空白欄，或是頁碼這類別的東西。
    const score = found.reduce((sum, each) => sum + (counts(each) ? each.rows : each.rows === 1 && !inHeading(each) ? -2 : 0), 0) - wide.size * spaces.length * 1.5;
    if (!spaces.length || score <= (best?.score ?? least)) continue;
    // 標題填滿了才能有整欄幾乎空白的欄位；不然是把表格外面的字也算進來了。
    const middles = spaces.map(([left, right]) => (left + right) / 2);
    const filled = plain.map(({ words }) => new Set(words.map((word) => middles.filter((edge) => edge <= word.left).length)));
    const sparse = [...middles, 0].flatMap((_, column) => (filled.filter((columns) => columns.has(column)).length < Math.max(2, plain.length * 0.15) ? [column] : []));
    if (sparse.length && (filled[0]!.size < (middles.length + 1) * 0.8 || sparse.some((column) => !filled[0]!.has(column)))) continue;
    // 標題、說明文字和表格之間空得比較開，不要算進來。
    const steps = rows.slice(from + 1, at + 1).map((each, index) => each.top - rows[from + index]!.top).sort((a, b) => a - b);
    if (PAGE_NUMBER.test(textOf(row.words)) && row.top - rows[at - 1]!.top > steps[steps.length >> 1]! * 1.2) continue;
    if (steps.at(-1)! > steps[Math.floor((steps.length - 1) * 0.8)]! * (spaces.length > 1 ? 2.2 : 1.35)) continue;
    best = { from, to: at + 1, plain: [...plain], wide: new Set(wide), spaces, score };
  }
  return best;
}

/** 前一欄有幾列太長而貼到下一欄，中間就沒有空隙；看有沒有很多列都從同一個位置開始寫。 */
function startsIn(rows: readonly Row[], [from, to]: Span): number[] {
  const starts = distinct(rows.flatMap(({ words }) => words.map(({ left }) => left)).filter((left) => left > from + 6 && left < to - 6), 1);
  return starts.filter((start) => {
    let near = 0;
    let far = 0;
    let both = 0;
    for (const { words } of rows) {
      const at = words.findIndex((word) => Math.abs(word.left - start) <= 1);
      if (words.some((word) => word.left < start - 1 && word.right > start + 1)) return false;
      const before = words[at - 1];
      if (at < 1 || !before || before.right < from) continue;
      both++;
      if (start - before.right > before.size * 1.2) far++;
      else if (start - before.right < before.size * 0.45) near++;
    }
    // 距離每一列都一樣的，是日期這類中間有空白的字。
    return both >= rows.length * 0.7 && far >= both * 0.3 && near > 0;
  });
}

/** 一列裡隔得很開的每一段。 */
const splitRow = <T extends Pick<Word, 'left' | 'right' | 'size'>>({ words }: { words: readonly T[] }) => words.reduce<T[][]>((parts, word, index) => {
  if (index && word.left - words[index - 1]!.right <= word.size * 0.9) parts.at(-1)!.push(word);
  else parts.push([word]);
  return parts;
}, []);

/** 靠空白對齊的表格：好幾列在同樣的位置空開。先找最整齊的一段，再看它上面和下面。 */
function alignedTables(rows: readonly Row[], page: number, separators: readonly Line[]): PdfTable[] {
  if (rows.length < 2) return [];
  const usual = median(rows.slice(1).map((row, index) => row.top - rows[index]!.top));
  let best: Range | null = null;
  let columns: PdfTable['columns'] = [];
  for (let from = 0; from < rows.length; from++) {
    const range = rangeFrom(rows, from, usual, best?.score ?? 0);
    if (!range) continue;
    const { plain, spaces } = range;
    if (plain.length < 3 && (plain.length < 2 || spaces.length < 2 || partsOf(plain[1]!) < 2)) continue;
    const [left, right] = [Math.min(...plain.map(({ words }) => words[0]!.left)), Math.max(...plain.flatMap(({ words }) => words.map((word) => word.right)))];
    const own = [[left, spaces[0]![0]] as const, ...spaces.map(([, start], index) => [start, spaces[index + 1]?.[0] ?? right] as const)];
    if (!isProse(plain, own)) [best, columns] = [range, own];
  }
  if (!best) return [];
  const { plain, wide } = best;
  let [from, to] = [best.from, best.to];
  let edges = best.spaces.map(([left, right]) => (left + right) / 2);
  const splits = columns.map((column) => startsIn(plain, column));
  edges = [...edges, ...splits.flat()].sort((a, b) => a - b);
  columns = columns.flatMap(([left, right], index) => [left, ...splits[index]!].map((start, at) => [start, splits[index]![at] ?? right] as const));

  const steps = rows.slice(from + 1, to).map((row, index) => row.top - rows[from + index]!.top);
  const widest = Math.max(...steps);
  // 最後一列寫不下而換行的字，也是表格的一部分。
  for (let row = rows[to]; row; row = rows[to]) {
    const step = row.top - rows[to - 1]!.top;
    const fits = !crosses(row.words, edges) && row.words.every((word) => word.left >= columns[0]![0] - 1 && word.right <= columns.at(-1)![1] + 1);
    if (!fits || step > widest + 0.5 || step > (row.bottom - row.top) * 1.9 || partsOf(row) * 2 > columns.length + 1) break;
    to++;
  }
  // 標題靠左、數字靠右時，標題會蓋住欄與欄的空隙；段數和欄數一樣就是標題。
  const above = rows[from - 1];
  const parts = above && columns.length > 2 && rows[from]!.top - above.top <= Math.max(widest, median(steps) * 1.8) ? splitRow(above) : [];
  const head = parts.length === columns.length && !parts.some((words) => isNumber(textOf(words))) ? parts : null;
  if (head) from--;
  const columnOf = (word: Word) => edges.filter((edge) => edge <= (word.left + word.right) / 2).length;
  const table = fromRecords(rows.slice(head ? from + 1 : from, to), wide, columnOf, columns, separators, page);
  if (head) {
    table.rows.unshift(head.map(textOf));
    table.spots.unshift(head.map(spotOf));
    table.heights.unshift(0);
    table.heads.unshift(columns.map(() => 0));
    table.merges = table.merges.map((merge) => ({ ...merge, row: merge.row + 1 }));
    table.top = above!.top;
  }
  return [...alignedTables(rows.slice(0, from), page, separators), table, ...alignedTables(rows.slice(to), page, separators)];
}

function fromRecords(own: readonly Row[], wide: ReadonlySet<Row>, columnOf: ColumnOf, columns: PdfTable['columns'], separators: readonly Line[], page: number): PdfTable {
  const table: PdfTable = { page, lastPage: page, rows: [], merges: [], columns, top: own[0]!.top, bottom: own.at(-1)!.bottom, heads: [], room: [], spots: [], heights: [], ruled: false, turn: 0 };
  // 每一筆之間都有橫線時，兩條線中間的是同一筆。
  const cuts = separators.filter(({ at }) => at > table.top && at < table.bottom).map(({ at }) => at);
  const bands: Row[][] = [];
  let line = -1;
  for (const row of own) {
    const now = cuts.filter((cut) => cut < (row.top + row.bottom) / 2).length;
    if (now !== line) bands.push([]);
    line = now;
    bands.at(-1)!.push(row);
  }
  const dense = bands.length >= 3 && bands.length >= own.length * 0.3;
  const records = dense ? bands.flatMap((band) => toRecords(band, columnOf, columns.length, false)) : mergeWraps(own, columnOf, columns.length);
  const edges = edgesOf(own.flatMap(({ words }) => words), columnOf, columns.length);
  Object.assign(table, ends(records, edges, columnOf));
  for (const record of records) {
    const words = record.flatMap((row) => row.words);
    if (record.length === 1 && wide.has(record[0]!)) {
      const [from, to] = [columnOf(words[0]!), columnOf(words.at(-1)!)];
      if (to > from || words[0]!.right > columns[from]![1] + 2) {
        const end = Math.max(to, columns.filter(([left]) => left < words.at(-1)!.right).length - 1);
        table.merges.push({ row: table.rows.length, column: from, rows: 1, columns: end - from + 1 });
      }
      table.rows.push(columns.map((_, column) => (column === from ? textOf(words) : '')));
      table.spots.push(columns.map((_, column) => (column === from ? spotOf(words) : null)));
    } else {
      const cells = columns.map((_, column) => words.filter((word) => columnOf(word) === column));
      table.rows.push(cells.map((cell, column) => cellText(cell, edges[column]!)));
      table.spots.push(cells.map(spotOf));
    }
    table.heights.push(0);
  }
  return table;
}

/** 表格頂多幾百條線；比這還多的是工程圖或地圖，線條不拿來找表格，不然會算很久。 */
const MOST_LINES = 2000;

/** 找出一頁裡的表格，由上往下。`panels` 是側欄這類有底色的區塊，裡面和外面的字分開看。 */
export function findTables({ letters, across, down }: PageMarks, page: number, panels: readonly Area[] = []): PdfTable[] {
  const lines = { across, down };
  const amount = new Map<number, number>();
  for (const { angle, text } of letters) {
    const direction = directionOf(angle);
    if (direction !== null) amount.set(direction, (amount.get(direction) ?? 0) + text.trim().length);
  }
  const turn = [...amount].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const words = placeWords(letters, turn);
  const placed = turnLines(lines.across.length + lines.down.length > MOST_LINES ? { across: [], down: [] } : lines, turn);
  const groups = stack(connect(placed), words);
  const tables = groups.flatMap((group) => (group.down.length && group.across.length ? ruledTable(group, words, page) ?? [] : []));
  // 外框裡面還有表格時，用裡面的。
  const framed = tables.filter((table) => !tables.some((other) => other !== table && other.top >= table.top - 1 && other.bottom <= table.bottom + 1 && other.rows.length * other.columns.length > table.rows.length * table.columns.length));
  // 只有標題列每一格有底色時，看起來像單獨一列的表格；和下面的資料一起看才完整。
  const [lone, ruled] = [framed.filter(({ rows }) => rows.length === 1), framed.filter(({ rows }) => rows.length > 1)];
  const left = words.filter((word) => !ruled.some((table) => inside(word, table.columns[0]![0], table.columns.at(-1)![1], table.top, table.bottom)));
  // 有格線的表格把上下的文字分開。
  const breaks = ruled.map(({ top }) => top).sort((a, b) => a - b);
  const zones = new Map<number, Word[]>();
  for (const word of left) {
    const panel = turn === 0 ? panels.findIndex((each) => inside(word, each.left, each.right, each.top, each.bottom)) + 1 : 0;
    const zone = breaks.filter((top) => top < word.top).length * (panels.length + 1) + panel;
    zones.set(zone, [...(zones.get(zone) ?? []), word]);
  }
  if (isStacked(letters, turn)) return framed.map((table) => ({ ...table, turn }));
  const aligned = [...zones.values()].flatMap((zone) => flowParts(toRows(zone)).flatMap((rows) => alignedTables(rows, page, placed.across)));
  const alone = lone.filter((table) => !aligned.some((other) => other.top < table.bottom && other.bottom > table.top));
  return [...ruled, ...alone, ...aligned].sort((a, b) => a.top - b.top).map((table) => ({ ...table, turn }));
}

const sameText = (a: readonly string[] | undefined, b: readonly string[] | undefined) => a !== undefined && b !== undefined && a.join('\n').replace(/\s/g, '') === b.join('\n').replace(/\s/g, '');

/** 跨頁的表格接成一個，每一頁重複的標題列只留第一次。 */
export function joinTables(tables: readonly PdfTable[]): PdfTable[] {
  const joined: PdfTable[] = [];
  tables.forEach((table, index) => {
    const before = joined.at(-1);
    const firstOnPage = tables[index - 1]?.page !== table.page;
    const fits = before && firstOnPage && before.lastPage === table.page - 1 && before.columns.length === table.columns.length
      && before.columns.every(([left, right], column) => {
        const [from, to] = table.columns[column]!;
        return Math.min(right, to) - Math.max(left, from) > Math.min(right - left, to - from) * 0.5 - 1;
      });
    if (!fits) {
      joined.push({ ...table, rows: [...table.rows], spots: [...table.spots], heights: [...table.heights], merges: [...table.merges] });
      return;
    }
    let skip = 0;
    while (skip < 3 && skip < table.rows.length && sameText(before.rows[skip], table.rows[skip])) skip++;
    // 同一列剛好被切成兩頁：前一頁那一格已經寫滿，下一頁只剩後半段。
    const rest = table.rows[skip];
    const last = before.rows.at(-1)!;
    if (rest && rest.filter(Boolean).length <= Math.max(1, rest.length / 2) && rest.filter(Boolean).length < last.filter(Boolean).length
      && rest.every((text, column) => !text || (last[column] && (!isNumber(text) || /[-/]$/.test(last[column])) && (table.heads[skip]?.[column] ?? 0) > before.room[column]!))) {
      before.rows[before.rows.length - 1] = last.map((text, column) => (rest[column] ? joinLines(text, rest[column]) : text));
      skip++;
    }
    before.room = table.room;
    before.lastPage = table.page;
    const offset = before.rows.length - skip;
    before.rows.push(...table.rows.slice(skip));
    before.spots.push(...table.spots.slice(skip));
    before.heights.push(...table.heights.slice(skip));
    before.merges.push(...table.merges.filter(({ row }) => row >= skip).map((merge) => ({ ...merge, row: merge.row + offset })));
  });
  return joined;
}
