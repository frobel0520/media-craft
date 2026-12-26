import { decodePDFRawStream, degrees, PDFDocument, PDFRawStream, rgb } from 'pdf-lib';
import { expect, it } from 'vitest';
import { sideBySidePdf, type PdfSideBySide } from './pdf-side-by-side';

/** 1×1 的 PNG。 */
const DOT = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (letter) => letter.charCodeAt(0));
const labels = { old: DOT.buffer.slice(0), new: DOT.buffer.slice(0), missing: DOT.buffer.slice(0) };
async function make(name: string, sizes: Array<[number, number, number?]>) {
  const document = await PDFDocument.create();
  sizes.forEach(([width, height, turn = 0], index) => {
    const page = document.addPage([width, height]);
    page.setRotation(degrees(turn));
    page.drawRectangle({ x: index + 1, y: 7, width: 50, height: 50, color: rgb(1, 0, 0) });
  });
  return new File([new Uint8Array(await document.save())], name);
}
async function run(old: File, fresh: File, sheets: PdfSideBySide['sheets']) {
  const progress: number[] = [];
  const { buffer, pageCount } = await sideBySidePdf(old, fresh, { sheets, labels }, (done, total) => progress.push(done / total));
  expect(progress.at(-1)).toBe(1);
  const output = await PDFDocument.load(buffer);
  const drawn = output.context.enumerateIndirectObjects().flatMap(([, item]) => (item instanceof PDFRawStream && !item.dict.toString().includes('/Image') ? [new TextDecoder('latin1').decode(decodePDFRawStream(item).decode())] : []));
  return { output, pageCount, drawn };
}

it('puts the two versions next to each other and marks both', async () => {
  const [old, fresh] = [await make('old.pdf', [[200, 300], [200, 300]]), await make('new.pdf', [[200, 300], [300, 200, 90]])];
  const mark = { page: 1, box: { x: 10, y: 20, width: 30, height: 12 } };
  const { output, pageCount, drawn } = await run(old, fresh, [{ old: { page: 1, marks: [mark] }, new: { page: 1, marks: [{ ...mark, caret: true }] } }]);
  expect(pageCount).toBe(1);
  // 轉正後兩頁一樣大：寬 200×2 加三道間隔，高 300 加標題與上下的間隔。
  expect(output.getPages().map((page) => page.getSize())).toEqual([{ width: 454, height: 362 }]);
  const all = drawn.join('\n');
  // 兩份的第二頁都還是向量，第一頁沒有留在檔案裡。
  expect(all.match(/^2 7 50 50 re|1 0 0 1 2 7 cm/gm)).toHaveLength(2);
  expect(all).not.toMatch(/1 0 0 1 1 7 cm/);
  // 紅色與綠色的標記。
  expect(all).toMatch(/1 0\.78 0\.76 rg/);
  expect(all).toMatch(/0\.07 0\.45 0\.2 rg/);
});

it('leaves the other half empty when a page has no partner', async () => {
  const [old, fresh] = [await make('old.pdf', [[200, 300]]), await make('new.pdf', [[200, 300], [120, 90]])];
  const { output } = await run(old, fresh, [{ old: { page: 0, marks: [] }, new: { page: 0, marks: [] } }, { old: null, new: { page: 1, marks: [] } }]);
  expect(output.getPages().map((page) => page.getSize())).toEqual([{ width: 454, height: 362 }, { width: 294, height: 152 }]);
});
