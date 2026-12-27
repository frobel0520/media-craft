import { middleOf } from './pdf-figures';
import type { Letter, LetterLook, PageContent, Shape, Area } from './page-marks';
import { clean, spaceBetween, type TextPiece } from './pdf-text';

export type FontKind = 'sans' | 'serif' | 'mono' | 'kai';
/** 一段字的樣子，用 Word 分得出來的項目描述。 */
export interface TextLook {
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  /** `#rrggbb`。 */
  color: string;
  font: FontKind;
  raised: 'super' | 'sub' | null;
  link: string | null;
  /** 原本的字型名稱與是不是直書；轉成 PowerPoint 時才記。 */
  face?: string;
  vertical?: boolean;
}
export const PLAIN: TextLook = { size: 11, bold: false, italic: false, underline: false, strike: false, color: '#000000', font: 'sans', raised: null, link: null };
export const sameLook = (a: TextLook, b: TextLook) => (Object.keys(a) as Array<keyof TextLook>).every((key) => a[key] === b[key]);

/** 字型的名稱常常看得出是哪一類；看不出來時用 PDF 記的分類。 */
export function fontKind({ name = '', fallbackName }: LetterLook['font']): FontKind {
  if (/kai|楷/i.test(name)) return 'kai';
  if (/courier|consol|mono(?!type)|nimbusmon|menlo|typewriter|inconsolata|cmtt|sftt|lmmono/i.test(name) && !/CJK/i.test(name)) return 'mono';
  if (/sans|gothic|hei|arial|helvet|calibri|verdana|tahoma|segoe|roboto|inter(?!n)|黑|圓/i.test(name)) return 'sans';
  if (/ming|song|serif|times|roman|nimbusrom|georgia|garamond|cambria|palatino|bookman|century|minion|libertine|charter|宋|明|cm(?:r|ti|bx|sl|mi|sy)\d|sf(?:rm|ti|bx)\d/i.test(name)) return 'serif';
  return fallbackName === 'serif' ? 'serif' : fallbackName === 'monospace' && !/CJK/i.test(name) ? 'mono' : 'sans';
}
const HEAVY = /bold|black|heavy|demi|medi(?!um)|(?:cm|sf)bx|(?:^|[-_ ])(?:w[6-9]|bd)$|粗|特黑/i;
const SLANTED = /ital|oblique|slanted|(?:cm|sf)(?:ti|sl)\d/i;

/** 常見的符號字型把項目符號放在自己的位置，換成看得懂的字。 */
const SYMBOLS: Record<string, string> = { '\uf0b7': '•', '\uf0a7': '▪', '\uf0d8': '➢', '\uf0fc': '✓', '\uf076': '❖', '\uf0a8': '□', '\uf0fe': '☑', '\uf0e0': '→', '\uf0e8': '➔' };
const readable = (text: string) => clean(text.replace(/[\uf000-\uf0ff]/g, (letter) => SYMBOLS[letter] ?? '•'));

const brightness = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = parseInt(color.slice(at, at + 2), 16) / 255;
    return value <= 0.04 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [low, high] = [brightness(a), brightness(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
};

/** 文字後面可能有的底色。 */
export const fillsOf = ({ shapes }: PageContent) => shapes.filter(({ kind, color, left, right, top, bottom }) => (kind === 'box' || kind === 'path') && color && right - left > 6 && bottom - top > 6);
export type Panel = Area & { color: string };
/** 這個位置後面是什麼底色；白色與沒有底色是 null。 */
export function panelAt(fills: readonly Shape[], x: number, y: number): Panel | null {
  for (let at = fills.length - 1; at >= 0; at--) {
    const { left, right, top, bottom, color } = fills[at]!;
    if (x >= left && x <= right && y >= top && y <= bottom) return color && contrast(color, '#ffffff') > 1.02 ? { left, right, top, bottom, color } : null;
  }
  return null;
}

/** 填空的底線上沒有字，用這個字佔位置，寫進文件時換成有底線的空白。 */
export const BLANK = '\ufffb';
/** 帶著樣子的一段字，交給 `readPage` 排順序。 */
export interface StyledPiece extends TextPiece { look: TextLook }

/** 底線畫在字的下面，離字很近。 */
const under = (at: number, { y, size }: Pick<Letter, 'y' | 'size'>) => at > y + size * 0.02 && at < y + size * 0.25;

/** 一頁的字接成一段一段；字型、顏色、大小或底線不同就分開。 */
export function toPieces({ across }: Pick<PageContent, 'across'>, links: ReadonlyArray<Area & { url: string }>, letters: readonly Letter[], fills: readonly Shape[], /** 文字後面的照片；不知道是什麼顏色，文字照原本的顏色。 */ photos: readonly Area[] = [], faces = false): StyledPiece[] {
  const looks = new Map<LetterLook | undefined, Pick<TextLook, 'bold' | 'italic' | 'color' | 'font' | 'face' | 'vertical'>>();
  const baseLook = (look: LetterLook | undefined) => {
    let known = looks.get(look);
    if (!known) {
      const font = look?.font ?? {};
      const name = font.name ?? '';
      known = { bold: Boolean(font.bold || font.black || look?.outlined || HEAVY.test(name)), italic: Boolean(font.italic || SLANTED.test(name)), color: look?.color ?? '#000000', font: fontKind(font), ...(faces && { face: name, vertical: Boolean(font.vertical) }) };
      looks.set(look, known);
    }
    return known;
  };
  const rules = across.filter(({ from, to }) => to - from > 3).sort((a, b) => a.at - b.at);
  const rulesNear = (top: number, bottom: number) => {
    let [low, high] = [0, rules.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (rules[middle]!.at < top) low = middle + 1;
      else high = middle;
    }
    const found: typeof rules = [];
    for (let at = low; at < rules.length && rules[at]!.at <= bottom; at++) found.push(rules[at]!);
    return found;
  };
  const crossed = ({ x, y, width, size, angle }: Letter, up: number, down: number) => angle === 0 && rulesNear(y - size * up, y + size * down).some(({ from, to }) => from <= x + width * 0.4 && to >= x + width * 0.6);
  const pieces: StyledPiece[] = [];
  let last: { letter: Letter; key: string } | null = null;
  for (const letter of letters) {
    const text = readable(letter.text);
    if (!text) continue;
    const underline = crossed(letter, -0.02, 0.25);
    if (!text.trim()) {
      // 有底線的空白是要填的格子，最後再一起處理。
      if (underline) last = null;
      const before = pieces.at(-1);
      // 程式碼的空白有幾個就是幾個。
      if (last && before?.look.font === 'mono' && /\s$/.test(before.text)) before.text = `${before.text.trimEnd()}${'\u00a0'.repeat(before.text.length - before.text.trimEnd().length + 1)}`;
      else if (last && before && (!/\s$/.test(before.text) || (letter.width > letter.size * 0.15 && letter.x > last.letter.x + last.letter.width - letter.size * 0.1))) before.text += letter.text === '\u3000' || letter.width > letter.size * 0.8 ? '\u3000' : ' ';
      if (last) last.letter = { ...last.letter, width: letter.x + letter.width - last.letter.x, space: letter.space };
      continue;
    }
    const [x, y] = middleOf(letter);
    const look: TextLook = {
      size: Math.round(letter.size * 2) / 2, ...baseLook(letter.look), underline, strike: crossed(letter, 0.42, -0.18), raised: null,
      link: links.find((link) => x >= link.left && x <= link.right && y >= link.top && y <= link.bottom)?.url ?? null,
    };
    const behind = panelAt(fills, x, y)?.color ?? '#ffffff';
    const onPhoto = photos.some((area) => x >= area.left && x <= area.right && y >= area.top && y <= area.bottom);
    if (!onPhoto && contrast(look.color, behind) < 1.5) look.color = brightness(behind) > 0.2 ? '#000000' : '#ffffff';
    const key = JSON.stringify(look);
    const [cos, sin] = [Math.cos((letter.angle * Math.PI) / 180), Math.sin((letter.angle * Math.PI) / 180)];
    const gap = last ? (letter.x - last.letter.x) * cos + (letter.y - last.letter.y) * sin - last.letter.width : 0;
    const off = last ? Math.abs((letter.y - last.letter.y) * cos - (letter.x - last.letter.x) * sin) : 0;
    const open = pieces.at(-1);
    if (last && open && last.key === key && Math.abs(last.letter.angle - letter.angle) < 0.5 && off < letter.size * 0.05 && gap > -letter.size * 0.3 && gap < letter.size * 0.9) {
      open.text += spaceBetween(open.text, text, gap - (last.letter.space ?? 0), letter.size) + text;
      open.width = (letter.x - open.x) * cos + (letter.y - open.y) * sin + letter.width;
    } else pieces.push({ text, x: letter.x, y: letter.y, width: letter.width, size: letter.size, angle: letter.angle, look });
    last = { letter, key };
  }
  return [...pieces, ...blanksOf(rules, pieces)];
}

/** 「姓名：＿＿＿」「＿＿年＿＿月」這種要填的底線：同一行有字，線的上面卻空著。 */
function blanksOf(rules: PageContent['across'], pieces: readonly StyledPiece[]): StyledPiece[] {
  const level = pieces.filter(({ angle }) => angle === 0).sort((a, b) => a.y - b.y);
  return rules.flatMap(({ at, from, to }): StyledPiece[] => {
    const row = level.filter((piece) => under(at, piece)).sort((a, b) => a.x - b.x);
    const near = row.find((piece) => piece.x - to < piece.size * 1.5 && from - (piece.x + piece.width) < piece.size * 1.5);
    if (!near) return [];
    const { size, y } = near;
    const gaps: Array<[number, number]> = [];
    let start = from;
    for (const { x, width } of row) {
      if (x + width <= start || x >= to) continue;
      if (x > start) gaps.push([start, x]);
      start = x + width;
    }
    if (to > start) gaps.push([start, to]);
    return gaps.filter(([left, right]) => right - left > size * 0.45).map(([left, right]) => ({
      text: BLANK.repeat(Math.min(200, Math.max(1, Math.round((right - left) / (size * 0.27))))), x: left, y, width: right - left, size, angle: 0, look: { ...near.look, underline: true, strike: false, link: null },
    }));
  });
}
