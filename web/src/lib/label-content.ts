import { BarcodeProblem, makeBarcode, type Barcode, type BarcodeKind } from './barcode';
import { makeQrCode, QrTooLong, type QrCode } from './qr-code';

export type LabelKind = 'qr' | 'barcode' | 'text';

export interface Label {
  qr?: QrCode;
  barcode?: Barcode;
  /** 印在上面或旁邊的字，一行一段。 */
  lines: string[];
}

export const MAX_KINDS = 500;

/** 每打一個字都會重讀整份內容，沒有改到的 QR Code 不必重算。 */
const known = new Map<string, QrCode>();
function qrFor(content: string): QrCode {
  const found = known.get(content);
  if (found) return found;
  if (known.size >= MAX_KINDS * 2) known.clear();
  const made = makeQrCode(content);
  known.set(content, made);
  return made;
}

/** 每一行是一張：第一欄是條碼的內容，後面的欄位是要印的字。從 Excel 複製的是用定位字元分開，自己打的用「|」。 */
export function readLabels(text: string, kind: LabelKind, barcodeKind: BarcodeKind): { labels: Label[]; problems: string[] } {
  const rows = text.split(/\r?\n/).map((line, index) => ({ line, number: index + 1 })).filter(({ line }) => line.trim());
  if (rows.length > MAX_KINDS) return { labels: [], problems: [`一次最多 ${MAX_KINDS} 種，目前 ${rows.length} 種`] };
  const labels: Label[] = [];
  const problems: string[] = [];
  for (const { line, number } of rows) {
    const cells = line.split(line.includes('\t') ? '\t' : /[|｜]/).map((cell) => cell.trim());
    if (kind === 'text') {
      labels.push({ lines: cells.filter(Boolean) });
      continue;
    }
    const [content = '', ...rest] = cells;
    const lines = rest.filter(Boolean);
    try {
      if (!content) throw new BarcodeProblem('第一欄是空的');
      labels.push(kind === 'qr' ? { qr: qrFor(content), lines } : { barcode: makeBarcode(content, barcodeKind), lines });
    } catch (failure) {
      if (!(failure instanceof BarcodeProblem || failure instanceof QrTooLong)) throw failure;
      problems.push(rows.length > 1 ? `第 ${number} 行：${failure.message}` : failure.message);
    }
  }
  return { labels, problems };
}

/** 連續編號，例如 A-001 到 A-100。 */
export function serialNumbers(before: string, first: number, count: number, digits: number): string {
  return Array.from({ length: count }, (_, index) => before + String(first + index).padStart(digits, '0')).join('\n');
}
