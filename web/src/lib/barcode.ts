/**
 * 一維條碼：EAN-13、EAN-8、UPC-A、Code 128 與 Code 39，依 ISO/IEC 15420、15417 與 16388 自行撰寫。
 */

export const BARCODE_KINDS = ['ean13', 'ean8', 'upca', 'code128', 'code39', 'carrier'] as const;
export type BarcodeKind = (typeof BARCODE_KINDS)[number];

/** 位置與寬度的單位都是最細那一條的寬度，從第一條的左邊算起。 */
export interface Barcode {
  /** 真正存進條碼的內容，包含自動補上的檢查碼。 */
  value: string;
  width: number;
  bars: ReadonlyArray<{ x: number; width: number; /** 往下多伸一點，讓數字夾在中間。 */ tall: boolean }>;
  /** 左右至少要留白多少才掃得到。 */
  quiet: readonly [left: number, right: number];
  /** 下面的字，每個字的中心與可以用的寬度。 */
  letters: ReadonlyArray<{ letter: string; x: number; room: number }>;
}

/** 內容不能做成這種條碼；訊息會直接給使用者看。 */
export class BarcodeProblem extends Error {}

/** 最多幾個字；再長的條碼太寬，掃描器掃不到。 */
export const CODE_MAX_LENGTH = 40;

/** 每個數字的條空寬度；左半的另一組是倒過來的順序。 */
export const DIGITS = ['3211', '2221', '2122', '1411', '1132', '1231', '1114', '1312', '1213', '3112'];
/** 第一碼不畫出來，藏在左半六碼用哪一組寬度裡。 */
export const PARITIES = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** 由右邊開始輪流乘 3 與 1，加起來補到 10 的倍數。 */
export function checkDigit(digits: string): string {
  const total = [...digits].reverse().reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 1 : 3), 0);
  return String((10 - (total % 10)) % 10);
}

/** 補上或核對最後的檢查碼。 */
function completeDigits(text: string, length: number, name: string): string {
  // 書背的 ISBN 會寫成 978-986-…。
  const digits = text.replace(/[\s-]/g, '');
  if (!/^\d+$/.test(digits)) throw new BarcodeProblem(`${name} 只能是數字`);
  if (digits.length !== length && digits.length !== length - 1) {
    throw new BarcodeProblem(`${name} 是 ${length} 碼（最後一碼可以不填），目前 ${digits.length} 碼`);
  }
  const body = digits.slice(0, length - 1);
  const check = checkDigit(body);
  if (digits.length === length && digits.at(-1) !== check) throw new BarcodeProblem(`最後一碼應該是 ${check}，請檢查有沒有打錯`);
  return body + check;
}

type Bar = Barcode['bars'][number];

/** 從條開始，條與空輪流。 */
function toBars(widths: Iterable<number>, start = 0): Bar[] {
  const bars: Bar[] = [];
  let x = start;
  let dark = true;
  for (const width of widths) {
    if (dark) bars.push({ x, width, tall: false });
    x += width;
    dark = !dark;
  }
  return bars;
}
const sum = (widths: readonly number[]) => widths.reduce((total, width) => total + width, 0);

function retailBarcode(value: string, kind: 'ean13' | 'ean8' | 'upca'): Barcode {
  // UPC-A 就是第一碼為 0 的 EAN-13。
  const digits = kind === 'upca' ? `0${value}` : value;
  const half = kind === 'ean8' ? 4 : 6;
  const parity = kind === 'ean8' ? 'LLLL' : PARITIES[Number(digits[0])]!;
  const drawn = digits.slice(-half * 2);
  const widthsOf = (digit: string, reversed: boolean) => (reversed ? [...DIGITS[Number(digit)]!].reverse() : [...DIGITS[Number(digit)]!]).map(Number);
  // 左半從空開始、右半從條開始；中間的護線是「空條空條空」，剛好讓條與空一直輪流。
  const widths = [
    1, 1, 1, ...[...drawn.slice(0, half)].flatMap((digit, index) => widthsOf(digit, parity[index] === 'G')),
    1, 1, 1, 1, 1, ...[...drawn.slice(half)].flatMap((digit) => widthsOf(digit, false)), 1, 1, 1,
  ];
  const width = sum(widths);
  const middle = 3 + half * 7;
  // UPC-A 的頭尾兩碼寫在外面，那兩碼的條也要伸長。
  const outer = kind === 'upca' ? 7 : 0;
  const isTall = (x: number) => x < 3 + outer || (x >= middle && x < middle + 5) || x >= width - 3 - outer;
  const quiet = ({ ean13: [11, 7], ean8: [7, 7], upca: [9, 9] } as const)[kind];
  const centers = [...drawn].map((_, index) => 3 + 7 * index + (index >= half ? 5 : 0) + 3.5);
  const letters = [...drawn].map((letter, index) => ({ letter, x: centers[index]!, room: 7 }));
  if (kind === 'ean13') letters.unshift({ letter: digits[0]!, x: -6, room: 7 });
  if (kind === 'upca') {
    letters[0]!.x = -5;
    letters.at(-1)!.x = width + 5;
  }
  return { value, width, bars: toBars(widths).map((bar) => ({ ...bar, tall: isTall(bar.x) })), quiet, letters };
}

/** Code 128 每個符號的條空寬度，編號 0–105；最後是停止符號。 */
export const SYMBOLS = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 '
  + '223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 '
  + '112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 '
  + '311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 '
  + '122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 '
  + '214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'
).split(' ');
export const [TO_C, TO_B, START_B, START_C, STOP] = [99, 100, 104, 105, 106];

/** 用最少的符號存下內容：連續的數字兩個一組比較短。 */
export function code128Symbols(text: string): number[] {
  type Way = { cost: number; symbols: number[] };
  const pairAt = (at: number) => /^\d\d$/.test(text.slice(at, at + 2));
  const after: Array<Record<'B' | 'C', Way>> = [];
  after[text.length] = { B: { cost: 0, symbols: [] }, C: { cost: 0, symbols: [] } };
  for (let at = text.length - 1; at >= 0; at--) {
    const single = after[at + 1]!.B;
    const stayB: Way = { cost: single.cost + 1, symbols: [text.charCodeAt(at) - 32, ...single.symbols] };
    const pair = pairAt(at) ? after[at + 2]!.C : null;
    const stayC: Way = pair ? { cost: pair.cost + 1, symbols: [Number(text.slice(at, at + 2)), ...pair.symbols] } : { cost: Infinity, symbols: [] };
    after[at] = {
      B: stayC.cost + 1 < stayB.cost ? { cost: stayC.cost + 1, symbols: [TO_C, ...stayC.symbols] } : stayB,
      C: stayB.cost + 1 < stayC.cost ? { cost: stayB.cost + 1, symbols: [TO_B, ...stayB.symbols] } : stayC,
    };
  }
  const { B, C } = after[0]!;
  const symbols = C.cost < B.cost ? [START_C, ...C.symbols] : [START_B, ...B.symbols];
  const check = symbols.reduce((total, symbol, index) => total + symbol * Math.max(1, index), 0) % 103;
  return [...symbols, check, STOP];
}

/** 文字放在條碼正下方，平均分布。 */
function centered(text: string, width: number): Barcode['letters'] {
  const room = Math.min(7.5, width / text.length);
  return [...text].map((letter, index) => ({ letter, x: width / 2 + (index - (text.length - 1) / 2) * room, room }));
}

function code128(value: string): Barcode {
  const widths = code128Symbols(value).flatMap((symbol) => [...SYMBOLS[symbol]!].map(Number));
  const width = sum(widths);
  return { value, width, bars: toBars(widths), quiet: [10, 10], letters: centered(value, width) };
}

/** Code 39 的九條與空哪幾個是寬的，由左到右各一個位元。 */
export const NARROW_WIDE: Record<string, number> = {
  0: 0x034, 1: 0x121, 2: 0x061, 3: 0x160, 4: 0x031, 5: 0x130, 6: 0x070, 7: 0x025, 8: 0x124, 9: 0x064,
  A: 0x109, B: 0x049, C: 0x148, D: 0x019, E: 0x118, F: 0x058, G: 0x00d, H: 0x10c, I: 0x04c, J: 0x01c, K: 0x103, L: 0x043, M: 0x142,
  N: 0x013, O: 0x112, P: 0x052, Q: 0x007, R: 0x106, S: 0x046, T: 0x016, U: 0x181, V: 0x0c1, W: 0x1c0, X: 0x091, Y: 0x190, Z: 0x0d0,
  '-': 0x085, '.': 0x184, ' ': 0x0c4, $: 0x0a8, '/': 0x0a2, '+': 0x08a, '%': 0x02a, '*': 0x094,
};
/** 寬的是細的幾倍；標準是 2 到 3，越大越好掃。 */
const WIDE = 3;

function code39(value: string): Barcode {
  // 前後各有一個 * 表示開始與結束，字和字之間空一格。
  const widths = [...`*${value}*`].flatMap((letter) => [
    ...Array.from({ length: 9 }, (_, index) => ((NARROW_WIDE[letter]! >> (8 - index)) & 1 ? WIDE : 1)), 1,
  ]).slice(0, -1);
  const width = sum(widths);
  return { value, width, bars: toBars(widths), quiet: [10, 10], letters: centered(value, width) };
}

function limitLength(text: string): string {
  if (text.length > CODE_MAX_LENGTH) throw new BarcodeProblem(`最多 ${CODE_MAX_LENGTH} 個字，目前 ${text.length} 個。內容長的話，用 QR Code 比較好掃`);
  return text;
}

/** 做出條碼；內容不合規定時丟出 `BarcodeProblem`。 */
export function makeBarcode(input: string, kind: BarcodeKind): Barcode {
  // 全形的英文與數字換成半形。
  const text = input.normalize('NFKC').trim();
  switch (kind) {
    case 'ean13': return retailBarcode(completeDigits(text, 13, 'EAN-13'), kind);
    case 'ean8': return retailBarcode(completeDigits(text, 8, 'EAN-8'), kind);
    case 'upca': return retailBarcode(completeDigits(text, 12, 'UPC-A'), kind);
    case 'code128':
      if (/[^ -~]/.test(text)) throw new BarcodeProblem('條碼只能放英文、數字與半形符號，中文請改用 QR Code');
      return code128(limitLength(text));
    case 'code39': {
      const upper = text.toUpperCase();
      if (/[^0-9A-Z\-. $/+%]/.test(upper)) throw new BarcodeProblem('Code 39 只能放英文、數字與 - . $ / + % 和空格');
      return code39(limitLength(upper));
    }
    case 'carrier': {
      const upper = text.toUpperCase();
      if (!/^\/[0-9A-Z.+-]{7}$/.test(upper)) throw new BarcodeProblem('手機條碼是 / 開頭，後面 7 個英文、數字或 . + -，共 8 個字');
      return code39(upper);
    }
  }
}
