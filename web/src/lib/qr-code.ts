/**
 * QR Code 編碼，依 ISO/IEC 18004 自行撰寫。
 * QR Code 是 DENSO WAVE INCORPORATED 的註冊商標，規格公開，可以自由使用。
 */

/** 弄髒或遮住多少還讀得出來：約 7%、15%、25%、30%。 */
export const QR_LEVELS = ['L', 'M', 'Q', 'H'] as const;
export type QrLevel = (typeof QR_LEVELS)[number];

export interface QrCode {
  /** 一邊有幾格。 */
  size: number;
  version: number;
  /** 實際用的等級；同樣大小放得下更高的等級時會自動提高。 */
  level: QrLevel;
  isDark: (x: number, y: number) => boolean;
  /** 這一格屬於哪一個區塊的第幾個位元組；定位圖案與格式資訊是 null。 */
  codewordAt: (x: number, y: number) => { block: number; index: number } | null;
  /** 每個區塊最多能修正幾個位元組。 */
  correctable: number;
}

/** 內容超過最大的 QR Code。 */
export class QrTooLong extends Error {}

export const MAX_VERSION = 40;
/** 每個區塊有幾個修正用的位元組，依版本 1–40（標準表 9）。 */
export const CHECK_WORDS: Record<QrLevel, readonly number[]> = {
  L: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  Q: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  H: [17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
};
/** 分成幾個區塊（標準表 9）。 */
export const BLOCKS: Record<QrLevel, readonly number[]> = {
  L: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  Q: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  H: [1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
};
const LEVEL_BITS: Record<QrLevel, number> = { L: 1, M: 0, Q: 3, H: 2 };
export const ALPHANUMERIC = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

/** 內容用哪一種方式存：純數字與大寫英數字比較省空間。 */
interface Content {
  mode: number;
  length: number;
  /** 字數欄位的位元數，依版本 1–9、10–26、27–40。 */
  countBits: readonly [number, number, number];
  bits: number[];
}

const pushBits = (into: number[], value: number, count: number) => {
  for (let bit = count - 1; bit >= 0; bit--) into.push((value >>> bit) & 1);
};

function readContent(text: string): Content {
  const bits: number[] = [];
  if (/^\d+$/.test(text)) {
    for (let at = 0; at < text.length; at += 3) {
      const part = text.slice(at, at + 3);
      pushBits(bits, Number(part), part.length * 3 + 1);
    }
    return { mode: 1, length: text.length, countBits: [10, 12, 14], bits };
  }
  if (/^[0-9A-Z $%*+\-./:]+$/.test(text)) {
    for (let at = 0; at < text.length; at += 2) {
      const [first, second] = [...text.slice(at, at + 2)].map((letter) => ALPHANUMERIC.indexOf(letter));
      if (second === undefined) pushBits(bits, first, 6);
      else pushBits(bits, first * 45 + second, 11);
    }
    return { mode: 2, length: text.length, countBits: [9, 11, 13], bits };
  }
  const bytes = new TextEncoder().encode(text);
  for (const byte of bytes) pushBits(bits, byte, 8);
  return { mode: 4, length: bytes.length, countBits: [8, 16, 16], bits };
}

/** 固定圖案：定位、對齊、時序，以及保留給格式與版本的位置。 */
export class Grid {
  readonly size: number;
  readonly dark: Uint8Array;
  readonly fixed: Uint8Array;

  constructor(readonly version: number) {
    this.size = 17 + version * 4;
    this.dark = new Uint8Array(this.size ** 2);
    this.fixed = new Uint8Array(this.size ** 2);
    const { size } = this;
    for (let at = 0; at < size; at++) {
      this.fix(at, 6, at % 2 === 0);
      this.fix(6, at, at % 2 === 0);
    }
    for (const [cornerX, cornerY] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      for (let y = -1; y <= 7; y++) {
        for (let x = -1; x <= 7; x++) {
          const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
          this.fix(cornerX + x, cornerY + y, ring !== 2 && ring !== 4);
        }
      }
    }
    const centers = alignmentCenters(version, size);
    for (const x of centers) {
      for (const y of centers) {
        // 三個角落已經有定位圖案。
        if ((x === 6 && y === 6) || (x === 6 && y === size - 7) || (x === size - 7 && y === 6)) continue;
        for (let down = -2; down <= 2; down++) {
          for (let across = -2; across <= 2; across++) this.fix(x + across, y + down, Math.max(Math.abs(across), Math.abs(down)) !== 1);
        }
      }
    }
    this.writeFormat('M', 0);
    this.writeVersion();
  }

  private fix(x: number, y: number, dark: boolean) {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    this.dark[y * this.size + x] = Number(dark);
    this.fixed[y * this.size + x] = 1;
  }

  /** 修正等級與遮罩，寫在兩個地方。 */
  writeFormat(level: QrLevel, mask: number) {
    const code = formatCode(level, mask);
    for (const cells of formatCells(this.size)) cells.forEach(([x, y], index) => this.fix(x, y, ((code >>> index) & 1) === 1));
    this.fix(8, this.size - 8, true);
  }

  private writeVersion() {
    if (this.version < 7) return;
    const code = (this.version << 12) | remainder(this.version << 12, 0x1f25);
    for (let index = 0; index < 18; index++) {
      const [far, near] = [this.size - 11 + (index % 3), Math.floor(index / 3)];
      const dark = ((code >>> index) & 1) === 1;
      this.fix(far, near, dark);
      this.fix(near, far, dark);
    }
  }

  /** 放內容的位置，依規定的順序：由右到左每兩欄一組，上下來回。 */
  dataPath(): number[] {
    const { size, fixed } = this;
    const path: number[] = [];
    let up = true;
    for (let right = size - 1; right > 0; right -= 2) {
      // 直的時序圖案那一欄整欄跳過。
      if (right === 6) right--;
      for (let step = 0; step < size; step++) {
        const y = up ? size - 1 - step : step;
        for (const x of [right, right - 1]) if (!fixed[y * size + x]) path.push(y * size + x);
      }
      up = !up;
    }
    return path;
  }
}

/** 修正等級與遮罩變成 15 個位元，錯三個以內都認得出來。 */
export function formatCode(level: QrLevel, mask: number): number {
  const data = (LEVEL_BITS[level] << 3) | mask;
  return ((data << 10) | remainder(data << 10, 0x537)) ^ 0x5412;
}

/** 格式的 15 個位元寫在哪裡，一共寫兩份。 */
export function formatCells(size: number): [first: Array<[x: number, y: number]>, second: Array<[x: number, y: number]>] {
  const bits = Array.from({ length: 15 }, (_, index) => index);
  return [
    bits.map((index) => (index < 8 ? [8, index < 6 ? index : index + 1] : [index === 8 ? 7 : 14 - index, 8])),
    bits.map((index) => (index < 8 ? [size - 1 - index, 8] : [8, size - 15 + index])),
  ];
}

/** 對齊圖案的中心：第一個在 6，最後一個離邊 7 格，中間等距離（取偶數）。 */
export function alignmentCenters(version: number, size: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  // 第 32 版照公式會是 28，標準表格寫的是 26。
  const step = version === 32 ? 26 : Math.ceil((size - 13) / (count - 1) / 2) * 2;
  return [6, ...Array.from({ length: count - 1 }, (_, index) => size - 7 - (count - 2 - index) * step)];
}

/** 二進位多項式除法的餘數。 */
function remainder(value: number, divisor: number): number {
  const top = 31 - Math.clz32(divisor);
  for (let bit = 31 - Math.clz32(value); bit >= top; bit--) if ((value >>> bit) & 1) value ^= divisor << (bit - top);
  return value;
}

/** GF(256) 的指數與對數，生成多項式 x^8 + x^4 + x^3 + x^2 + 1。 */
export const EXP = new Uint8Array(510);
export const LOG = new Uint8Array(256);
for (let power = 0, value = 1; power < 255; power++) {
  EXP[power] = EXP[power + 255] = value;
  LOG[value] = power;
  value = (value << 1) ^ (value & 0x80 ? 0x11d : 0);
}
export const multiply = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** Reed–Solomon 修正用的位元組。 */
function checkWords(data: readonly number[], count: number): number[] {
  let generator = [1];
  for (let power = 0; power < count; power++) {
    generator = [...generator, 0].map((value, index) => value ^ multiply(generator[index - 1] ?? 0, EXP[power]));
  }
  const rest = [...data, ...Array<number>(count).fill(0)];
  for (let at = 0; at < data.length; at++) {
    const lead = rest[at];
    if (lead) generator.forEach((value, index) => { rest[at + index] ^= multiply(value, lead); });
  }
  return rest.slice(data.length);
}

export const MASKS: ReadonlyArray<(x: number, y: number) => boolean> = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** 越低越好掃：扣掉連續同色、2 × 2 同色、像定位圖案的花紋，以及深淺不平均（標準 7.8.3）。 */
function penalty(dark: Uint8Array, size: number): number {
  let total = 0;
  for (const [along, across] of [[1, size], [size, 1]]) {
    for (let line = 0; line < size; line++) {
      let run = 0;
      let last = -1;
      // 四周的留白也算淺色。
      let recent = 0;
      for (let at = 0; at < size + 4; at++) {
        const value = at < size ? dark[line * across + at * along] : 0;
        recent = ((recent << 1) | value) & 0x7ff;
        if (recent === 0b10111010000 || recent === 0b00001011101) total += 40;
        if (at >= size) continue;
        run = value === last ? run + 1 : 1;
        last = value;
        if (run === 5) total += 3;
        else if (run > 5) total++;
      }
    }
  }
  let darkCount = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = y * size + x;
      darkCount += dark[at];
      if (x + 1 < size && y + 1 < size && dark[at] === dark[at + 1] && dark[at] === dark[at + size] && dark[at] === dark[at + size + 1]) total += 3;
    }
  }
  return total + Math.floor(Math.abs((darkCount * 100) / size ** 2 - 50) / 5) * 10;
}

/** 這個版本能放幾個位元組的內容。 */
const dataWords = (words: number, version: number, level: QrLevel) => words - CHECK_WORDS[level][version - 1] * BLOCKS[level][version - 1];

/** 把文字做成 QR Code；自動用放得下的最小版本，不小於 `minVersion`。`mask` 只給測試用。 */
export function makeQrCode(text: string, least: QrLevel = 'M', { minVersion = 1, mask }: { minVersion?: number; mask?: number } = {}): QrCode {
  const content = readContent(text);
  for (let version = minVersion; version <= MAX_VERSION; version++) {
    const grid = new Grid(version);
    const path = grid.dataPath();
    const words = path.length >> 3;
    const countBits = content.countBits[version < 10 ? 0 : version < 27 ? 1 : 2];
    const needed = 4 + countBits + content.bits.length;
    const fits = (level: QrLevel) => needed <= dataWords(words, version, level) * 8;
    if (content.length >= 2 ** countBits || !fits(least)) continue;
    const level = [...QR_LEVELS].reverse().find((each) => QR_LEVELS.indexOf(each) >= QR_LEVELS.indexOf(least) && fits(each))!;

    const bits: number[] = [];
    pushBits(bits, content.mode, 4);
    pushBits(bits, content.length, countBits);
    for (const bit of content.bits) bits.push(bit);
    const room = dataWords(words, version, level);
    pushBits(bits, 0, Math.min(4, room * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = Array.from({ length: bits.length / 8 }, (_, index) => bits.slice(index * 8, index * 8 + 8).reduce((value, bit) => (value << 1) | bit, 0));
    for (let pad = 0; data.length < room; pad++) data.push(pad % 2 ? 0x11 : 0xec);

    return place(grid, path, level, data, mask);
  }
  throw new QrTooLong('內容太長，放不進 QR Code，請縮短');
}

/** 分成區塊、加上修正用的位元組，再交錯放進格子，並選最好掃的遮罩。 */
function place(grid: Grid, path: number[], level: QrLevel, data: number[], wanted?: number): QrCode {
  const { size, version, fixed } = grid;
  const count = BLOCKS[level][version - 1];
  const checks = CHECK_WORDS[level][version - 1];
  // 除不盡時，後面的區塊各多一個。
  const short = Math.floor(data.length / count);
  const longer = data.length % count;
  let from = 0;
  const blocks = Array.from({ length: count }, (_, index) => {
    const part = data.slice(from, from += short + (index >= count - longer ? 1 : 0));
    return { part, check: checkWords(part, checks) };
  });
  const stream: Array<{ block: number; index: number; value: number }> = [];
  const take = (key: 'part' | 'check', length: number, start: (part: number[]) => number) => {
    for (let index = 0; index < length; index++) {
      blocks.forEach((each, block) => {
        if (index < each[key].length) stream.push({ block, index: start(each.part) + index, value: each[key][index] });
      });
    }
  };
  take('part', short + 1, () => 0);
  take('check', checks, (part) => part.length);

  const plain = grid.dark;
  path.forEach((at, order) => {
    const word = stream[order >> 3];
    // 最後湊不滿一個位元組的幾格留白。
    plain[at] = word ? (word.value >>> (7 - (order % 8))) & 1 : 0;
  });
  const orderOf = new Map(path.map((at, order) => [at, order]));

  let best: { dark: Uint8Array; score: number } | null = null;
  for (const [index, flips] of MASKS.entries()) {
    if (wanted !== undefined && index !== wanted) continue;
    grid.writeFormat(level, index);
    const dark = plain.slice();
    for (const at of path) if (flips(at % size, Math.floor(at / size))) dark[at] ^= 1;
    const score = penalty(dark, size);
    if (!best || score < best.score) best = { dark, score };
  }
  const { dark } = best!;
  return {
    size, version, level, correctable: Math.floor(checks / 2),
    isDark: (x, y) => x >= 0 && y >= 0 && x < size && y < size && dark[y * size + x] === 1,
    codewordAt(x, y) {
      const at = y * size + x;
      const word = fixed[at] ? undefined : stream[orderOf.get(at)! >> 3];
      return word ? { block: word.block, index: word.index } : null;
    },
  };
}
