/** 連續的幾頁，頁次從 0 起算，含最後一頁。 */
export type PdfPart = { first: number; last: number };

/** 中文輸入法常打出的寫法也要認得，例如「１，３～５」。 */
const tidy = (text: string) => text.normalize('NFKC').replace(/[、;]/g, ',').replace(/[~〜–—−]/g, '-');

/** 把 `1-3,4-8` 換成一段一段，順序照寫的。 */
export function parsePdfParts(text: string, count: number): PdfPart[] {
  return tidy(text).split(',').map((part) => {
    const match = /^(\d+)\s*(?:-\s*(\d+))?$/.exec(part.trim());
    if (!match) throw new Error('頁碼格式不正確，請照「1,3-5」的寫法');
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first < 1 || first > last || last > count) {
      throw new Error(`頁碼必須在 1–${count} 之間，而且要由小到大`);
    }
    return { first: first - 1, last: last - 1 };
  });
}

/** 把 `1,3-5` 這種寫法換成頁次（從 0 起算）；留白代表全部。 */
export function parsePdfPages(range: string, count: number, limit: number): number[] {
  if (!range.trim()) {
    if (count > limit) throw new Error('輸出頁數超過上限');
    return Array.from({ length: count }, (_, i) => i);
  }
  const pages = new Set<number>();
  for (const { first, last } of parsePdfParts(range, count)) {
    for (let page = first; page <= last; page++) {
      pages.add(page);
      if (pages.size > limit) throw new Error('輸出頁數超過上限');
    }
  }
  return [...pages];
}

export const formatPdfPart = ({ first, last }: PdfPart): string => (first === last ? `${first + 1}` : `${first + 1}-${last + 1}`);

/** `parsePdfPages` 的反向：把由小到大的頁次寫成 `1,3-5`。 */
export function formatPdfPages(pages: readonly number[]): string {
  const parts: string[] = [];
  for (let start = 0; start < pages.length;) {
    let end = start;
    while (pages[end + 1] === pages[end] + 1) end++;
    parts.push(formatPdfPart({ first: pages[start], last: pages[end] }));
    start = end + 1;
  }
  return parts.join(',');
}
