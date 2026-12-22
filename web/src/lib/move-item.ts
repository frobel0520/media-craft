/** 把一個項目移到指定的位置（從 0 起算），超出範圍時移到最前或最後；沒有變動就回傳原本的清單。 */
export function moveItem<T extends { id: number }>(items: T[], id: number, to: number): T[] {
  const from = items.findIndex((item) => item.id === id);
  const target = Math.min(items.length - 1, Math.max(0, to));
  if (from < 0 || from === target) return items;
  const next = items.filter((item) => item.id !== id);
  next.splice(target, 0, items[from]);
  return next;
}
