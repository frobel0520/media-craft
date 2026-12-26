/** 一處不同：前面那份的 `[from, to)` 換成後面那份的 `[start, end)`；其中一邊可以是空的。 */
export interface Change { from: number; to: number; start: number; end: number }

/** 差超過這麼多還沒對上，就改用比較短的一串字當定位點。 */
const MOST_STEPS = 1500;
/** 當定位點的一串有幾個字。越長越可靠，先用長的把文件切開，中間再仔細比。 */
const ANCHORS = [12, 5, 2];

/** 兩邊都只出現一次、而且一樣的一串字，照順序挑出最多個。 */
function anchorsOf(a: Int32Array, b: Int32Array, { from, to, start, end }: Change, length: number): Array<[number, number]> {
  const once = (list: Int32Array, first: number, last: number) => {
    const seen = new Map<number, number>();
    for (let at = first; at + length <= last; at++) {
      let hash = 7;
      for (let index = 0; index < length; index++) hash = Math.imul(hash ^ list[at + index]!, 0x01000193) ^ (hash >>> 15);
      seen.set(hash, seen.has(hash) ? -1 : at);
    }
    return seen;
  };
  const other = once(b, start, end);
  const pairs: Array<[number, number]> = [];
  for (const [hash, at] of once(a, from, to)) {
    const match = other.get(hash) ?? -1;
    if (at < 0 || match < 0) continue;
    let same = 0;
    while (same < length && a[at + same] === b[match + same]) same++;
    if (same === length) pairs.push([at, match]);
  }
  // 最長的遞增序列：`tails[n]` 是長度 n+1 的序列最後一個，越小越好接。
  const tails: number[] = [];
  const before = new Int32Array(pairs.length).fill(-1);
  pairs.forEach(([, match], index) => {
    let [low, high] = [0, tails.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]!]![1] < match) low = middle + 1;
      else high = middle;
    }
    if (low > 0) before[index] = tails[low - 1]!;
    tails[low] = index;
  });
  const chosen: Array<[number, number]> = [];
  for (let index = tails.at(-1) ?? -1; index >= 0; index = before[index]!) chosen.push(pairs[index]!);
  return chosen.reverse();
}

/** 最少的增減（Myers 的方法）；太多時放棄，回傳 null。 */
function fewest(a: Int32Array, b: Int32Array, { from, to, start, end }: Change): Change[] | null {
  const [rows, columns] = [to - from, end - start];
  const most = Math.min(MOST_STEPS, rows + columns);
  const middle = most + 1;
  const reach = new Int32Array(middle * 2 + 1);
  const history: Int32Array[] = [];
  for (let steps = 0; steps <= most; steps++) {
    history.push(reach.slice(middle - steps - 1, middle + steps + 2));
    for (let line = -steps; line <= steps; line += 2) {
      const down = line === -steps || (line !== steps && reach[middle + line - 1]! < reach[middle + line + 1]!);
      let x = down ? reach[middle + line + 1]! : reach[middle + line - 1]! + 1;
      let y = x - line;
      while (x < rows && y < columns && a[from + x] === b[start + y]) [x, y] = [x + 1, y + 1];
      reach[middle + line] = x;
      if (x >= rows && y >= columns) return walkBack(history, line, { from, to, start, end });
    }
  }
  return null;
}

/** 從終點沿著每一步的紀錄走回起點，把連著的增減合成一處。 */
function walkBack(history: readonly Int32Array[], line: number, { from, start }: Change): Change[] {
  const changes: Change[] = [];
  for (let steps = history.length - 1; steps > 0; steps--) {
    const at = (wanted: number) => history[steps]![wanted + steps + 1]!;
    const down = line === -steps || (line !== steps && at(line - 1) < at(line + 1));
    line += down ? 1 : -1;
    const [row, column] = [from + at(line), start + at(line) - line];
    const step = { from: row, to: down ? row : row + 1, start: column, end: down ? column + 1 : column };
    const next = changes.at(-1);
    if (next && next.from === step.to && next.start === step.end) [next.from, next.start] = [step.from, step.start];
    else changes.push(step);
  }
  return changes.reverse();
}

/** 找出兩串字哪裡不一樣，每個字先換成編號。文件很長、或幾乎整份重寫時也不會卡住。 */
export function diff(a: Int32Array, b: Int32Array): Change[] {
  const changes: Change[] = [];
  const compare = (range: Change, level: number) => {
    let { from, to, start, end } = range;
    while (from < to && start < end && a[from] === b[start]) [from, start] = [from + 1, start + 1];
    while (from < to && start < end && a[to - 1] === b[end - 1]) [to, end] = [to - 1, end - 1];
    if (from === to && start === end) return;
    const left = { from, to, start, end };
    if (from === to || start === end) {
      changes.push(left);
      return;
    }
    const short = level > 0 ? fewest(a, b, left) : null;
    if (short) {
      changes.push(...short);
      return;
    }
    if (level === ANCHORS.length) {
      changes.push(left);
      return;
    }
    for (const [at, match] of anchorsOf(a, b, left, ANCHORS[level]!)) {
      if (at < from || match < start) continue;
      compare({ from, to: at, start, end: match }, level + 1);
      [from, start] = [at, match];
      while (from < to && start < end && a[from] === b[start]) [from, start] = [from + 1, start + 1];
    }
    compare({ from, to, start, end }, level + 1);
  };
  compare({ from: 0, to: a.length, start: 0, end: b.length }, 0);
  return changes;
}
