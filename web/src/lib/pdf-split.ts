import { formatPdfPart, parsePdfParts, type PdfPart } from './pdf-range';

/** 每 `size` 頁一份，最後一份可能比較少。 */
export const splitEvery = (count: number, size: number): PdfPart[] =>
  Array.from({ length: Math.ceil(count / size) }, (_, index) => ({ first: index * size, last: Math.min(count, (index + 1) * size) - 1 }));

/** 每一段頁碼是一份。同一段寫兩次多半是打錯，檔名也會重複。 */
export function splitAt(text: string, count: number): PdfPart[] {
  const parts = parsePdfParts(text, count);
  const seen = new Set<string>();
  for (const part of parts.map(formatPdfPart)) {
    if (seen.has(part)) throw new Error(`頁碼 ${part} 寫了兩次`);
    seen.add(part);
  }
  return parts;
}

/** 改變「這一頁要不要開始新的一份」；這一頁不在任何一份裡，或前面沒有相連的頁時，沒有辦法改。 */
export function toggleCut(parts: readonly PdfPart[], page: number): { parts: PdfPart[]; joined: boolean } | null {
  const at = parts.findIndex(({ first, last }) => first <= page && page <= last);
  if (at < 0) return null;
  const { first, last } = parts[at];
  if (first < page) {
    return { parts: parts.flatMap((part, index) => (index === at ? [{ first, last: page - 1 }, { first: page, last }] : [part])), joined: false };
  }
  const before = parts.findIndex((part) => part.last === page - 1);
  if (before < 0) return null;
  return {
    parts: parts.map((part, index) => (index === before ? { first: part.first, last } : part)).filter((_, index) => index !== at),
    joined: true,
  };
}

/** 頁次補零，檔案才會依頁次排列，例如 `合約-p01-03.pdf`。 */
export function partFileName(fileName: string, { first, last }: PdfPart, count: number): string {
  const digits = String(count).length;
  const pages = [first, last].slice(0, first === last ? 1 : 2).map((page) => String(page + 1).padStart(digits, '0'));
  return `${fileName.replace(/\.pdf$/i, '') || 'document'}-p${pages.join('-')}.pdf`;
}
