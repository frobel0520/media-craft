import type { Area } from './page-marks';

/** 頁面上的一塊：一行字、一張圖或一個表格。`text` 是假的代表圖或表格。 */
export interface Box extends Area { text: boolean; size: number }
/** 左右並排的其中一塊；`panel` 是整塊的底色範圍。 */
export interface LayoutCell<T> { parts: Array<LayoutPart<T>>; bounds: Area; panel: Area | null }
/** 由上往下讀的內容，或左右並排的幾塊。 */
export type LayoutPart<T> = { items: T[] } | { cells: Array<LayoutCell<T>> };

const height = ({ top, bottom }: Area) => bottom - top;
const boundsOf = (boxes: readonly Area[]): Area => ({ left: Math.min(...boxes.map(({ left }) => left)), right: Math.max(...boxes.map(({ right }) => right)), top: Math.min(...boxes.map(({ top }) => top)), bottom: Math.max(...boxes.map(({ bottom }) => bottom)) });
const MOST_BOXES = 1500;

/** 同一行的字算一列，回傳每一列的底線在哪裡。 */
function basesOf(boxes: readonly Box[]): number[] {
  const bases: number[] = [];
  for (const { bottom, size } of boxes.filter(({ text }) => text).sort((a, b) => a.bottom - b.bottom)) if (bottom - (bases.at(-1) ?? -Infinity) > size * 0.3) bases.push(bottom);
  return bases;
}

/** 這一邊在另一邊的上面或下面多出來、又隔開一段的內容，不算並排。 */
function trim<T extends Box>(side: readonly T[], other: Area): T[] {
  const sorted = [...side].sort((a, b) => a.top - b.top);
  let [from, to] = [0, sorted.length];
  let reach = -Infinity;
  for (let at = 0; at < sorted.length; at++) {
    const box = sorted[at]!;
    if (at > from && box.top - reach > box.size * 0.75) {
      if (reach <= other.top) from = at;
      else if (box.top >= other.bottom) {
        to = at;
        break;
      }
    }
    reach = Math.max(reach, box.bottom);
  }
  return sorted.slice(from, to);
}

/** 左右兩邊各自獨立：行的高度對不上，或其中一邊是圖。兩邊對得上的用定位點或表格就好。 */
function isBeside(left: readonly Box[], right: readonly Box[]): boolean {
  const [a, b] = [boundsOf(left), boundsOf(right)];
  if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) < Math.min(height(a), height(b)) * 0.5) return false;
  const [one, two] = [basesOf(left), basesOf(right)];
  const isTall = (each: Box) => !each.text && height(each) > each.size * 3.5;
  const [tallLeft, tallRight] = [left.some(isTall), right.some(isTall)];
  if (tallLeft && tallRight) return true;
  if (tallLeft || tallRight) return (tallLeft ? two : one).length >= 2;
  const size = Math.max(...[...left, ...right].map((each) => each.size));
  const [few, many] = one.length < two.length ? [one, two] : [two, one];
  return few.length > 0 && many.length >= 2 && few.filter((base) => many.some((each) => Math.abs(each - base) < size * 0.12)).length < few.length * 0.6;
}

/** 報紙、論文那種左右一樣寬、都寫得滿滿的兩欄：讀完一欄再讀下一欄，不是並排。 */
export function isColumned(boxes: readonly Box[]): boolean {
  const groups: Box[][] = [];
  for (const box of boxes.filter((each) => each.text && each.right - each.left > each.size * 12).sort((a, b) => a.left - b.left)) {
    if (box.left - (groups.at(-1)?.[0]!.left ?? -Infinity) < 3) groups.at(-1)!.push(box);
    else groups.push([box]);
  }
  const columns = groups.flatMap((group) => {
    const width = Math.max(...group.map(({ left, right }) => right - left));
    // 橫跨兩欄的標題和左欄從同樣的地方開始。
    const usual = [...group].map(({ left, right }) => right - left).sort((a, b) => a - b)[Math.floor(group.length * 0.7)]!;
    const full = group.filter(({ left, right }) => Math.abs(right - left - usual) < 4);
    return full.length >= 6 && full.length >= group.length * 0.5 && usual > width * 0.4 ? [{ ...boundsOf(full), width: usual }] : [];
  });
  return columns.some((one, index) => columns.slice(index + 1).some((other) => other.left > one.right && Math.abs(one.width - other.width) < one.width * 0.12 && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 0));
}

/** 找出左右並排的地方，例如信頭左邊是公司、右邊是單號，或圖片旁邊的說明。 */
export function arrange<T extends Box>(boxes: readonly T[], panels: readonly Area[], depth = 0): Array<LayoutPart<T>> {
  if (!boxes.length) return [];
  for (const panel of depth === 0 ? panels : []) {
    const middle = (box: Box) => [(box.left + box.right) / 2, (box.top + box.bottom) / 2] as const;
    const inside = boxes.filter((box) => middle(box)[0] >= panel.left && middle(box)[0] <= panel.right && middle(box)[1] >= panel.top && middle(box)[1] <= panel.bottom);
    const rest = boxes.filter((box) => !inside.includes(box));
    const beside = rest.filter((box) => middle(box)[1] >= panel.top && middle(box)[1] <= panel.bottom);
    if (!inside.length || !beside.length) continue;
    const own: LayoutCell<T> = { parts: arrange(inside, [], depth + 1), bounds: panel, panel };
    const sides = [beside.filter((box) => middle(box)[0] < panel.left), beside.filter((box) => middle(box)[0] > panel.right)].map((side): Array<LayoutCell<T>> => (side.length ? [{ parts: arrange(side, [], depth + 1), bounds: boundsOf(side), panel: null }] : []));
    return [...arrange(rest.filter((box) => middle(box)[1] < panel.top), [], depth + 1), { cells: [...sides[0]!, own, ...sides[1]!] }, ...arrange(rest.filter((box) => middle(box)[1] > panel.bottom), [], depth + 1)];
  }
  if (boxes.length < 3 && boxes.every(({ text }) => text) || boxes.length > MOST_BOXES || depth > 2) return [{ items: [...boxes] }];
  const sorted = [...boxes].sort((a, b) => a.top - b.top);
  const usual = [...boxes].map(({ size }) => size).sort((a, b) => a - b)[boxes.length >> 1]!;
  let best: { left: T[]; right: T[]; count: number; gap: number } | null = null;
  for (const edge of new Set(boxes.map(({ right }) => Math.round(right)))) {
    let [left, right]: [T[], T[]] = [[], []];
    const close = () => {
      if (left.length && right.length) {
        const [a, b] = [trim(left, boundsOf(right)), trim(right, boundsOf(left))];
        const count = a.length + b.length;
        const gap = a.length && b.length ? boundsOf(b).left - boundsOf(a).right : 0;
        if (a.length && b.length && (!best || count > best.count || (count === best.count && gap > best.gap)) && isBeside(a, b)) best = { left: a, right: b, count, gap };
      }
      [left, right] = [[], []];
    };
    for (const box of sorted) {
      if (box.right <= edge + 0.5) left.push(box);
      else if (box.left >= edge + usual * 1.5) right.push(box);
      else close();
    }
    close();
  }
  if (!best) return [{ items: [...boxes] }];
  const { left, right } = best as { left: T[]; right: T[] };
  const own = new Set([...left, ...right]);
  const { top, bottom } = boundsOf([...own]);
  const rest = boxes.filter((box) => !own.has(box));
  const cells = [left, right].map((side): LayoutCell<T> => ({ parts: arrange(side, [], depth + 1), bounds: boundsOf(side), panel: null }));
  return [...arrange(rest.filter((box) => (box.top + box.bottom) / 2 < (top + bottom) / 2), [], depth + 1), { cells }, ...arrange(rest.filter((box) => (box.top + box.bottom) / 2 >= (top + bottom) / 2), [], depth + 1)];
}
