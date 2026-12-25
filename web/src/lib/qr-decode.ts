/** 把 QR Code 的格子讀成文字，和 `qr-code.ts` 的編碼相反。 */
import {
  ALPHANUMERIC, BLOCKS, CHECK_WORDS, EXP, formatCells, formatCode, Grid, LOG, MASKS, multiply, QR_LEVELS, type QrLevel,
} from './qr-code';

/** 讀到的格子，true 是深色。 */
export interface QrCells {
  size: number;
  isDark: (x: number, y: number) => boolean;
}

/** 格式最多錯幾個位元還認得出來。 */
const FORMAT_MAX_ERRORS = 3;

const countBits = (value: number) => {
  let count = 0;
  for (; value; value &= value - 1) count++;
  return count;
};

function readFormat({ size, isDark }: QrCells): { level: QrLevel; mask: number } | null {
  let best = { errors: FORMAT_MAX_ERRORS + 1, level: QR_LEVELS[0] as QrLevel, mask: 0 };
  for (const cells of formatCells(size)) {
    const seen = cells.reduce((code, [x, y], index) => code | (Number(isDark(x, y)) << index), 0);
    for (const level of QR_LEVELS) {
      for (let mask = 0; mask < MASKS.length; mask++) {
        const errors = countBits(seen ^ formatCode(level, mask));
        if (errors < best.errors) best = { errors, level, mask };
      }
    }
  }
  return best.errors > FORMAT_MAX_ERRORS ? null : best;
}

const power = (exponent: number) => EXP[((exponent % 255) + 255) % 255]!;
/** 多項式的值；係數由低次到高次。 */
const evaluate = (polynomial: readonly number[], x: number) => polynomial.reduceRight((value, factor) => multiply(value, x) ^ factor, 0);

/**
 * Reed–Solomon 修正：Berlekamp–Massey 找出錯在哪裡，Forney 算出差多少。
 * 直接改 `words`；錯太多救不回來時回傳 false。
 */
export function correctWords(words: number[], checks: number): boolean {
  const syndromes = Array.from({ length: checks }, (_, index) => words.reduce((value, word) => multiply(value, EXP[index]!) ^ word, 0));
  if (syndromes.every((value) => value === 0)) return true;

  let locator = [1];
  let previous = [1];
  let errors = 0;
  let gap = 1;
  let last = 1;
  for (let at = 0; at < checks; at++) {
    let off = syndromes[at]!;
    for (let index = 1; index <= errors; index++) off ^= multiply(locator[index] ?? 0, syndromes[at - index]!);
    if (off === 0) {
      gap++;
      continue;
    }
    const before = locator;
    const factor = multiply(off, power(-LOG[last]!));
    locator = Array.from({ length: Math.max(locator.length, previous.length + gap) }, (_, index) => (
      (locator[index] ?? 0) ^ multiply(factor, previous[index - gap] ?? 0)
    ));
    if (2 * errors <= at) {
      errors = at + 1 - errors;
      previous = before;
      last = off;
      gap = 1;
    } else gap++;
  }
  if (errors * 2 > checks) return false;

  const amounts = Array.from({ length: checks }, (_, index) => {
    let value = 0;
    for (let each = 0; each <= Math.min(index, locator.length - 1); each++) value ^= multiply(locator[each]!, syndromes[index - each]!);
    return value;
  });
  // 二進位的微分只剩奇數次。
  const slope = locator.map((factor, index) => (index % 2 ? factor : 0)).slice(1);
  const fixes: Array<[at: number, amount: number]> = [];
  for (let degree = 0; degree < words.length; degree++) {
    const inverse = power(-degree);
    if (evaluate(locator, inverse) !== 0) continue;
    const below = evaluate(slope, inverse);
    if (below === 0) return false;
    fixes.push([words.length - 1 - degree, multiply(power(degree), multiply(evaluate(amounts, inverse), power(-LOG[below]!)))]);
  }
  if (fixes.length !== errors) return false;
  for (const [at, amount] of fixes) words[at]! ^= amount;
  return true;
}

/** 依放進去的順序取出每個區塊，修正後接起來。 */
function readWords({ size, isDark }: QrCells, grid: Grid, level: QrLevel, mask: number): number[] | null {
  const flips = MASKS[mask]!;
  const path = grid.dataPath();
  const words: number[] = [];
  for (let at = 0; at + 8 <= path.length; at += 8) {
    let word = 0;
    for (let bit = 0; bit < 8; bit++) {
      const [x, y] = [path[at + bit]! % size, Math.floor(path[at + bit]! / size)];
      word = (word << 1) | Number(isDark(x, y) !== flips(x, y));
    }
    words.push(word);
  }

  const count = BLOCKS[level][grid.version - 1]!;
  const checks = CHECK_WORDS[level][grid.version - 1]!;
  const total = words.length - count * checks;
  const short = Math.floor(total / count);
  const longer = total % count;
  const blocks = Array.from({ length: count }, () => [] as number[]);
  let at = 0;
  for (let index = 0; index <= short; index++) {
    for (let block = 0; block < count; block++) if (index < short || block >= count - longer) blocks[block]!.push(words[at++]!);
  }
  for (let index = 0; index < checks; index++) for (const block of blocks) block.push(words[at++]!);
  if (!blocks.every((block) => correctWords(block, checks))) return null;
  return blocks.flatMap((block) => block.slice(0, -checks));
}

/** 文字編碼的編號（ECI）；沒有列出的當成沒寫。 */
const CHARSETS: Record<number, string> = { 1: 'iso-8859-1', 3: 'iso-8859-1', 20: 'shift_jis', 25: 'utf-16be', 26: 'utf-8', 28: 'big5', 29: 'gb18030', 30: 'euc-kr' };

/** 沒有寫明編碼時依序試：多數是 UTF-8，舊的發票與系統會用 Big5。 */
function decodeBytes(bytes: Uint8Array, charset: string | undefined): string {
  for (const label of charset ? [charset] : ['utf-8', 'big5', 'shift_jis']) {
    try {
      return new TextDecoder(label, { fatal: true, ignoreBOM: false }).decode(bytes);
    } catch {
      // 換下一種。
    }
  }
  return new TextDecoder('iso-8859-1').decode(bytes);
}

class BitReader {
  private at = 0;
  constructor(private readonly words: readonly number[]) {}

  get left() { return this.words.length * 8 - this.at; }

  take(count: number): number {
    if (count > this.left) throw new RangeError('QR Code 的內容不完整');
    let value = 0;
    for (let bit = 0; bit < count; bit++, this.at++) value = value * 2 + ((this.words[this.at >> 3]! >> (7 - (this.at & 7))) & 1);
    return value;
  }
}

function readText(words: readonly number[], version: number): string {
  const bits = new BitReader(words);
  const long = version < 10 ? 0 : version < 27 ? 1 : 2;
  const length = (...sizes: [number, number, number]) => bits.take(sizes[long]);
  let charset: string | undefined;
  let text = '';
  // 同樣編碼的位元組可能分成好幾段，一個字會被切開，所以接完再解。
  let bytes: number[] = [];
  const flush = () => {
    if (bytes.length) text += decodeBytes(Uint8Array.from(bytes), charset);
    bytes = [];
  };
  while (bits.left >= 4) {
    const mode = bits.take(4);
    if (mode === 0) break;
    if (mode !== 4) flush();
    if (mode === 1) {
      for (let left = length(10, 12, 14); left > 0; left -= 3) {
        const digits = Math.min(3, left);
        text += String(bits.take(digits * 3 + 1)).padStart(digits, '0');
      }
    } else if (mode === 2) {
      for (let left = length(9, 11, 13); left > 0; left -= 2) {
        const value = bits.take(left > 1 ? 11 : 6);
        text += left > 1 ? ALPHANUMERIC[Math.floor(value / 45)]! + ALPHANUMERIC[value % 45]! : ALPHANUMERIC[value]!;
      }
    } else if (mode === 4) {
      for (let left = length(8, 16, 16); left > 0; left--) bytes.push(bits.take(8));
    } else if (mode === 8) {
      // 日文漢字：13 個位元存一個 Shift JIS 的字。
      const pairs: number[] = [];
      for (let left = length(8, 10, 12); left > 0; left--) {
        const value = bits.take(13);
        const code = (Math.floor(value / 0xc0) << 8 | value % 0xc0) + (value < 0x1740 ? 0x8140 : 0xc140);
        pairs.push(code >> 8, code & 255);
      }
      text += decodeBytes(Uint8Array.from(pairs), 'shift_jis');
    } else if (mode === 7) {
      let value = bits.take(8);
      if (value >= 0xc0) value = (value & 0x1f) << 16 | bits.take(16);
      else if (value >= 0x80) value = (value & 0x3f) << 8 | bits.take(8);
      charset = CHARSETS[value];
    } else if (mode === 3) bits.take(16); // 拆成好幾張的其中一張，只讀這一張的內容。
    else if (mode === 9) bits.take(8);
    else if (mode !== 5) throw new RangeError('不支援的 QR Code 內容');
  }
  flush();
  return text;
}

/** 讀不出來時回傳 null。 */
export function decodeQr(cells: QrCells, grid = new Grid((cells.size - 17) / 4)): { text: string; level: QrLevel } | null {
  const format = readFormat(cells);
  if (!format) return null;
  const words = readWords(cells, grid, format.level, format.mask);
  if (!words) return null;
  try {
    return { text: readText(words, grid.version), level: format.level };
  } catch (failure) {
    if (failure instanceof RangeError) return null;
    throw failure;
  }
}
