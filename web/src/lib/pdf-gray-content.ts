import { CMYK, GRAY, RGB, type ColorSpace } from './pdf-gray-space';
import { joinBytes } from './png';

/** 圖樣；沒有顏色的圖樣要另外指定顏色，`under` 是那個顏色的寫法。 */
export type PatternSpace = { pattern: true; under: ColorSpace | null };
/** 目前選用的寫法；`unknown` 是看不懂，`inherited` 是外面決定的。 */
type Current = ColorSpace | PatternSpace | 'unknown' | 'inherited';

export interface GrayContent {
  bytes: Uint8Array;
  /** 有沒有改到東西。 */
  changed: boolean;
  /** 換掉的顏色裡有沒有真正的彩色；只是換個寫法的黑、白、灰不算。 */
  colored: boolean;
  /** 所有顏色都換掉了；有看不懂的寫法時是 false。 */
  complete: boolean;
  /** 用到的名稱：圖片與表單、圖樣、漸層、字型。 */
  used: Record<'XObject' | 'Pattern' | 'Shading' | 'Font', Set<string>>;
  /** 結束時少了幾個 q、多了幾個 q。 */
  missing: number;
  open: number;
}

const SPACES = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITERS = new Set([...'()<>[]{}/%'].map((letter) => letter.charCodeAt(0)));
const isRegular = (byte: number | undefined) => byte !== undefined && !SPACES.has(byte) && !DELIMITERS.has(byte);

export const formatNumber = (value: number) => String(Number(value.toFixed(4)));

/** 名稱裡的 `#20` 是空白。 */
const readName = (text: string) => text.replace(/#([\dA-Fa-f]{2})/g, (_, code: string) => String.fromCharCode(parseInt(code, 16)));

interface Token {
  start: number;
  end: number;
  type: 'number' | 'name' | 'word' | 'other';
  text: string;
}

class Reader {
  at = 0;
  constructor(readonly bytes: Uint8Array) {}

  text(start: number, end: number): string {
    let text = '';
    for (let at = start; at < end; at++) text += String.fromCharCode(this.bytes[at]!);
    return text;
  }

  next(): Token | null {
    const { bytes } = this;
    for (;;) {
      while (this.at < bytes.length && SPACES.has(bytes[this.at]!)) this.at++;
      if (bytes[this.at] !== 0x25) break;
      while (this.at < bytes.length && bytes[this.at] !== 10 && bytes[this.at] !== 13) this.at++;
    }
    if (this.at >= bytes.length) return null;
    const start = this.at;
    const first = bytes[this.at++]!;
    let type: Token['type'] = 'other';
    if (first === 0x28) {
      for (let depth = 1; depth && this.at < bytes.length; this.at++) {
        const byte = bytes[this.at];
        if (byte === 0x5c) this.at++;
        else if (byte === 0x28) depth++;
        else if (byte === 0x29) depth--;
      }
    } else if (first === 0x3c && bytes[this.at] !== 0x3c) {
      while (this.at < bytes.length && bytes[this.at++] !== 0x3e);
    } else if ((first === 0x3c || first === 0x3e) && bytes[this.at] === first) this.at++;
    else if (first === 0x2f || isRegular(first)) {
      while (isRegular(bytes[this.at])) this.at++;
      type = first === 0x2f ? 'name' : 'word';
    }
    const end = this.at;
    if (type === 'other') return { start, end, type, text: '' };
    const text = this.text(start, end);
    if (type === 'name') return { start, end, type, text: readName(text.slice(1)) };
    return { start, end, type: /^[+-]*[\d.]+(-\d*)?$/.test(text) ? 'number' : 'word', text };
  }

  /** 直接寫在內容裡的圖片：回傳設定與資料，並跳到後面。 */
  image(): InlineImage {
    const { bytes } = this;
    const from = this.at;
    let token = this.next();
    while (token && !(token.type === 'word' && token.text === 'ID')) token = this.next();
    const settings = bytes.subarray(from, token?.start ?? bytes.length);
    const start = this.at + 1;
    // 資料裡也可能出現 EI，後面接著像內容的文字才算結束。
    for (let at = start; at < bytes.length; at++) {
      if (bytes[at] !== 0x45 || bytes[at + 1] !== 0x49 || !(SPACES.has(bytes[at - 1]!) || bytes[at - 1] === 0x3e) || isRegular(bytes[at + 2])) continue;
      if (!bytes.subarray(at + 2, at + 14).every((byte) => SPACES.has(byte) || (byte >= 32 && byte < 127))) continue;
      this.at = at + 2;
      return { settings, data: bytes.subarray(start, at) };
    }
    this.at = bytes.length;
    return { settings, data: bytes.subarray(start) };
  }
}

export interface InlineImage {
  settings: Uint8Array;
  data: Uint8Array;
}

/** 黑、白、灰；特別色等其他寫法一律當成有顏色。 */
export const isNeutral = ({ kind }: ColorSpace, values: readonly number[]): boolean => (
  kind === 'gray' || (kind === 'rgb' && values.every((value) => value === values[0])) || (kind === 'cmyk' && values.slice(0, 3).every((value) => !value))
);

const LETTERS = new TextEncoder();
const byCount = (count: number) => ({ 1: GRAY, 3: RGB, 4: CMYK })[count];

/**
 * 把內容裡每個指定顏色的指令換成灰階，其他位元組都不動。
 * `keep`：把直接寫在內容裡的彩色圖片搬到資源清單，回傳取的名字；本來就沒有顏色的回傳空字串，沒辦法搬時是 null。
 */
export function grayContent(
  bytes: Uint8Array, begins: 'gray' | 'inherited', lookup: (name: string) => ColorSpace | PatternSpace | null, keep: (image: InlineImage) => string | null = () => null,
): GrayContent {
  const reader = new Reader(bytes);
  const result: GrayContent = {
    bytes, changed: false, colored: false, complete: true, missing: 0, open: 0, used: { XObject: new Set(), Pattern: new Set(), Shading: new Set(), Font: new Set() },
  };
  const parts: Uint8Array[] = [];
  let copied = 0;
  const replace = (start: number, end: number, text: string) => {
    parts.push(bytes.subarray(copied, start), LETTERS.encode(text));
    copied = end;
    result.changed = true;
  };
  /** 換成灰階後的寫法。 */
  const shade = (space: ColorSpace, values: readonly number[]) => {
    if (!isNeutral(space, values)) result.colored = true;
    return formatNumber(space.toGray(values));
  };
  const start: Current = begins === 'gray' ? GRAY : 'inherited';
  let state: { fill: Current; stroke: Current } = { fill: start, stroke: start };
  const saved: Array<typeof state> = [];
  let operands: Token[] = [];

  const numbers = () => operands.filter(({ type }) => type === 'number').map(({ text }) => Number.parseFloat(text.replace(/^[+-]*(?=-)/, '')) || 0);
  const from = (word: Token) => operands[0]?.start ?? word.start;

  for (let token = reader.next(); token; token = reader.next()) {
    if (token.type !== 'word') {
      operands.push(token);
      continue;
    }
    const { text: word } = token;
    const stroke = word === word.toUpperCase();
    const target = stroke ? 'stroke' : 'fill';
    const command = stroke ? 'G' : 'g';
    const last = operands.at(-1);
    switch (word) {
      case 'q': saved.push({ ...state }); break;
      case 'Q':
        if (saved.length) state = saved.pop()!;
        else result.missing++;
        break;
      case 'g': case 'G': state[target] = GRAY; break;
      case 'rg': case 'RG': case 'k': case 'K': {
        const space = word.length === 2 ? RGB : CMYK;
        state[target] = space;
        replace(from(token), token.end, `${shade(space, numbers())} ${command}`);
        break;
      }
      case 'cs': case 'CS': {
        const space = last?.type === 'name' ? (last.text === 'Pattern' ? { pattern: true as const, under: null } : lookup(last.text)) : null;
        state[target] = space ?? 'unknown';
        if (!space) result.complete = false;
        else if (!('pattern' in space)) replace(from(token), token.end, `${shade(space, space.initial)} ${command}`);
        break;
      }
      case 'sc': case 'scn': case 'SC': case 'SCN': {
        const values = numbers();
        if (last?.type === 'name') result.used.Pattern.add(last.text);
        let space = state[target];
        if (space === 'unknown') break;
        if (space === 'inherited' || ('pattern' in space && last?.type !== 'name')) {
          const guess = last?.type === 'name' ? undefined : byCount(values.length);
          if (!guess) break;
          space = guess;
        }
        if ('pattern' in space) {
          if (!values.length) break;
          if (!space.under) { result.complete = false; break; }
          replace(from(token), last!.start, `${shade(space.under, values)} `);
        } else replace(from(token), token.end, `${shade(space, values)} ${command}`);
        break;
      }
      case 'Do': if (last?.type === 'name') result.used.XObject.add(last.text); break;
      case 'sh': if (last?.type === 'name') result.used.Shading.add(last.text); break;
      case 'Tf': for (const { type, text } of operands) if (type === 'name') result.used.Font.add(text); break;
      case 'BI': {
        const moved = keep(reader.image());
        if (moved === null) result.complete = false;
        else if (moved) {
          result.used.XObject.add(moved);
          replace(token.start, reader.at, `/${moved} Do`);
        }
        break;
      }
      default:
    }
    operands = [];
  }
  result.open = saved.length;
  if (result.changed) result.bytes = joinBytes([...parts, bytes.subarray(copied)]);
  return result;
}
