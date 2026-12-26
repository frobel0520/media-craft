import type { Box, Size } from './crop-box';

export interface Pixels extends Size { data: Uint8ClampedArray }
/** 新的一頁比舊的往右、往下移了多少。 */
export type Shift = readonly [number, number];

/** 顏色差這麼多才算不同；字的邊緣差半個像素時，深淺會有一點不一樣。 */
const TOLERANCE = 48;
/** 把不同的像素聚成一塊一塊的格子大小，以及隔多遠還算同一塊。 */
const CELL = 8;
const REACH = 2;
/** 少於這麼多像素的是雜點。 */
const SPECK = 6;
const MOST_REGIONS = 40;
const PAPER = 246;

/** 深淺，以及偏紅、偏藍多少。分開看才不會把紅字當成黑字的邊緣。 */
function shade({ data }: Pixels, at: number, part: number): number {
  const green = data[at + 1]!;
  return part === 0 ? green : data[at + (part === 1 ? 0 : 2)]! - green;
}

/** 某個位置附近的最深與最淺。 */
function rangeAround(image: Pixels, x: number, y: number, reach: number, part: number): [number, number] {
  let [low, high] = [Infinity, -Infinity];
  for (let row = y - reach; row <= y + reach; row++) {
    for (let column = x - reach; column <= x + reach; column++) {
      const inside = row >= 0 && row < image.height && column >= 0 && column < image.width;
      const value = inside ? shade(image, (row * image.width + column) * 4, part) : part ? 0 : 255;
      if (value < low) low = value;
      if (value > high) high = value;
    }
  }
  return [low, high];
}

const isStill = ([across, down]: Shift) => Math.abs(across) < 0.05 && Math.abs(down) < 0.05;

/** 這個像素在另一頁移動過後的位置附近，找不到一樣的顏色。 */
function differs(from: Pixels, to: Pixels, x: number, y: number, shifts: readonly Shift[]): boolean {
  const at = (y * from.width + x) * 4;
  return shifts.every((shift) => {
    const still = isStill(shift);
    const [column, row] = [x + Math.round(shift[0]), y + Math.round(shift[1])];
    for (let part = 0; part < 3; part++) {
      const value = shade(from, at, part);
      const [low, high] = rangeAround(to, column, row, still ? 1 : 2, part);
      if (value >= low - TOLERANCE && value <= high + TOLERANCE) continue;
      if (still) return true;
      // 細線移動不到一個像素，深淺就會差很多；本來就是一整片的顏色才不會。
      const [darkest, lightest] = rangeAround(from, x, y, 1, part);
      const allowed = Math.max(TOLERANCE, (lightest - darkest) * 0.6);
      if (value < low - allowed || value > high + allowed) return true;
    }
    return false;
  });
}

const touches = (a: Box, b: Box) => a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
function merge(boxes: readonly Box[]): Box {
  const [x, y] = [Math.min(...boxes.map((box) => box.x)), Math.min(...boxes.map((box) => box.y))];
  return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
}

const shiftOf = ([a, b]: readonly [Box, Box]): Shift => [b.x - a.x, b.y - a.y];

/** 每一列像素附近的字往哪裡移。表格的線會跟著那一格的字，每一格移的距離可能都不一樣。 */
function shiftsByRow(words: ReadonlyArray<readonly [Box, Box]>, height: number): Shift[][] {
  const rows: Array<Map<string, Shift>> = [];
  for (const pair of words) {
    const [{ y, height: tall }] = pair;
    const shift = shiftOf(pair);
    const key = shift.map(Math.round).join();
    for (let row = Math.max(0, Math.floor(y - tall * 2)); row < Math.min(height, y + tall * 3); row++) {
      const found = rows[row] ??= new Map<string, Shift>();
      if (found.size < 10 && !found.has(key)) found.set(key, shift);
    }
  }
  return rows.map((found) => [...found.values()]);
}

/** 只在 `from` 有、在 `to` 找不到的地方。`hidden` 裡的不看；`words` 是同一個字在兩頁的位置，字照自己移動的距離找。 */
function regionsOf(from: Pixels, to: Pixels, shifts: readonly Shift[], hidden: readonly Box[], words: ReadonlyArray<readonly [Box, Box]>): Box[] {
  const { width, height, data } = from;
  /** 0 是沒有字，-1 不看，其他是第幾個字（從 1 起算）。 */
  const owner = new Int32Array(width * height);
  const cover = (box: Box, value: number) => {
    const [left, right] = [Math.max(0, Math.floor(box.x)), Math.min(width, Math.ceil(box.x + box.width))];
    for (let y = Math.max(0, Math.floor(box.y)); y < Math.min(height, Math.ceil(box.y + box.height)); y++) if (right > left) owner.fill(value, y * width + left, y * width + right);
  };
  words.forEach(([box], index) => {
    const around = box.height * 0.2;
    cover({ x: box.x - around, y: box.y - around, width: box.width + around * 2, height: box.height + around * 2 }, index + 1);
  });
  for (const box of hidden) cover(box, -1);
  const nearRow = shiftsByRow(words, height);
  /** 量到的字寬不一定準，前後兩個字的距離也算；不是字的，跟著上下幾行的字走。 */
  const shiftsAt = (word: number, y: number): readonly Shift[] => (word
    ? [...[words[word - 1], words[word - 2], words[word]].flatMap((pair) => (pair ? [shiftOf(pair)] : [])), ...shifts]
    : [...shifts, ...nearRow[y] ?? []]);
  const columns = Math.ceil(width / CELL);
  const cells = new Map<number, { count: number; box: Box }>();
  const [across, down] = [Math.round(shifts[0]![0]), Math.round(shifts[0]![1])];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      // 白色是紙，沒有東西；另一頁在這裡多了什麼，由那一頁自己標。
      if (owner[at] === -1 || (data[at * 4]! > PAPER && data[at * 4 + 1]! > PAPER && data[at * 4 + 2]! > PAPER)) continue;
      // 大部分的像素完全一樣，先用最快的方法跳過。
      const [column, row] = [x + across, y + down];
      if (column >= 0 && column < to.width && row >= 0 && row < to.height) {
        const other = (row * to.width + column) * 4;
        if (data[at * 4] === to.data[other] && data[at * 4 + 1] === to.data[other + 1] && data[at * 4 + 2] === to.data[other + 2]) continue;
      }
      if (!differs(from, to, x, y, shiftsAt(owner[at]!, y))) continue;
      const key = Math.floor(y / CELL) * columns + Math.floor(x / CELL);
      const cell = cells.get(key);
      if (!cell) cells.set(key, { count: 1, box: { x, y, width: 1, height: 1 } });
      else [cell.count, cell.box] = [cell.count + 1, merge([cell.box, { x, y, width: 1, height: 1 }])];
    }
  }
  const regions: Box[] = [];
  const seen = new Set<number>();
  for (const start of cells.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const group: number[] = [start];
    for (let index = 0; index < group.length; index++) {
      const [row, column] = [Math.floor(group[index]! / columns), group[index]! % columns];
      for (let y = row - REACH; y <= row + REACH; y++) {
        for (let x = Math.max(0, column - REACH); x <= Math.min(columns - 1, column + REACH); x++) {
          const key = y * columns + x;
          if (cells.has(key) && !seen.has(key)) {
            seen.add(key);
            group.push(key);
          }
        }
      }
    }
    const members = group.map((key) => cells.get(key)!);
    if (members.reduce((sum, { count }) => sum + count, 0) >= SPECK) regions.push(merge(members.map(({ box }) => box)));
  }
  return tidy(regions);
}

/** 疊在一起的合成一塊；太零碎時只框一個大的。 */
function tidy(regions: readonly Box[]): Box[] {
  const kept: Box[] = [];
  for (let next of regions) {
    for (let index = kept.length - 1; index >= 0; index--) {
      if (!touches(kept[index]!, next)) continue;
      next = merge([next, kept[index]!]);
      kept.splice(index, 1);
      index = kept.length;
    }
    kept.push(next);
  }
  return kept.length > MOST_REGIONS ? [merge(kept)] : kept;
}

/** 兩頁畫面上不同的地方，單位都是像素。`words` 是同一個字在兩頁的位置。 */
export function compareLooks(
  old: Pixels, fresh: Pixels, words: ReadonlyArray<readonly [Box, Box]>, hidden: { old: readonly Box[]; new: readonly Box[] },
): { old: Box[]; new: Box[] } {
  const shifts = shiftsBetween(words);
  return {
    old: regionsOf(old, fresh, shifts, hidden.old, words),
    new: regionsOf(fresh, old, shifts.map(([across, down]): Shift => [-across, -down]), hidden.new, words.map(([a, b]) => [b, a] as const)),
  };
}

/** 一樣的字大多往哪裡移，最常見的放第一個；圖片與線條會跟著附近的字走，前後的段落可能移得不一樣多。 */
export function shiftsBetween(words: ReadonlyArray<readonly [Box, Box]>): Shift[] {
  const groups = new Map<string, Shift[]>();
  for (const shift of words.map(shiftOf)) {
    const key = shift.map(Math.round).join();
    groups.set(key, [...(groups.get(key) ?? []), shift]);
  }
  const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;
  const usual = [...groups.values()].filter((group) => group.length >= Math.max(4, words.length * 0.04)).sort((a, b) => b.length - a.length).slice(0, 4)
    .map((group): Shift => [middle(group.map(([x]) => x)), middle(group.map(([, y]) => y))]);
  // 頁首、浮水印這類固定的東西不會跟著移動。
  return usual.some(isStill) ? usual : [...usual, [0, 0]];
}
