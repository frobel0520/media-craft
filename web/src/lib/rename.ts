import { writeDate, writeTime, type DateFormat, type FileMoment } from './file-moment';

export const TOKENS = ['日期', '時間', '編號', '原檔名'] as const;
export type Token = (typeof TOKENS)[number];

export interface RenameRule {
  /** 可以混用文字與「{日期}」這類代號。 */
  pattern: string;
  dateFormat: DateFormat;
  start: number;
  /** 編號至少幾位數；0 是依檔案數量決定。 */
  digits: number;
  /** 原檔名裡要換掉的文字；空的就不換。 */
  find: string;
  replacement: string;
  lowerExtension: boolean;
}
export const DEFAULT_RULE: RenameRule = { pattern: '{日期}_{編號}', dateFormat: 'plain', start: 1, digits: 0, find: '', replacement: '', lowerExtension: true };

export type RenameOrder = 'name' | 'oldest' | 'newest' | 'added';
export interface RenameItem { file: File; moment: FileMoment }

export function sortItems<Item extends RenameItem>(items: readonly Item[], order: RenameOrder): Item[] {
  const byName = (a: Item, b: Item) => a.file.name.localeCompare(b.file.name, 'zh-Hant', { numeric: true });
  const byDate = (a: Item, b: Item) => a.moment.date.getTime() - b.moment.date.getTime();
  if (order === 'added') return [...items];
  return [...items].sort(order === 'name' ? byName : (a, b) => (order === 'oldest' ? byDate(a, b) : byDate(b, a)) || byName(a, b));
}

/** 檔名最多 255 個位元組，留一點給重複時的編號與副檔名。 */
const MAX_BYTES = 200;
const encoder = new TextEncoder();
/** Windows 保留給裝置用的名稱。 */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** 換掉系統不允許的符號，並剪掉太長的部分。 */
export function safeName(name: string): string {
  // oxlint-disable-next-line no-control-regex -- 控制字元不能放進檔名。
  let safe = name.normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '_').replace(/^\s+|[\s.]+$/g, '');
  if (encoder.encode(safe).length > MAX_BYTES) {
    let [bytes, kept] = [0, ''];
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(safe)) {
      bytes += encoder.encode(segment).length;
      if (bytes > MAX_BYTES) break;
      kept += segment;
    }
    safe = kept.trimEnd();
  }
  return RESERVED.test(safe) ? `_${safe}` : safe;
}

/** `.tar.gz` 這種兩段的副檔名要一起留著。 */
export function splitName(name: string): [stem: string, extension: string] {
  const found = name.match(/^(.+?)((?:\.tar)?\.[a-z0-9]{1,10})$/i);
  return found ? [found[1]!, found[2]!] : [name, ''];
}

export interface RenamePlan { name: string; /** 和前面的檔案同名，後面加了數字。 */ repeated: boolean }

/** 依序算出每個檔案的新名稱。大小寫不同在 Windows 與 macOS 也算同名。 */
export function planNames(items: readonly RenameItem[], rule: RenameRule): RenamePlan[] {
  const digits = rule.digits || Math.max(2, String(rule.start + items.length - 1).length);
  const used = new Set<string>();
  return items.map(({ file, moment }, index) => {
    const [stem, extension] = splitName(file.name);
    const values: Record<Token, string> = {
      日期: writeDate(moment.date, rule.dateFormat), 時間: writeTime(moment.date), 編號: String(rule.start + index).padStart(digits, '0'),
      原檔名: rule.find ? stem.split(rule.find).join(rule.replacement) : stem,
    };
    const written = rule.pattern.replace(/\{(日期|時間|編號|原檔名)\}/g, (_, token: Token) => values[token]);
    const base = safeName(written) || safeName(stem) || 'file';
    const ending = rule.lowerExtension ? extension.toLowerCase() : extension;
    let name = `${base}${ending}`;
    for (let copy = 2; used.has(name.toLowerCase()); copy++) name = `${base} (${copy})${ending}`;
    used.add(name.toLowerCase());
    return { name, repeated: name !== `${base}${ending}` };
  });
}
