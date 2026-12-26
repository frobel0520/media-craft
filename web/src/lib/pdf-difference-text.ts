import type { Difference, PageMark, PagePair } from './pdf-compare';
import type { PdfSideBySide } from './pdf-side-by-side';
import type { CompareResult } from './pdf-compare-run';

export const KINDS: Record<Difference['kind'], string> = { changed: '修改', added: '新增', removed: '刪除', moved: '搬移', look: '畫面' };

/** 例如「修改 5、新增 4」。 */
export function countKinds(differences: readonly Difference[]): string {
  return (Object.keys(KINDS) as Array<Difference['kind']>)
    .map((kind) => [kind, differences.filter((each) => each.kind === kind).length] as const)
    .filter(([, count]) => count).map(([kind, count]) => `${KINDS[kind]} ${count.toLocaleString()}`).join('、');
}

/** 在哪一頁；兩份的頁次不同時都寫。 */
export function placeText({ old, new: fresh, repeats }: Difference): string {
  if (repeats) return repeats > 1 ? `頁首或頁尾，共 ${repeats} 頁` : '頁首或頁尾';
  const [from, to] = [old[0]?.page, fresh[0]?.page];
  if (from === undefined || to === undefined) return `${from === undefined ? '新' : '舊'}的第 ${(from ?? to ?? 0) + 1} 頁`;
  return from === to ? `第 ${to + 1} 頁` : `舊的第 ${from + 1} 頁、新的第 ${to + 1} 頁`;
}

/** 沒有文字可以列的那幾種。 */
export function plainText({ kind, whole }: Difference): string | null {
  if (whole) return kind === 'added' ? '多了一頁，只有圖片或空白' : '少了一頁，只有圖片或空白';
  return kind === 'look' ? '圖片、線條或格式不同' : null;
}

/** 複製用的清單，一處一行。 */
export function listText(differences: readonly Difference[]): string {
  return differences.map((difference, index) => {
    const { kind, before, after, lead, tail } = difference;
    const change = plainText(difference) ?? (kind === 'changed' ? `「${before}」→「${after}」` : `「${after || before}」`);
    const context = plainText(difference) || !(lead + tail) ? '' : `（…${lead}＿${tail}…）`;
    return `${index + 1}. ${placeText(difference)}　${KINDS[kind]}：${change}${context}`;
  }).join('\n');
}

/** 對照 PDF 要放哪些頁面，以及每一頁的標記。 */
export function sheetsOf({ pairs, differences }: Pick<CompareResult, 'pairs' | 'differences'>, onlyChanged: boolean): PdfSideBySide['sheets'] {
  const marks = { old: new Map<number, PageMark[]>(), new: new Map<number, PageMark[]>() };
  for (const difference of differences) {
    for (const side of ['old', 'new'] as const) for (const mark of difference[side]) marks[side].set(mark.page, [...(marks[side].get(mark.page) ?? []), mark]);
  }
  const sideOf = (side: 'old' | 'new', page: PagePair['old']) => (page === null ? null : { page, marks: marks[side].get(page) ?? [] });
  return pairs.map((pair) => ({ old: sideOf('old', pair.old), new: sideOf('new', pair.new) }))
    .filter((sheet) => !onlyChanged || sheet.old?.marks.length || sheet.new?.marks.length || !sheet.old || !sheet.new);
}
