import { clean, segmentsOf, type TextPiece } from './pdf-text';

/** 頁面上橫排的一行字。單位是點，左上角為原點。 */
export interface PageLine { text: string; left: number; right: number; top: number; bottom: number; size: number }

const LONGEST = 60;

export const linesOn = (pieces: readonly TextPiece[]): PageLine[] => segmentsOf(pieces.map((piece) => ({ ...piece, text: clean(piece.text) })), 0)
  .map(({ text, left, right, top, bottom, size }) => ({ text: text.replace(/\s+/g, ' ').trim(), left, right, top, bottom, size }))
  .filter(({ text }) => /[\p{L}\p{N}]/u.test(text));

/** 最像這一頁標題的一行：字最大的那一行。每一行都差不多大時沒有。 */
export function titleOf(lines: readonly PageLine[]): PageLine | null {
  const sizes = lines.map(({ size }) => size).sort((a, b) => a - b);
  const usual = sizes[(sizes.length - 1) >> 1] ?? 0;
  const named = lines.filter(({ text, size }) => /\p{L}/u.test(text) && text.length <= LONGEST && (size > usual * 1.12 || lines.length < 4));
  return named.reduce<PageLine | null>((best, line) => (!best || line.size > best.size + 0.5 || (line.size > best.size - 0.5 && line.top < best.top) ? line : best), null);
}
