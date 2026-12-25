/** 在照片裡讀一維條碼：往各個方向畫線，量每一條與空的寬度，再對照編碼表。自行撰寫。 */
import { checkDigit, DIGITS, NARROW_WIDE, PARITIES, START_B, START_C, STOP, SYMBOLS, TO_B, TO_C, type BarcodeKind } from './barcode';
import type { CodeCorners, GrayImage, Point } from './gray-image';

export interface FoundBarcode {
  kind: Exclude<BarcodeKind, 'carrier'>;
  text: string;
  corners: CodeCorners;
}

type Reading = Pick<FoundBarcode, 'kind' | 'text'> & { /** 用到第幾個到第幾個。 */ from: number; to: number };

/** 每隔幾度試一次；細長的條碼斜一點就不會整條都在線上。 */
const ANGLE_STEP = 7.5;
/** 密集讀的時候至少幾條線讀到一樣的內容才算數；沒有檢查碼或碼數少的要更多。 */
const VOTES: Record<FoundBarcode['kind'], number> = { ean13: 6, upca: 6, code128: 5, ean8: 10, code39: 8 };
/** 前後至少留白幾條細線的寬度；規定是 7 到 11，拍照時常被裁掉一些。 */
const QUIET = 4;

const toWidths = (pattern: string) => [...pattern].map(Number);
const LEFT_ODD = DIGITS.map(toWidths);
const LEFT = [...LEFT_ODD, ...LEFT_ODD.map((widths) => [...widths].reverse())];
const CODE128 = SYMBOLS.map(toWidths);
const CODE128_STOP = [CODE128[STOP]!];
const START_A = 103;
const CODE128_STARTS = CODE128.slice(START_A, START_C + 1);
const CODE39 = new Map(Object.entries(NARROW_WIDE).map(([letter, code]) => [code, letter]));
const STAR = NARROW_WIDE['*']!;

/** 沿著線的亮度變成深淺輪流的寬度。 */
interface Stripes {
  /** 第 0 個是淺色。 */
  widths: Float32Array;
  /** 每一個從哪裡開始，最後多一個結尾。 */
  edges: Float32Array;
  count: number;
}

const LOCAL = 48;

/** 找出忽高忽低的轉折，邊界放在兩個轉折亮度的中間；模糊與光線不均勻時比固定門檻準。 */
function findStripes(line: Float32Array, length: number): Stripes {
  const blocks = Math.ceil(length / LOCAL);
  const lows = new Float32Array(blocks).fill(255);
  const highs = new Float32Array(blocks);
  for (let at = 0; at < length; at++) {
    const block = Math.floor(at / LOCAL);
    if (line[at]! < lows[block]!) lows[block] = line[at]!;
    if (line[at]! > highs[block]!) highs[block] = line[at]!;
  }
  /** 亮度至少要差多少才算轉折。 */
  const least = new Float32Array(blocks);
  for (let block = 0; block < blocks; block++) {
    let low = lows[block]!;
    let high = highs[block]!;
    if (block > 0) { low = Math.min(low, lows[block - 1]!); high = Math.max(high, highs[block - 1]!); }
    if (block < blocks - 1) { low = Math.min(low, lows[block + 1]!); high = Math.max(high, highs[block + 1]!); }
    least[block] = Math.max(9, (high - low) * 0.18);
  }

  const edges = new Float32Array(length + 2);
  let count = 1; // edges[0] 是開頭的淺色。
  let peakAt = 0;
  let peak = line[0]!;
  let beforeAt = 0;
  let before = line[0]!;
  let goingDown: boolean | null = null;
  const cross = (from: number, to: number, level: number, down: boolean) => {
    for (let at = from; at < to; at++) {
      const now = line[at]!;
      const next = line[at + 1]!;
      if (down ? now >= level && next < level : now <= level && next > level) return at + 0.5 + (now - level) / (now - next || 1);
    }
    return (from + to) / 2;
  };
  for (let at = 1; at < length; at++) {
    const value = line[at]!;
    if (goingDown === null) {
      // 開頭先決定往哪邊走；一開始就是深色的話，補一段寬度為 0 的淺色。
      if (Math.abs(value - peak) <= least[Math.floor(at / LOCAL)]!) continue;
      goingDown = value < peak;
      if (!goingDown) edges[count++] = 0;
    } else if (goingDown ? value <= peak : value >= peak) {
      peakAt = at;
      peak = value;
      continue;
    } else if (Math.abs(value - peak) > least[Math.floor(at / LOCAL)]!) {
      edges[count++] = cross(beforeAt, peakAt, (before + peak) / 2, goingDown);
      goingDown = !goingDown;
    } else continue;
    beforeAt = peakAt;
    before = peak;
    peakAt = at;
    peak = value;
  }
  if (goingDown !== null) edges[count++] = cross(beforeAt, peakAt, (before + peak) / 2, goingDown);
  edges[count] = length;
  const widths = new Float32Array(count);
  for (let at = 0; at < count; at++) widths[at] = edges[at + 1]! - edges[at]!;
  return { widths, edges, count };
}

/** 反過來讀：條碼可能上下顛倒。 */
function reversed({ widths, edges, count }: Stripes): Stripes {
  // 最後一個是深色時補一段淺色，維持第 0 個是淺色。
  const extra = count % 2 ? 0 : 1;
  const turned = { widths: new Float32Array(count + extra), edges: new Float32Array(count + extra + 1), count: count + extra };
  const end = edges[count]!;
  for (let at = 0; at < count; at++) turned.widths[at + extra] = widths[count - 1 - at]!;
  for (let at = 0; at <= count; at++) turned.edges[at + extra] = end - edges[count - at]!;
  return turned;
}

const sumOf = (widths: Float32Array, from: number, count: number) => {
  let total = 0;
  for (let at = from; at < from + count; at++) total += widths[at]!;
  return total;
};

/** `match` 的結果；`bias` 是深色比應有的寬多少，以最細的一條為單位。重複使用同一個物件，不然每張照片要建立上百萬個。 */
const fit = { index: -1, bias: 0 };

/**
 * 最像哪一個圖案。印得太粗或太細時，深色一起變寬、淺色一起變窄，先扣掉再比。
 * 2 和 8、1 和 7 只差在深淺的比例，所以偏差要接近整個條碼的偏差 `usual`。
 */
function match(widths: Float32Array, from: number, patterns: readonly number[][], modules: number, darkFirst: boolean, limit: number, usual: number, loose: number) {
  const size = patterns[0]!.length;
  const scale = modules / sumOf(widths, from, size);
  fit.index = -1;
  let least = limit;
  for (let index = 0; index < patterns.length; index++) {
    const pattern = patterns[index]!;
    if (pattern.length !== size) continue;
    let bias = 0;
    for (let at = 0; at < size; at++) bias += (widths[from + at]! * scale - pattern[at]!) * ((at % 2 === 0) === darkFirst ? 1 : -1);
    bias = Math.max(usual - loose, Math.min(usual + loose, bias / size));
    let off = Math.abs(bias - usual) * size * 0.5;
    for (let at = 0; at < size && off < least; at++) off += Math.abs(widths[from + at]! * scale - pattern[at]! - ((at % 2 === 0) === darkFirst ? bias : -bias));
    if (off < least) {
      fit.index = index;
      fit.bias = bias;
      least = off;
    }
  }
  return fit.index;
}

const areNarrow = (widths: Float32Array, from: number, count: number, unit: number) => {
  for (let at = from; at < from + count; at++) if (widths[at]! < unit * 0.3 || widths[at]! > unit * 1.9) return false;
  return true;
};

/** EAN-13、UPC-A 與 EAN-8：條數固定，前中後各有護線。 */
function readRetail({ widths, count }: Stripes, from: number, digits: 6 | 4): Reading | null {
  const half = digits * 4;
  const size = 3 + half + 5 + half + 3;
  if (from + size >= count) return null;
  const unit = sumOf(widths, from, size) / (digits * 14 + 11);
  if (widths[from - 1]! < unit * QUIET || widths[from + size]! < unit * QUIET) return null;
  const middle = from + 3 + half;
  if (!areNarrow(widths, from, 3, unit) || !areNarrow(widths, middle, 5, unit) || !areNarrow(widths, from + size - 3, 3, unit)) return null;
  // 護線每一條都是最細的寬度，深淺的差就是印得多粗。
  const end = from + size - 3;
  const dark = widths[from]! + widths[from + 2]! + widths[middle + 1]! + widths[middle + 3]! + widths[end]! + widths[end + 2]!;
  const light = widths[from + 1]! + widths[middle]! + widths[middle + 2]! + widths[middle + 4]! + widths[end + 1]!;
  const usual = (dark / 6 - light / 5) / 2 / unit;
  let text = '';
  let parity = '';
  for (let digit = 0; digit < digits * 2; digit++) {
    const isLeft = digit < digits;
    const at = isLeft ? from + 3 + digit * 4 : middle + 5 + (digit - digits) * 4;
    const total = sumOf(widths, at, 4) / unit;
    if (total < 5 || total > 9.5) return null;
    const value = match(widths, at, isLeft ? LEFT : LEFT_ODD, 7, !isLeft, 1.6, usual, 0.12);
    if (value < 0) return null;
    text += value % 10;
    if (isLeft) parity += value < 10 ? 'L' : 'G';
  }
  if (digits === 6) {
    const first = PARITIES.indexOf(parity);
    if (first < 0) return null;
    text = first + text;
  } else if (parity !== 'LLLL') return null;
  if (checkDigit(text.slice(0, -1)) !== text.at(-1)) return null;
  const to = from + size;
  if (digits === 4) return { kind: 'ean8', text, from, to };
  // UPC-A 就是第一碼為 0 的 EAN-13。
  return text.startsWith('0') ? { kind: 'upca', text: text.slice(1), from, to } : { kind: 'ean13', text, from, to };
}

const [SHIFT, FNC1, TO_A] = [98, 102, 101];

function readCode128({ widths, count }: Stripes, from: number): Reading | null {
  if (from + 6 >= count) return null;
  let total = sumOf(widths, from, 6);
  if (widths[from - 1]! < (total / 11) * QUIET) return null;
  // 開頭只有三種，先排除掉絕大多數不是條碼的地方。
  const start = match(widths, from, CODE128_STARTS, 11, true, 2, 0, 0.4);
  if (start < 0) return null;
  const symbols = [START_A + start];
  let bias = fit.bias;
  let at = from + 6;
  for (;;) {
    if (at + 6 >= count) return null;
    const now = sumOf(widths, at, 6);
    if (now < total * 0.7 || now > total * 1.4) return null;
    const symbol = match(widths, at, CODE128, 11, true, 2, bias, 0.15);
    if (symbol < 0) {
      // 停止符號有七個，和其他的對不上。
      if (symbols.length < 3 || at + 7 >= count || match(widths, at, CODE128_STOP, 13, true, 2.4, bias, 0.15) < 0) return null;
      break;
    }
    if (symbol >= START_A) return null;
    symbols.push(symbol);
    bias += (fit.bias - bias) / symbols.length;
    total = now;
    at += 6;
  }
  if (widths[at + 7]! < (total / 11) * QUIET) return null;
  const check = symbols.pop()!;
  if (symbols.reduce((sum, symbol, index) => sum + symbol * Math.max(1, index), 0) % 103 !== check) return null;

  let set = symbols[0] === START_C ? 'C' : symbols[0] === START_B ? 'B' : 'A';
  let once: string | null = null;
  let text = '';
  symbols.slice(1).forEach((symbol, index) => {
    const using = once ?? set;
    once = null;
    if (symbol === FNC1) {
      // 開頭的 FNC1 只表示內容依 GS1 的格式；中間的用來分隔欄位。
      if (index > 0) text += '\x1d';
    } else if (using === 'C') {
      if (symbol < 100) text += String(symbol).padStart(2, '0');
      else set = symbol === TO_B ? 'B' : 'A';
    } else if (symbol < 96) text += String.fromCharCode(symbol < 64 || using === 'B' ? symbol + 32 : symbol - 64);
    else if (symbol === SHIFT) once = using === 'A' ? 'B' : 'A';
    else if (symbol === TO_C) set = 'C';
    else if (symbol === TO_B && using === 'A') set = 'B';
    else if (symbol === TO_A && using === 'B') set = 'A';
  });
  return text ? { kind: 'code128', text, from, to: at + 7 } : null;
}

function readCode39({ widths, count }: Stripes, from: number): Reading | null {
  if (from + 29 >= count) return null;
  const mean = (...indexes: number[]) => indexes.reduce((total, index) => total + widths[from + index]!, 0) / indexes.length;
  // 開頭一定是 *，由它知道這個條碼的粗與細各多寬。
  const [darkThin, darkWide, lightThin, lightWide] = [mean(0, 2, 8), mean(4, 6), mean(3, 5, 7), mean(1)];
  const unit = (darkThin + lightThin) / 2;
  if (widths[from - 1]! < unit * QUIET || darkWide < darkThin * 1.4 || lightWide < lightThin * 1.4 || lightWide > unit * 5 || darkWide > unit * 5) return null;
  const whole = sumOf(widths, from, 9);
  let previous = whole;
  let text = '';
  for (let at = from; at + 9 < count; at += 10) {
    const total = sumOf(widths, at, 9);
    if (total < previous * 0.7 || total > previous * 1.4) return null;
    previous = total;
    const scale = total / whole;
    let code = 0;
    for (let index = 0; index < 9; index++) {
      const limit = index % 2 ? (lightThin + lightWide) / 2 : (darkThin + darkWide) / 2;
      code = (code << 1) | Number(widths[at + index]! > limit * scale);
    }
    const letter = CODE39.get(code);
    if (letter === undefined || (at === from && code !== STAR)) return null;
    if (letter === '*' && at > from) {
      return text.length > 1 && widths[at + 9]! >= unit * scale * QUIET ? { kind: 'code39', text, from, to: at + 9 } : null;
    }
    if (at > from) text += letter;
    // 字和字之間的空隙。
    if (widths[at + 9]! > unit * scale * 6) return null;
  }
  return null;
}

function readLine(stripes: Stripes): Reading[] {
  const found: Reading[] = [];
  // 奇數的是深色。
  for (let from = 1; from < stripes.count - 20; from += 2) {
    const reading = readRetail(stripes, from, 6) ?? readRetail(stripes, from, 4) ?? readCode128(stripes, from) ?? readCode39(stripes, from);
    if (!reading) continue;
    found.push(reading);
    from = reading.to - 1;
  }
  return found;
}

type Seen = Omit<Reading, 'from' | 'to'> & { start: Point; end: Point };
type Lines = Array<Seen & { offset: number }>;

/** 沿著一條線讀：`angle` 是方向（度），`offset` 是離圖片中央多遠。 */
class LineReader {
  private readonly half: number;
  private readonly line: Float32Array;

  constructor(private readonly image: GrayImage) {
    this.half = Math.hypot(image.width, image.height) / 2;
    this.line = new Float32Array(Math.ceil(this.half * 2) + 1);
  }

  /** 這個方向要離中央多遠才會完全在圖片外面。 */
  reach(angle: number): number {
    const turn = (angle * Math.PI) / 180;
    return (Math.abs(Math.sin(turn)) * this.image.width + Math.abs(Math.cos(turn)) * this.image.height) / 2;
  }

  read(angle: number, offset: number): Seen[] {
    const { data, width, height } = this.image;
    const { line } = this;
    const turn = (angle * Math.PI) / 180;
    const dx = Math.cos(turn);
    const dy = Math.sin(turn);
    const middleX = width / 2 - dy * offset;
    const middleY = height / 2 + dx * offset;
    let from = -this.half;
    let to = this.half;
    for (const [middle, step, size] of [[middleX, dx, width], [middleY, dy, height]] as const) {
      if (Math.abs(step) < 1e-6) {
        if (middle < 0 || middle >= size - 1) return [];
        continue;
      }
      const [a, b] = [(1 - middle) / step, (size - 2 - middle) / step];
      from = Math.max(from, Math.min(a, b));
      to = Math.min(to, Math.max(a, b));
    }
    const length = Math.floor(to - from);
    if (length < 60) return [];
    // 執行上千萬次，不建立任何物件。
    for (let at = 0; at < length; at++) {
      const x = middleX + dx * (from + at);
      const y = middleY + dy * (from + at);
      const left = Math.floor(x);
      const top = Math.floor(y);
      const across = x - left;
      const down = y - top;
      const base = top * width + left;
      line[at] = (data[base]! * (1 - across) + data[base + 1]! * across) * (1 - down) + (data[base + width]! * (1 - across) + data[base + width + 1]! * across) * down;
    }
    const stripes = findStripes(line, length);
    if (stripes.count < 24) return [];
    return [false, true].flatMap((turned) => {
      const used = turned ? reversed(stripes) : stripes;
      const place = (edge: number): Point => {
        const at = from + (turned ? length - used.edges[edge]! : used.edges[edge]!);
        return { x: middleX + dx * at, y: middleY + dy * at };
      };
      return readLine(used).map(({ kind, text, from: first, to: last }) => ({ kind, text, start: place(first), end: place(last) }));
    });
  }
}

/** 找出圖片裡所有讀得到的一維條碼。 */
export function findBarcodes(image: GrayImage): FoundBarcode[] {
  const reader = new LineReader(image);
  const spacing = Math.max(2, Math.round(Math.min(image.width, image.height) / 220));

  // 先用稀疏的線找出可能有的內容，以及在哪個方向、哪裡。
  const seen = new Map<string, Array<{ angle: number; offset: number }>>();
  for (let angle = 0; angle < 180; angle += ANGLE_STEP) {
    const reach = reader.reach(angle);
    for (let offset = -reach + spacing / 2; offset < reach; offset += spacing) {
      for (const { kind, text } of reader.read(angle, offset)) {
        const key = `${kind} ${text}`;
        seen.set(key, [...(seen.get(key) ?? []), { angle, offset }]);
      }
    }
  }

  // 再到附近密集地讀，確認內容並量出範圍。
  const found: Array<FoundBarcode & { count: number }> = [];
  const fine = spacing / 4;
  for (const [key, places] of seen) {
    const counts = new Map<number, number>();
    for (const { angle } of places) counts.set(angle, (counts.get(angle) ?? 0) + 1);
    const main = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
    const offsets = places.filter(({ angle }) => angle === main).map(({ offset }) => offset);
    const [low, high] = [Math.min(...offsets) - spacing * 3, Math.max(...offsets) + spacing * 3];
    let best: Lines = [];
    for (const lean of [0, -ANGLE_STEP / 3, ANGLE_STEP / 3]) {
      const lines: Lines = [];
      for (let offset = low; offset <= high; offset += fine) {
        const line = reader.read(main + lean, offset).find(({ kind, text }) => `${kind} ${text}` === key);
        if (line) lines.push({ ...line, offset });
      }
      if (lines.length > best.length) best = lines;
    }
    const [first, last] = [best[0], best.at(-1)];
    if (!first || !last || best.length < VOTES[first.kind]) continue;
    found.push({ kind: first.kind, text: first.text, corners: [first.start, first.end, last.end, last.start], count: best.length });
  }

  // 同一個地方讀出不同的內容時，相信比較多條線的。
  const middleOf = ([a, , c]: CodeCorners): Point => ({ x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 });
  return found.sort((a, b) => b.count - a.count).filter((code, index) => !found.slice(0, index).some((better) => {
    const [here, there] = [middleOf(code.corners), middleOf(better.corners)];
    const [start, end] = better.corners;
    return Math.hypot(here.x - there.x, here.y - there.y) < Math.hypot(start.x - end.x, start.y - end.y) / 3;
  })).map(({ kind, text, corners }) => ({ kind, text, corners }));
}
