import { decodePDFRawStream, PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFStream, PDFString, type PDFContext, type PDFObject } from 'pdf-lib';
import { numbersOf, readFunction } from './pdf-function';

const name = (value: string) => PDFName.of(value);
const unit = (value: number) => Math.min(1, Math.max(0, value));

/** 看起來的明暗：綠色最亮，藍色最暗。 */
export const grayOfRgb = (red: number, green: number, blue: number) => unit(0.299 * unit(red) + 0.587 * unit(green) + 0.114 * unit(blue));

/** 印滿青、洋紅、黃以及兩兩、三種相疊時，看起來的明暗；依序是白、青、洋紅、青＋洋紅、黃、青＋黃、洋紅＋黃、三種。 */
const INKS = [1, 0.507, 0.339, 0.232, 0.856, 0.418, 0.358, 0.21];

/** 印刷的墨水。黑色墨水的濃淡直接就是灰階，列印結果不變。 */
export function grayOfCmyk(cyan: number, magenta: number, yellow: number, black: number): number {
  const [c, m, y] = [unit(cyan), unit(magenta), unit(yellow)];
  let gray = 0;
  for (let mix = 0; mix < 8; mix++) gray += INKS[mix]! * (mix & 1 ? c : 1 - c) * (mix & 2 ? m : 1 - m) * (mix & 4 ? y : 1 - y);
  return unit(gray * (1 - unit(black)));
}

/** 一種顏色的寫法，以及怎麼換成灰階。 */
export interface ColorSpace {
  kind: 'gray' | 'rgb' | 'cmyk' | 'other';
  /** 一個顏色寫成幾個數字。 */
  count: number;
  /** 剛選用這種寫法時的顏色。 */
  initial: number[];
  /** 圖片的數值要放大到的範圍，預設都是 0 到 1。 */
  range?: number[];
  toGray(color: readonly number[]): number;
  /** 編號的色盤：每一號的灰階，0 到 255。 */
  palette?: Uint8Array;
}

export const GRAY: ColorSpace = { kind: 'gray', count: 1, initial: [0], toGray: ([value = 0]) => unit(value) };
export const RGB: ColorSpace = { kind: 'rgb', count: 3, initial: [0, 0, 0], toGray: ([r = 0, g = 0, b = 0]) => grayOfRgb(r, g, b) };
export const CMYK: ColorSpace = { kind: 'cmyk', count: 4, initial: [0, 0, 0, 1], toGray: ([c = 0, m = 0, y = 0, k = 0]) => grayOfCmyk(c, m, y, k) };

const DEVICE: Record<string, ColorSpace> = { DeviceGray: GRAY, CalGray: GRAY, G: GRAY, DeviceRGB: RGB, CalRGB: RGB, RGB, DeviceCMYK: CMYK, CMYK };

export const bytesOf = (value: PDFObject | undefined): Uint8Array | null => (
  value instanceof PDFRawStream ? decodePDFRawStream(value).decode() : value instanceof PDFString || value instanceof PDFHexString ? value.asBytes() : null
);

/** 認出顏色的寫法；`named` 是頁面資源裡取過名字的。圖樣與看不懂的是 null。 */
export function readSpace(value: PDFObject | undefined, context: PDFContext, named?: PDFDict, depth = 0): ColorSpace | null {
  const space = value && context.lookup(value);
  if (!space || depth > 6) return null;
  if (space instanceof PDFName) {
    const device = DEVICE[space.decodeText()];
    return device ?? (named?.has(space) ? readSpace(named.get(space), context, undefined, depth + 1) : null);
  }
  if (!(space instanceof PDFArray) || !space.size()) return null;
  const first = context.lookup(space.get(0));
  if (!(first instanceof PDFName)) return null;
  const kind = first.decodeText();
  if (DEVICE[kind]) return DEVICE[kind]!;
  const part = (index: number) => (index < space.size() ? space.get(index) : undefined);
  if (kind === 'ICCBased') {
    const profile = context.lookup(part(1)!);
    const count = profile instanceof PDFStream ? profile.dict.lookup(name('N')) : undefined;
    return count instanceof PDFNumber ? { 1: GRAY, 3: RGB, 4: CMYK }[count.asNumber()] ?? null : null;
  }
  if (kind === 'Lab') return readLab(context.lookup(part(1)!), context);
  if (kind === 'Indexed' || kind === 'I') return readIndexed(space, context, named, depth);
  if (kind === 'Separation' || kind === 'DeviceN') {
    const names = context.lookup(part(1)!);
    const base = readSpace(part(2), context, named, depth + 1);
    const convert = readFunction(part(3), context);
    if (!base || !convert) return null;
    const count = kind === 'DeviceN' && names instanceof PDFArray ? names.size() : 1;
    return { kind: 'other', count, initial: Array.from({ length: count }, () => 1), toGray: (color) => base.toGray(convert(color)) };
  }
  return null;
}

function readLab(value: PDFObject | undefined, context: PDFContext): ColorSpace | null {
  if (!(value instanceof PDFDict)) return null;
  const range = numbersOf(value.get(name('Range')), context) ?? [-100, 100, -100, 100];
  // L 就是亮度，換成螢幕用的曲線即可。
  const toGray = ([light = 0]: readonly number[]) => {
    const part = (Math.min(100, Math.max(0, light)) + 16) / 116;
    const linear = part > 6 / 29 ? part ** 3 : 3 * (6 / 29) ** 2 * (part - 4 / 29);
    return unit(linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055);
  };
  return { kind: 'other', count: 3, initial: [0, 0, 0], range: [0, 100, ...range], toGray };
}

function readIndexed(space: PDFArray, context: PDFContext, named: PDFDict | undefined, depth: number): ColorSpace | null {
  const base = readSpace(space.get(1), context, named, depth + 1);
  const last = context.lookup(space.get(2));
  const table = bytesOf(context.lookup(space.get(3)));
  if (!base || base.palette || !(last instanceof PDFNumber) || !table) return null;
  const { count, range } = base;
  const palette = Uint8Array.from({ length: Math.min(255, Math.max(0, last.asNumber())) + 1 }, (_, index) => {
    const color = Array.from({ length: count }, (_each, at) => {
      const part = (table[index * count + at] ?? 0) / 255;
      return range ? range[at * 2]! + part * (range[at * 2 + 1]! - range[at * 2]!) : part;
    });
    return Math.round(base.toGray(color) * 255);
  });
  return { kind: base.kind === 'gray' ? 'gray' : 'other', count: 1, initial: [0], palette, toGray: ([index = 0]) => palette[Math.min(palette.length - 1, Math.max(0, Math.round(index)))]! / 255 };
}
