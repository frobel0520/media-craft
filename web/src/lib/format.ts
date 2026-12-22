export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatSavings(before: number, after: number): { label: string; reduced: boolean } {
  if (before <= 0) return { label: '0%', reduced: false };
  const diff = before - after;
  const pct = Math.round((Math.abs(diff) / before) * 100);
  if (diff >= 0) {
    // 還有內容的檔案不寫成減少 100%。
    return { label: `-${after > 0 ? Math.min(99, pct) : pct}%`, reduced: true };
  }
  return { label: `+${pct}%`, reduced: false };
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
