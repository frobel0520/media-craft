import type { Barcode } from './barcode';
import type { Label } from './label-content';
import type { QrCode } from './qr-code';
import { darkRuns } from './qr-image';

/** 一張貼紙畫什麼。單位都是公釐，左上角為原點。 */
export interface Rect { x: number; y: number; width: number; height: number }
export interface Words { text: string; /** 基線的位置。 */ x: number; y: number; size: number; bold: boolean; align: 'left' | 'center' }
export interface LabelArt {
  rects: Rect[];
  words: Words[];
  /** 最細的一條或一格有多寬；沒有條碼時是 0。 */
  finest: number;
}

/** 字級 1 公釐時，這段字有多寬。 */
export type Measure = (text: string, bold: boolean) => number;

export interface LabelLook {
  width: number;
  height: number;
  /** 內容離邊至少多遠。 */
  edge: { x: number; y: number };
  /** 印表機一點有多大；條的寬度取整數倍，邊緣才會銳利。 */
  dot: number;
  /** 在條碼下面印出號碼。 */
  showCode: boolean;
}

/** 掃得到的最小寬度。 */
export const LEAST_BAR = 0.19;
export const LEAST_CELL = 0.3;

const LINE_HEIGHT = 1.3;
/** 字的基線在一行裡的高度。 */
const BASELINE = 0.98;
const LEAST_TEXT = 1.2;

/** 太長就換行：中文每個字都能斷，英文與數字盡量不拆開。 */
export function wrap(text: string, most: number, bold: boolean, measure: Measure): string[] {
  const lines: string[] = [];
  let line = '';
  for (const piece of text.match(/[\u0021-\u024f]+|\s+|./gu) ?? []) {
    if (measure((line + piece).trimEnd(), bold) <= most) {
      line += piece;
      continue;
    }
    if (line.trim()) lines.push(line.trimEnd());
    line = '';
    // 一個字串就比整行長，只好拆開。
    for (const letter of piece.trimStart()) {
      if (line && measure(line + letter, bold) > most) {
        lines.push(line);
        line = '';
      }
      line += letter;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

/** 一行放得下時，字比這個小才考慮換行。 */
const SMALL = 3.2;

/** 在範圍裡放得下的最大字級。第一段是粗體，每段至少占一行；短的盡量不換行。 */
function fitWords(paragraphs: readonly string[], box: Rect, { most, align, measure }: { most: number; align: Words['align']; measure: Measure }): Words[] {
  if (!paragraphs.length || box.width <= 0 || box.height <= 0) return [];
  const attempt = (size: number) => paragraphs.flatMap((text, index) => (
    wrap(text, box.width / size, index === 0, measure).map((line) => ({ text: line, bold: index === 0 }))));
  const longest = (split: RegExp) => Math.max(...paragraphs.flatMap((text, index) => text.split(split).map((piece) => measure(piece, index === 0))));
  const oneLine = Math.min(most, box.width / longest(/$^/), box.height / (paragraphs.length * LINE_HEIGHT));
  // 換行時，英文與數字也不要拆開；真的太長才拆。
  const unbroken = Math.max(LEAST_TEXT * 1.5, box.width / longest(/\s+|(?<=[^\u0021-\u024f])|(?=[^\u0021-\u024f])/));
  let [low, high] = [LEAST_TEXT, Math.max(LEAST_TEXT, Math.min(most, SMALL * 1.2, unbroken))];
  for (let round = 0; round < 14; round++) {
    const middle = round ? (low + high) / 2 : high;
    if (attempt(middle).length * middle * LINE_HEIGHT <= box.height) low = middle;
    else high = middle;
  }
  if (oneLine >= SMALL || oneLine * 1.2 >= low) low = Math.max(oneLine, LEAST_TEXT);
  const lines = attempt(low);
  const shown = lines.slice(0, Math.max(1, Math.floor(box.height / (low * LINE_HEIGHT) + 1e-6)));
  const top = box.y + (box.height - shown.length * low * LINE_HEIGHT) / 2;
  return shown.map(({ text, bold }, index) => ({
    text, bold, size: low, align, x: align === 'center' ? box.x + box.width / 2 : box.x, y: top + (index * LINE_HEIGHT + BASELINE) * low,
  }));
}

/** 差不到 5% 點就算放得下，不然剛好差一點點就要小一號。 */
const snap = (value: number, dot: number) => Math.max(1, Math.floor(value / dot + 0.05)) * dot;
const onDot = (value: number, dot: number) => Math.round(value / dot) * dot;

function drawQr(qr: QrCode, lines: readonly string[], { width, height, edge, dot }: LabelLook, measure: Measure): LabelArt {
  // 四周要留 4 格白，貼紙的邊也算。
  const cellFor = (room: number) => Math.min(room / (qr.size + 8), (room - 2 * edge.y) / qr.size);
  const beside = lines.length > 0 && width >= height * 1.5;
  const wordsTall = lines.length && !beside ? Math.min(height * 0.3, Math.max(height * 0.16, 2.6) * lines.length) : 0;
  const cell = snap(cellFor(Math.min(beside ? width * 0.6 : width, height - wordsTall)), dot);
  const side = cell * qr.size;
  const [quietX, quietY] = [Math.max(edge.x, cell * 4), Math.max(edge.y, cell * 4)];
  const x = onDot(beside ? quietX : (width - side) / 2, dot);
  const y = onDot(wordsTall ? Math.max(quietY, (height - wordsTall - side) / 2) : (height - side) / 2, dot);
  const rects = darkRuns(qr, null).map((run) => ({ x: x + run.x * cell, y: y + run.y * cell, width: run.length * cell, height: cell }));
  const box = beside
    ? { x: x + side + cell * 4, y: edge.y, width: width - x - side - cell * 4 - edge.x, height: height - 2 * edge.y }
    : { x: edge.x, y: y + side + cell * 4, width: width - 2 * edge.x, height: height - edge.y - (y + side + cell * 4) };
  return { rects, finest: cell, words: fitWords(lines, box, { most: beside ? 6 : 5, align: beside ? 'left' : 'center', measure }) };
}

/** 號碼的高度，以及兩側護線多伸的長度；單位是最細那一條。 */
const DIGITS = 11;
const GUARD = 5;

function drawBarcode(code: Barcode, lines: readonly string[], { width, height, edge, dot, showCode }: LabelLook, measure: Measure): LabelArt {
  const [before, after] = code.quiet;
  const bar = snap(Math.min(0.5, width / (before + code.width + after), (width - 2 * edge.x) / code.width), dot);
  const digits = showCode ? DIGITS * bar : 0;
  const wordsTall = lines.length ? Math.min(height * 0.4, Math.max(height * 0.16, 2.6) * lines.length) : 0;
  const tall = Math.min(height - 2 * edge.y - digits - wordsTall, code.width * bar * 0.6);
  const top = onDot(edge.y + wordsTall + (height - 2 * edge.y - digits - wordsTall - tall) / 2, dot);
  // 左右要留的白不一樣寬，放在中間時兩邊都要夠。
  const spare = width - code.width * bar;
  const x = onDot(Math.min(Math.max(spare / 2, Math.min(before * bar, spare)), Math.max(0, spare - after * bar)), dot);
  return {
    finest: bar,
    rects: code.bars.map((one) => ({ x: x + one.x * bar, y: top, width: one.width * bar, height: tall + (one.tall && showCode ? GUARD * bar : 0) })),
    words: [
      ...fitWords(lines, { x: edge.x, y: Math.max(edge.y, top - wordsTall), width: width - 2 * edge.x, height: Math.min(wordsTall, top - edge.y) }, { most: 5, align: 'center', measure }),
      ...(showCode ? code.letters.filter(({ letter }) => letter !== ' ').map(({ letter, x: at, room }): Words => (
        { text: letter, x: x + at * bar, y: top + tall + 9.5 * bar, size: room * 1.35 * bar, bold: false, align: 'center' })) : []),
    ],
  };
}

/** 一張貼紙的內容怎麼放。 */
export function designLabel({ qr, barcode, lines }: Label, look: LabelLook, measure: Measure): LabelArt {
  const { width, height, edge } = look;
  if (qr) return drawQr(qr, lines, look, measure);
  if (barcode) return drawBarcode(barcode, lines, look, measure);
  // 只有字的時候多留一點白，比較好看。
  const [x, y] = [Math.max(edge.x, width * 0.06), Math.max(edge.y, height * 0.1)];
  const box = { x, y, width: width - 2 * x, height: height - 2 * y };
  return { rects: [], finest: 0, words: fitWords(lines, box, { most: Math.min(14, height * 0.35), align: 'center', measure }) };
}

/** 條碼太細時的提醒；沒問題時是空字串。 */
export function sizeProblem(arts: readonly LabelArt[], kind: 'qr' | 'barcode' | 'text'): string {
  const least = kind === 'qr' ? LEAST_CELL : LEAST_BAR;
  const small = kind === 'text' ? 0 : arts.filter(({ finest }) => finest < least - 1e-6).length;
  return small ? `${arts.length > 1 ? `有 ${small} 種` : ''}條碼印出來太小，可能掃不到。請換大一點的貼紙，或把內容縮短。` : '';
}
