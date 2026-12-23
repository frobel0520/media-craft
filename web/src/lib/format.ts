export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

/** 處理前後的大小差異，例如「-35%」。 */
export function formatSavings(before: number, after: number): { label: string; reduced: boolean; larger: boolean } {
  const change = { reduced: after < before, larger: after > before };
  if (before <= 0 || before === after) return { ...change, label: '大小不變' };
  const pct = Math.round((Math.abs(before - after) / before) * 100);
  if (pct === 0) return { ...change, label: '大小幾乎不變' };
  if (change.larger) return { ...change, label: pct >= 100 ? `變成 ${(after / before).toFixed(1)} 倍` : `+${pct}%` };
  // 還有內容的檔案不寫成減少 100%。
  return { ...change, label: `-${after > 0 ? Math.min(99, pct) : pct}%` };
}

/** 替同名檔案加上編號，解壓縮時才不會互相覆蓋。Windows 與 macOS 不分大小寫，比對時也不分。 */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let unique = name;
    for (let number = 2; used.has(unique.toLowerCase()); number++) unique = name.replace(/(\.[^.]+)?$/, (extension) => `-${number}${extension}`);
    used.add(unique.toLowerCase());
    return unique;
  });
}
