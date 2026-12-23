/** 把 `1,3-5` 這種寫法換成頁次（從 0 起算）；留白代表全部。 */
export function parsePdfPages(range: string, count: number, limit: number): number[] {
  if (!range.trim()) {
    if (count > limit) throw new Error('輸出頁數超過上限');
    return Array.from({ length: count }, (_, i) => i);
  }
  const pages = new Set<number>();
  for (const part of range.split(',')) {
    const match = /^(\d+)\s*(?:-\s*(\d+))?$/.exec(part.trim());
    if (!match) throw new Error('頁碼格式不正確，請照「1,3-5」的寫法');
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first < 1 || first > last || last > count) {
      throw new Error(`頁碼必須在 1–${count} 之間，而且要由小到大`);
    }
    for (let page = first; page <= last; page++) {
      pages.add(page - 1);
      if (pages.size > limit) throw new Error('輸出頁數超過上限');
    }
  }
  return [...pages];
}

/** `parsePdfPages` 的反向：把由小到大的頁次寫成 `1,3-5`。 */
export function formatPdfPages(pages: readonly number[]): string {
  const parts: string[] = [];
  for (let start = 0; start < pages.length;) {
    let end = start;
    while (pages[end + 1] === pages[end] + 1) end++;
    parts.push(start === end ? `${pages[start] + 1}` : `${pages[start] + 1}-${pages[end] + 1}`);
    start = end + 1;
  }
  return parts.join(',');
}
