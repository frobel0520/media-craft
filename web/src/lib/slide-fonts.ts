import type { FontKind, TextLook } from './pdf-looks';
import { WIDE } from './pdf-text';

const LATIN: Record<FontKind, string> = { sans: 'Arial', serif: 'Times New Roman', mono: 'Courier New', kai: 'Times New Roman' };
const EAST: Record<FontKind, string> = { sans: '微軟正黑體', serif: '新細明體', mono: '細明體', kai: '標楷體' };
/** Office、Windows 或 Mac 內建的字型照原本的名稱，其他的用最接近的代替。 */
const KNOWN: ReadonlyArray<readonly [match: RegExp, name: string]> = [
  [/^(calibri|carlito)/i, 'Calibri'], [/^(cambria|caladea)/i, 'Cambria'], [/^verdana/i, 'Verdana'], [/^georgia/i, 'Georgia'], [/^tahoma/i, 'Tahoma'], [/^segoeui/i, 'Segoe UI'], [/^trebuchet/i, 'Trebuchet MS'],
  [/^centurygothic/i, 'Century Gothic'], [/^garamond/i, 'Garamond'], [/^impact/i, 'Impact'], [/^consolas/i, 'Consolas'], [/^comicsans/i, 'Comic Sans MS'], [/^arial-?narrow/i, 'Arial Narrow'],
];
const sameFace = (look: TextLook) => {
  const name = (look.face ?? '').replace(/^[A-Z]{6}\+/, '').replace(/\s/g, '');
  return KNOWN.find(([match]) => match.test(name))?.[1];
};
/** 投影片上用的字型；中文和英文各一種。 */
export const slideFonts = (look: TextLook) => ({ latin: sameFace(look) ?? LATIN[look.font], east: EAST[look.font] });

/** 空白到 `~` 每個字有多寬，單位是字級的千分之一；用來算換了字型之後一行有多寬。 */
const WIDTHS = {
  sans: '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584',
  sansBold: '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584',
  serif: '250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541',
  serifBold: '250 333 555 500 500 1000 833 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930 722 667 722 722 667 611 778 778 389 500 778 667 944 722 778 611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 556 444 389 333 556 500 722 500 500 444 394 220 394 520',
  serifItalic: '250 333 420 500 500 833 778 214 333 333 500 675 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 675 675 675 500 920 611 611 667 722 611 611 722 722 333 444 667 556 833 667 722 611 722 611 500 556 722 611 833 611 556 556 389 278 389 422 500 333 500 500 444 500 444 278 500 500 278 278 444 278 722 500 500 500 500 389 389 278 500 444 667 444 444 389 400 275 400 541',
  serifBoldItalic: '250 389 555 500 500 833 778 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 832 667 667 667 722 667 667 722 778 389 500 667 611 889 722 722 611 722 667 556 611 722 667 889 667 611 611 333 278 333 570 500 333 500 500 444 500 444 333 500 556 278 278 500 278 778 556 500 500 500 389 389 278 556 444 667 500 444 389 348 220 348 570',
};
const TABLES = new Map(Object.entries(WIDTHS).map(([name, list]) => [name, list.split(' ').map(Number)]));
const OTHERS: Record<string, readonly [sans: number, serif: number]> = { '‘': [222, 333], '’': [222, 333], '“': [333, 444], '”': [333, 444], '–': [556, 500], '—': [1000, 1000], '…': [1000, 1000], '•': [350, 350] };

/** 這些字換成投影片上的字型之後有多寬；用原本的字型時不必算，是 null。 */
export function slideWidth(text: string, look: TextLook): number | null {
  if (sameFace(look)) return null;
  const serif = look.font === 'serif' || look.font === 'kai';
  const table = TABLES.get(serif ? `serif${look.bold ? 'Bold' : ''}${look.italic ? 'Italic' : ''}` : look.bold ? 'sansBold' : 'sans')!;
  let sum = 0;
  for (const letter of text) {
    const plain = letter.normalize('NFD')[0]!;
    if (WIDE.test(letter)) sum += 1000;
    else sum += look.font === 'mono' ? 600 : table[plain.charCodeAt(0) - 32] ?? OTHERS[letter]?.[serif ? 1 : 0] ?? 500;
  }
  return (sum / 1000) * look.size * (look.raised ? 0.66 : 1);
}
