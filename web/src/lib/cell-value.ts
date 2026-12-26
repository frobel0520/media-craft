/** Excel 的一格：文字，或是帶顯示格式的數字。日期在 Excel 裡也是數字。 */
export type CellValue = string | { value: number; format: string };

const DATE = /^(\d{4})([/-])(\d{1,2})\2(\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const NUMBER = /^(?<open>[(（])?\s*(?<sign>[-+−])?\s*(?<unit>NT\$|US\$|HK\$|\$|￥|¥|€|£)?\s*(?<minus>[-−])?\s*(?<digits>\d{1,3}(?:,\d{3})+|\d+)(?:\.(?<decimals>\d+))?\s*(?<suffix>%|元)?\s*(?<close>[)）])?$/;

/** 從 1899 年 12 月 30 日算起的天數；Excel 把 1900 年當閏年，所以更早的日期不轉。 */
function dateValue([, year, separator, month, day, hour, minute, second]: RegExpExecArray): CellValue | null {
  const at = Date.UTC(Number(year), Number(month) - 1, Number(day));
  const back = new Date(at);
  if (Number(year) < 1901 || Number(year) > 2199 || back.getUTCMonth() !== Number(month) - 1 || back.getUTCDate() !== Number(day)) return null;
  if (Number(hour ?? 0) > 23 || Number(minute ?? 0) > 59 || Number(second ?? 0) > 59) return null;
  const seconds = Number(hour ?? 0) * 3600 + Number(minute ?? 0) * 60 + Number(second ?? 0);
  const long = month!.length === 2 && day!.length === 2;
  const format = ['yyyy', long ? 'mm' : 'm', long ? 'dd' : 'd'].join(separator === '-' ? '\\-' : '/');
  return { value: at / 86_400_000 + 25569 + seconds / 86400, format: hour ? `${format} hh:mm${second ? ':ss' : ''}` : format };
}

/** 看得出是數字或日期就轉，方便加總與排序，看起來和原本一樣；編號、帳號與電話留著當文字，前面的零才不會不見。 */
export function toCellValue(text: string): CellValue {
  const trimmed = text.trim();
  const date = DATE.exec(trimmed);
  if (date) return dateValue(date) ?? text;
  const found = NUMBER.exec(trimmed)?.groups;
  if (!found || Boolean(found.open) !== Boolean(found.close) || (found.sign && found.minus)) return text;
  const { digits, decimals = '', unit = '', suffix = '' } = found as Record<string, string | undefined> & { digits: string };
  const plain = digits.replace(/,/g, '');
  const grouped = digits.includes(',');
  if (/^0\d/.test(plain) || plain.length + decimals.length > 15 || (!grouped && plain.length > 11)) return text;
  const negative = Boolean(found.open) || found.sign === '-' || found.sign === '−' || Boolean(found.minus);
  const percent = suffix === '%';
  const size = Number(`${plain}${decimals ? `.${decimals}` : ''}`);
  const value = percent ? Number((size / 100).toPrecision(15)) : size;
  const body = `${unit ? `"${unit}"` : ''}${grouped ? '#,##0' : '0'}${decimals ? `.${'0'.repeat(decimals.length)}` : ''}${percent ? '%' : suffix ? `"${suffix}"` : ''}`;
  const format = found.open ? `${body};(${body})` : found.sign === '+' ? `+${body};-${body};${body}` : body;
  return { value: negative && value ? -value : value, format };
}

/** 畫面上要靠右對齊的格子。 */
export const isNumericCell = (text: string) => typeof toCellValue(text) === 'object' && !DATE.test(text.trim());
