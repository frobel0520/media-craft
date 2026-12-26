/** 試算表會把這樣開頭的格子當成公式執行；PDF 的內容不一定可信，前面加一個單引號擋下來。負數與單獨的減號不受影響。 */
const FORMULA = /^(?:[=@\t]|[+-][^\d.\s].*[(|!])/;

/** 做出 CSV：有逗號、引號或換行的格子用引號包起來，每列用 CRLF 結尾。 */
export function toCsv(rows: ReadonlyArray<readonly string[]>): string {
  return rows.map((row) => `${row.map((cell) => {
    const safe = FORMULA.test(cell) ? `'${cell}` : cell;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  }).join(',')}\r\n`).join('');
}

/** 開頭加上記號，Excel 才知道是 UTF-8，中文不會變亂碼。 */
export const csvFile = (name: string, rows: ReadonlyArray<readonly string[]>) => new File(['\ufeff', toCsv(rows)], name, { type: 'text/csv' });
