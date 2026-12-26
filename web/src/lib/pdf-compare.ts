import type { Box, Size } from './crop-box';
import { clean, marginKey, spaceBetween, WIDE, type PageText, type TextLine, type TextPiece } from './pdf-text';
import { diff, type Change } from './text-diff';

export interface ComparePage {
  pieces: readonly TextPiece[];
  text: PageText;
  size: Size;
}

/** 頁面上標起來的一塊；`caret` 是只有一條線，表示另一份在這裡多了東西。 */
export interface PageMark { page: number; box: Box; caret?: boolean }

export interface Difference {
  /** `look`：文字以外的不同，例如圖片、線條與顏色。 */
  kind: 'changed' | 'added' | 'removed' | 'moved' | 'look';
  before: string;
  after: string;
  /** 前後各幾個沒有改的字，看得出是在哪一句。 */
  lead: string;
  tail: string;
  old: PageMark[];
  new: PageMark[];
  /** 頁首或頁尾：同樣的不同出現在幾頁。 */
  repeats?: number;
  /** 多出來或少掉一整頁，而且頁面上沒有內文。 */
  whole?: boolean;
}

/** 左右對照的一組頁面；另一份沒有對應的頁面時是 null。 */
export interface PagePair { old: number | null; new: number | null }

/** 每個字的寬度，只看比例。 */
export type Measure = (letter: string, family?: string) => number;
const roughly: Measure = (letter) => (WIDE.test(letter) ? 2 : 1);

/** 和前一個字之間：連著、空格、換行、隔開一段。 */
type Gap = 0 | 1 | 2 | 3;
/** 比對的單位：中文一個字，英文一個單字，數字一整個。 */
interface Word {
  text: string;
  page: number;
  box: Box;
  gap: Gap;
  /** 直書，或轉了 90 度的字。 */
  down: boolean;
}

const union = (a: Box, b: Box): Box => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};

/** 沿著書寫方向，從 `start` 到 `end` 佔頁面的哪一塊。 */
function boxAlong({ x, y, size, angle }: TextPiece, start: number, end: number): Box {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  const corner = (along: number, up: number): Box => ({ x: x + cos * along + sin * up, y: y + sin * along - cos * up, width: 0, height: 0 });
  return union(union(corner(start, size * 0.88), corner(end, size * 0.88)), union(corner(start, size * -0.2), corner(end, size * -0.2)));
}

/** 檔案裡接在一起的兩段文字，畫面上隔多遠。 */
function gapBetween(before: TextPiece, after: TextPiece): Gap {
  if (Math.abs(before.angle - after.angle) > 3) return 2;
  const [cos, sin] = [Math.cos((before.angle * Math.PI) / 180), Math.sin((before.angle * Math.PI) / 180)];
  const [across, down] = [after.x - before.x, after.y - before.y];
  const size = Math.min(before.size, after.size);
  const gap = across * cos + down * sin - before.width;
  if (Math.abs(down * cos - across * sin) > size * 0.6 || gap < -size * 0.5) return 2;
  // 同一行隔得很遠，是表格的另一格。
  if (gap > size * 1.5) return 3;
  return /\s$/.test(before.text) || /^\s/.test(after.text) || spaceBetween(before.text, after.text, gap, size) ? 1 : 0;
}

const LETTER = /[\p{L}\p{M}\p{N}_]/u;

/** 依版面的順序，或檔案裡的順序，把整份文件切成一個一個字。 */
function wordsOf(pages: readonly ComparePage[], order: 'layout' | 'file', skipped: ReadonlySet<TextLine>, measure: Measure): Word[] {
  const words: Word[] = [];
  pages.forEach(({ pieces, text: { lines } }, page) => {
    const shown = lines.filter((line) => !skipped.has(line));
    const firsts = new Map(shown.map((line): [number, Gap] => [line.from[0]!, line.apart ? 3 : 2]));
    const sequence = shown.flatMap(({ from }) => from);
    if (order === 'file') sequence.sort((a, b) => a - b);
    let before: TextPiece | null = null;
    for (const index of sequence) {
      const piece = pieces[index]!;
      let gap: Gap = before ? gapBetween(before, piece) : 3;
      if (order === 'layout' || gap === 2) gap = firsts.get(index) ?? gap;
      before = piece;
      const letters = Array.from(clean(piece.text).trimEnd());
      const widths = letters.map((letter) => measure(letter, piece.family));
      const scale = piece.width / (widths.reduce((sum, width) => sum + width, 0) || 1);
      let along = 0;
      letters.forEach((letter, at) => {
        const start = along;
        along += widths[at]! * scale;
        if (/\s/.test(letter)) {
          gap = Math.max(gap, 1) as Gap;
          return;
        }
        const box = boxAlong(piece, start, along);
        const last = words.at(-1);
        const next = letters[at + 1] ?? '';
        const joins = gap === 0 && last && LETTER.test(last.text) && !WIDE.test(last.text) && !WIDE.test(letter)
          && (LETTER.test(letter) || (/[.,]/.test(letter) && /\d$/.test(last.text) && /\d/.test(next)) || (/['’]/.test(letter) && LETTER.test(next)));
        if (joins) {
          last.text += letter;
          last.box = union(last.box, box);
        } else words.push({ text: letter, page, box, gap, down: Math.abs(Math.sin((piece.angle * Math.PI) / 180)) > 0.7 });
        gap = 0;
      });
    }
  });
  return words;
}

const lengthOf = (words: readonly Word[], from: number, to: number) => {
  let sum = 0;
  for (let index = from; index < to; index++) sum += words[index]!.text.length;
  return sum;
};
/** 拿掉空格與換行時斷字的連字號，剩下的字一樣就不算有改。 */
const bare = (words: readonly Word[], from: number, to: number) => words.slice(from, to)
  .map(({ text }, index) => (/^[-\u00ad\u2010]$/.test(text) && (words[from + index + 1]?.gap ?? 0) >= 2 ? '' : text)).join('');
const phrase = (words: readonly Word[], from: number, to: number) => words.slice(Math.max(0, from), Math.max(0, to))
  .map(({ text, gap }, index, all) => (index && (gap === 1 || (gap > 1 && !WIDE.test(text) && !WIDE.test(all[index - 1]!.text))) ? ` ${text}` : text)).join('');

/** 這個字前面是不是一句或一段的開頭，數字越大越像。 */
function edgeAt(words: readonly Word[], index: number): number {
  const [before, after] = [words[index - 1], words[index]];
  if (!before || !after || after.gap === 3) return 3;
  const ends = /[。！？；.!?;]$/.test(before.text);
  if (ends) return after.gap === 2 ? 3 : 2;
  return after.gap > 0 || /[，、：,:]$/.test(before.text) ? 1 : 0;
}

/** 剛好一樣的幾個字夾在兩處不同中間，合起來比較好讀。 */
const SHORT_MATCH = 6;

/** 把算出來的增減整理成人看得懂的樣子。 */
function tidy(found: readonly Change[], a: readonly Word[], b: readonly Word[]): Change[] {
  const changes = found.map((change) => ({ ...change }));
  // 「甲乙甲」多了「乙甲」還是「甲乙」都對，選從句子開頭算起的那種。
  changes.forEach((change, index) => {
    const added = change.from === change.to;
    if (!added && change.start !== change.end) return;
    const words = added ? b : a;
    const [low, high] = added ? [change.start, change.end] : [change.from, change.to];
    const [last, next] = [changes[index - 1], changes[index + 1]];
    const room = [
      Math.min(change.from - (last?.to ?? 0), change.start - (last?.end ?? 0)),
      Math.min((next?.from ?? a.length) - change.to, (next?.start ?? b.length) - change.end),
    ] as const;
    let best = { by: 0, score: edgeAt(words, low) + edgeAt(words, high) };
    for (const way of [-1, 1]) {
      for (let by = way; Math.abs(by) <= room[way < 0 ? 0 : 1]; by += way) {
        const [one, other] = way < 0 ? [low + by, high + by] : [low + by - 1, high + by - 1];
        if (words[one]!.text !== words[other]!.text) break;
        const score = edgeAt(words, low + by) + edgeAt(words, high + by);
        if (score > best.score) best = { by, score };
      }
    }
    for (const key of ['from', 'to', 'start', 'end'] as const) change[key] += best.by;
  });
  const amount = ({ from, to, start, end }: Change) => Math.max(lengthOf(a, from, to), lengthOf(b, start, end));
  let merged = changes;
  for (let count = -1; count !== merged.length;) {
    count = merged.length;
    const next: Change[] = [];
    for (const change of merged) {
      const last = next.at(-1);
      if (last && lengthOf(a, last.to, change.from) <= Math.min(SHORT_MATCH, amount(last), amount(change))) [last.to, last.end] = [change.to, change.end];
      else next.push({ ...change });
    }
    merged = next;
  }
  return merged.filter(({ from, to, start, end }) => bare(a, from, to) !== bare(b, start, end));
}

/** 同一行連著的字合成一塊。 */
function marksOf(words: readonly Word[], from: number, to: number): PageMark[] {
  const marks: PageMark[] = [];
  for (let index = from; index < to; index++) {
    const { page, box, gap } = words[index]!;
    const last = marks.at(-1);
    if (last && index > from && gap < 2) last.box = union(last.box, box);
    else marks.push({ page, box });
  }
  return marks;
}

/** 另一份多出來的字，在這一份的哪兩個字中間。 */
function caretAt(words: readonly Word[], index: number, newLine: boolean): PageMark[] {
  const [before, after] = [words[index - 1], words[index]];
  const word = after && (newLine || !before) ? after : before;
  if (!word) return [];
  const { x, y, width, height } = word.box;
  const thin = Math.max(1, Math.min(width, height) * 0.12);
  const past = word === before;
  return [{ page: word.page, caret: true, box: word.down ? { x, y: past ? y + height : y - thin, width, height: thin } : { x: past ? x + width : x - thin, y, width: thin, height } }];
}

const CONTEXT = 10;

/** 換了地方、但一個字都沒變的一段；`from` 到 `to` 是原本的位置，`start` 到 `end` 是新的。 */
type Move = Change;

/** 搬移至少要連著這麼多個字都一樣；英文字比較長，可以少一點。 */
const isLong = (words: readonly Word[], from: number, to: number) => to - from >= 10 || (to - from >= 5 && lengthOf(words, from, to) >= 30);
const SEED = 5;

/**
 * 在刪掉的字和新增的字裡，找出其實只是換了地方的。
 * 表格的一格被分頁切成兩半時，檔案裡的順序也會變，同樣算搬移。
 */
function findMoves(changes: readonly Change[], a: readonly Word[], b: readonly Word[]): Move[] {
  const seedAt = (words: readonly Word[], at: number) => words.slice(at, at + SEED).map(({ text }) => text).join('\n');
  const added = new Map<string, Array<{ at: number; end: number }>>();
  for (const { start, end } of changes) {
    for (let at = start; at + SEED <= end; at++) {
      const seed = seedAt(b, at);
      const places = added.get(seed);
      if (!places) added.set(seed, [{ at, end }]);
      else if (places.length < 20) places.push({ at, end });
    }
  }
  const moves: Move[] = [];
  const taken = new Set<number>();
  for (const { from, to } of changes) {
    for (let at = from; at + SEED <= to;) {
      let best: Move | null = null;
      for (const place of added.get(seedAt(a, at)) ?? []) {
        let length = 0;
        while (at + length < to && place.at + length < place.end && !taken.has(place.at + length) && a[at + length]!.text === b[place.at + length]!.text) length++;
        if (length > (best ? best.to - best.from : 0)) best = { from: at, to: at + length, start: place.at, end: place.at + length };
      }
      if (!best || !isLong(a, best.from, best.to)) {
        at++;
        continue;
      }
      moves.push(best);
      for (let index = best.start; index < best.end; index++) taken.add(index);
      at = best.to;
    }
  }
  return moves;
}

/** 前後各取幾個沒有改的字，不跨到另一段。 */
function contextOf(words: readonly Word[], from: number, to: number): Pick<Difference, 'lead' | 'tail'> {
  let [first, last, letters] = [from, to, 0];
  while (first > 0 && letters < CONTEXT && (first === from ? words[from]?.gap !== 3 : words[first]!.gap < 3)) letters += words[--first]!.text.length;
  letters = 0;
  while (last < words.length && letters < CONTEXT && words[last]!.gap < 3) letters += words[last++]!.text.length;
  return { lead: phrase(words, first, from), tail: phrase(words, to, last) };
}

/** 把整理好的不同變成要顯示的樣子，順序和文件一樣。 */
function describeAll(changes: readonly Change[], a: readonly Word[], b: readonly Word[]): Difference[] {
  const moves = findMoves(changes, a, b);
  const [movedOld, movedNew] = [new Set<number>(), new Set<number>()];
  for (const { from, start, end } of moves) for (let step = 0; step < end - start; step++) [movedOld.add(from + step), movedNew.add(start + step)];
  /** 一段裡扣掉搬走的，剩下連著的幾小段。 */
  const rest = (from: number, to: number, moved: ReadonlySet<number>) => {
    const parts: Array<[number, number]> = [];
    for (let at = from; at < to; at++) {
      if (moved.has(at)) continue;
      const last = parts.at(-1);
      if (last?.[1] === at) last[1]++;
      else parts.push([at, at + 1]);
    }
    return parts;
  };
  const found: Array<{ at: number; difference: Difference }> = [];
  for (const { from, to, start, end } of changes) {
    const [gone, fresh] = [rest(from, to, movedOld), rest(start, end, movedNew)];
    const text = (words: readonly Word[], parts: typeof gone) => parts.map(([one, other]) => phrase(words, one, other)).join('…');
    const [before, after] = [text(a, gone), text(b, fresh)];
    if (gone.map((part) => bare(a, ...part)).join('') === fresh.map((part) => bare(b, ...part)).join('')) continue;
    found.push({ at: start, difference: {
      kind: !before ? 'added' : !after ? 'removed' : 'changed', before, after, ...contextOf(a, from, to),
      old: before ? gone.flatMap((part) => marksOf(a, ...part)) : caretAt(a, from, (b[start]?.gap ?? 0) >= 2),
      new: after ? fresh.flatMap((part) => marksOf(b, ...part)) : caretAt(b, start, (a[from]?.gap ?? 0) >= 2),
    } });
  }
  for (const { from, to, start, end } of moves) {
    const text = phrase(b, start, end);
    found.push({ at: start, difference: { kind: 'moved', before: text, after: text, lead: '', tail: '', old: marksOf(a, from, to), new: marksOf(b, start, end) } });
  }
  return found.sort((one, other) => one.at - other.at).map(({ difference }) => difference);
}

type Group = Array<{ page: number; line: TextLine }>;

/** 頁首與頁尾另外比：文字往後推一頁時，它們會夾在不同的地方，而且頁碼本來就會變。 */
function marginsOf(pages: readonly ComparePage[]): Map<string, Group> {
  const byKey = new Map<string, Group>();
  pages.forEach(({ text: { lines, height } }, page) => {
    for (const line of lines) {
      const key = marginKey(line, height);
      if (key !== null) byKey.set(key, [...(byKey.get(key) ?? []), { page, line }]);
    }
  });
  return byKey;
}

/** 頭尾一樣的字放到前後文，只留下有改的地方。 */
function onlyChanged(before: string, after: string): Pick<Difference, 'before' | 'after' | 'lead' | 'tail'> {
  const [a, b] = [before, after].map((text) => text.match(/\d[\d.,]*|[A-Za-z]+|\s+|[^]/gu)?.map((part) => (part.trim() ? part : ' ')) ?? []) as [string[], string[]];
  let [head, end] = [0, 0];
  const least = Math.min(a.length, b.length);
  while (head < least && a[head] === b[head]) head++;
  while (end < least - head && a.at(-1 - end) === b.at(-1 - end)) end++;
  const part = (list: string[], from: number, to: number) => list.slice(from, to).join('');
  return { before: part(a, head, a.length - end), after: part(b, head, b.length - end), lead: part(a, 0, head), tail: part(a, a.length - end, a.length) };
}

/** 同一種頁首，數字有沒有改；每頁都不同的是頁碼，和總頁數一樣的也不算。 */
function numbersChanged(before: Group, after: Group, oldCount: number, newCount: number): boolean {
  const numbers = (group: Group) => group.map(({ line }) => line.text.match(/\d+/g) ?? []);
  const [a, b] = [numbers(before), numbers(after)];
  return a[0]!.some((value, slot) => {
    const other = b[0]![slot];
    const steady = (list: string[][]) => list.every((each) => each[slot] === list[0]![slot]);
    if (other === undefined || value === other || !steady(a) || !steady(b)) return false;
    // 只有一頁時看不出是不是頁碼。
    return a.length > 1 && b.length > 1 && !(Number(value) === oldCount && Number(other) === newCount);
  });
}

function compareMargins(oldPages: readonly ComparePage[], newPages: readonly ComparePage[]): { skipped: Set<TextLine>; found: Difference[] } {
  const [before, after] = [marginsOf(oldPages), marginsOf(newPages)];
  const often = (group: Group | undefined, count: number) => {
    const pages = new Set(group?.map(({ page }) => page)).size;
    return pages >= 2 && pages >= count * 0.4;
  };
  const keys = [...new Set([...before.keys(), ...after.keys()])].filter((key) => often(before.get(key), oldPages.length) || often(after.get(key), newPages.length));
  const skipped = new Set(keys.flatMap((key) => [...(before.get(key) ?? []), ...(after.get(key) ?? [])]).map(({ line }) => line));
  const mark = (group: Group, pages: readonly ComparePage[]): PageMark[] => group.map(({ page, line }) => ({
    page, box: line.from.map((index) => pages[page]!.pieces[index]!).map((piece) => boxAlong(piece, 0, piece.width)).reduce(union),
  }));
  const make = (old: Group, fresh: Group): Difference => ({
    kind: !old.length ? 'added' : !fresh.length ? 'removed' : 'changed', ...onlyChanged(old[0]?.line.text ?? '', fresh[0]?.line.text ?? ''),
    old: mark(old, oldPages), new: mark(fresh, newPages), repeats: Math.max(old.length, fresh.length),
  });
  const found: Difference[] = [];
  const gone: Group[] = [];
  const fresh: Group[] = [];
  for (const key of keys) {
    const [one, other] = [before.get(key), after.get(key)];
    if (one && other) {
      if (numbersChanged(one, other, oldPages.length, newPages.length)) found.push(make(one, other));
    } else if (one) gone.push(one);
    else fresh.push(other!);
  }
  for (const one of gone) {
    const same = fresh.findIndex(([first]) => first!.line.text === one[0]!.line.text);
    const at = same >= 0 ? same : fresh.findIndex(([first]) => Math.abs(first!.line.top - one[0]!.line.top) < one[0]!.line.size * 1.5);
    const other = at < 0 ? [] : fresh.splice(at, 1)[0]!;
    // 只差一點位置的同一行字，不算改過。
    if (other[0]?.line.text !== one[0]!.line.text) found.push(make(one, other));
  }
  return { skipped, found: [...found, ...fresh.map((other) => make([], other))] };
}

/** 兩頁之間，一樣的字往哪裡移了多少。 */
export interface PageMatch {
  /** 一樣的字所在的位置，前面是舊的，後面是新的。 */
  words: Array<[Box, Box]>;
}

export interface Comparison {
  differences: Difference[];
  pairs: PagePair[];
  /** 每一頁除了頁首頁尾，還有沒有文字。 */
  oldText: boolean[];
  newText: boolean[];
  /** 兩頁都有的字；`old`、`new` 是頁次。 */
  match: (old: number, fresh: number) => PageMatch;
  /** 頁面上其他的字：有改的、和別頁對上的，以及頁首頁尾。 */
  others: (side: 'old' | 'new', page: number, partner: number) => Box[];
}

/** 頁面之間不能交叉，讓一樣的內容盡量對在一起；剩下的照順序湊成一組。 */
export function pairPages(oldCount: number, newCount: number, score: (old: number, fresh: number) => number): PagePair[] {
  const best = Array.from({ length: oldCount + 1 }, () => new Float64Array(newCount + 1));
  for (let i = oldCount - 1; i >= 0; i--) {
    for (let j = newCount - 1; j >= 0; j--) best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, best[i + 1]![j + 1]! + score(i, j));
  }
  const pairs: PagePair[] = [];
  let [i, j, waitingOld, waitingNew] = [0, 0, 0, 0];
  const flush = () => {
    for (; waitingOld < i || waitingNew < j; ) pairs.push({ old: waitingOld < i ? waitingOld++ : null, new: waitingNew < j ? waitingNew++ : null });
  };
  while (i < oldCount && j < newCount) {
    const here = score(i, j);
    if (here > 0 && best[i]![j] === best[i + 1]![j + 1]! + here) {
      flush();
      pairs.push({ old: i++, new: j++ });
      [waitingOld, waitingNew] = [i, j];
    } else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  [i, j] = [oldCount, newCount];
  flush();
  return pairs;
}

/**
 * 比較兩份文件的文字。`looks` 是沒有文字的兩頁有多像（0–1），沒有給時照頁次對。
 */
export function comparePages(
  oldPages: readonly ComparePage[], newPages: readonly ComparePage[],
  { measure = roughly, looks }: { measure?: Measure; looks?: (old: number, fresh: number) => number } = {},
): Comparison {
  const margins = compareMargins(oldPages, newPages);
  let best: { a: Word[]; b: Word[]; changes: Change[]; cost: number } | null = null;
  const orders = ['file', 'layout'] as const;
  const sides = (pages: readonly ComparePage[]) => orders.map((order) => wordsOf(pages, order, margins.skipped, measure));
  const [before, after] = [sides(oldPages), sides(newPages)];
  // 表格與分欄照哪一種順序讀才對，要看是什麼軟體做的；兩份對得最齊的就是對的。
  for (const [one, other] of [[0, 0], [1, 1], [0, 1], [1, 0]] as const) {
    if (best && (best.cost === 0 || (one !== other && best.cost < lengthOf(best.b, 0, best.b.length) * 0.02))) break;
    const [a, b] = [before[one]!, after[other]!];
    const ids = new Map<string, number>();
    const numbers = (words: readonly Word[]) => Int32Array.from(words, ({ text }) => {
      if (!ids.has(text)) ids.set(text, ids.size);
      return ids.get(text)!;
    });
    const changes = tidy(diff(numbers(a), numbers(b)), a, b);
    const cost = changes.reduce((sum, { from, to, start, end }) => sum + 2 + lengthOf(a, from, to) + lengthOf(b, start, end), 0);
    if (!best || cost < best.cost) best = { a, b, changes, cost };
  }
  const { a, b, changes } = best!;

  const partners = new Int32Array(a.length).fill(-1);
  const partnersBack = new Int32Array(b.length).fill(-1);
  let [i, j] = [0, 0];
  for (const { from, to, start, end } of [...changes, { from: a.length, to: a.length, start: b.length, end: b.length }]) {
    // 只有空格或連字號不同的地方，兩邊的字數會不一樣，後半段從結尾對回來。
    for (let step = 0; i + step < from && j + step < start && a[i + step]!.text === b[j + step]!.text; step++) [partners[i + step], partnersBack[j + step]] = [j + step, i + step];
    for (let step = 1; from - step >= i && start - step >= j && partners[from - step]! < 0 && partnersBack[start - step]! < 0 && a[from - step]!.text === b[start - step]!.text; step++) {
      [partners[from - step], partnersBack[start - step]] = [start - step, from - step];
    }
    [i, j] = [to, end];
  }

  const count = (words: readonly Word[], pages: number) => {
    const counts = new Array<number>(pages).fill(0);
    for (const { page } of words) counts[page]!++;
    return counts;
  };
  const [oldWords, newWords] = [count(a, oldPages.length), count(b, newPages.length)];
  const shared = new Map<number, number>();
  partners.forEach((other, index) => {
    if (other < 0) return;
    const key = a[index]!.page * newPages.length + b[other]!.page;
    shared.set(key, (shared.get(key) ?? 0) + 1);
  });
  const alike = looks ?? ((old: number, fresh: number) => (old === fresh && oldPages.length === newPages.length ? 0.3 : 0));
  const pairs = pairPages(oldPages.length, newPages.length, (old, fresh) => {
    if (!oldWords[old] && !newWords[fresh]) return alike(old, fresh);
    return (shared.get(old * newPages.length + fresh) ?? 0) / Math.max(oldWords[old]!, newWords[fresh]!);
  });

  return {
    differences: [...describeAll(changes, a, b), ...margins.found], pairs,
    oldText: oldWords.map((words) => words > 0), newText: newWords.map((words) => words > 0),
    match(old, fresh) {
      const words: Array<[Box, Box]> = [];
      a.forEach(({ page, box }, index) => {
        const other = partners[index]!;
        if (page === old && other >= 0 && b[other]!.page === fresh) words.push([box, b[other]!.box]);
      });
      return { words };
    },
    others(side, page, partner) {
      const [words, matches, target, pages] = side === 'old' ? [a, partners, b, oldPages] as const : [b, partnersBack, a, newPages] as const;
      const { pieces, text } = pages[page]!;
      return [
        ...words.flatMap((word, index) => (word.page === page && (matches[index]! < 0 || target[matches[index]!]!.page !== partner) ? [word.box] : [])),
        ...text.lines.filter((line) => margins.skipped.has(line)).flatMap(({ from }) => from).map((index) => boxAlong(pieces[index]!, 0, pieces[index]!.width)),
      ];
    },
  };
}
