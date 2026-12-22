import { describe, expect, it } from 'vitest';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';
import { arrangePdf, composePdf, parsePdfPages } from './pdf-files';

async function fixture(name: string, widths: number[]) {
  const doc = await PDFDocument.create();
  for (const width of widths) doc.addPage([width, 200]);
  doc.getPage(0).setRotation(degrees(90));
  doc.getPage(0).node.set(PDFName.of('Annots'), doc.context.obj([]));
  doc.getPage(0).node.set(PDFName.of('AA'), doc.context.obj({}));
  return new File([new Uint8Array(await doc.save())], name, { type: 'application/pdf' });
}

describe('PDF selection', () => {
  it('defaults to all pages and preserves requested order without repeating pages', () => {
    expect(parsePdfPages(' ', 3, 3)).toEqual([0, 1, 2]);
    expect(parsePdfPages('3, 1-2, 1', 3, 3)).toEqual([2, 0, 1]);
  });

  it('rejects malformed ranges, unavailable pages, and over-limit output', () => {
    for (const range of ['1,', 'x', '1--2', '2-1', '0', '4', '9'.repeat(50)]) {
      expect(() => parsePdfPages(range, 3, 3)).toThrow(/頁碼/);
    }
    expect(() => parsePdfPages('', 3, 2)).toThrow(/上限/);
    expect(() => parsePdfPages('1-3', 3, 2)).toThrow(/上限/);
  });
});

describe('PDF composition', () => {
  it('combines documents in input order and copies only selected pages', async () => {
    const a = await fixture('a.pdf', [100, 110]);
    const b = await fixture('b.pdf', [120, 130, 140]);
    const result = await composePdf([{ file: b, range: '3,1' }, { file: a, range: '2' }]);
    const doc = await PDFDocument.load(result.buffer);
    expect(result.pageCount).toBe(3);
    expect(doc.getPages().map((page) => page.getWidth())).toEqual([140, 120, 110]);
    expect(doc.getPage(1).getRotation().angle).toBe(90);
    expect(doc.getPage(1).node.get(PDFName.of('Annots'))).toBeUndefined();
    expect(doc.getPage(1).node.get(PDFName.of('AA'))).toBeUndefined();
  });

  it('can extract a page from a single PDF and reports invalid input by filename', async () => {
    const a = await fixture('a.pdf', [100, 110]);
    const result = await composePdf([{ file: a, range: '2' }]);
    expect((await PDFDocument.load(result.buffer)).getPage(0).getWidth()).toBe(110);
    await expect(composePdf([{ file: a, range: '3' }])).rejects.toThrow(/a\.pdf：頁碼/);
    await expect(composePdf([{ file: new File(['invalid'], 'invalid.pdf'), range: '' }]))
      .rejects.toThrow(/invalid\.pdf：無法讀取/);
  });
});

describe('PDF page arrangement', () => {
  it('mixes pages from several files and adds the turn to the one already in the page', async () => {
    const a = await fixture('a.pdf', [100, 110]);
    const b = await fixture('b.pdf', [120, 130]);
    const result = await arrangePdf([a, b], [
      { file: 1, page: 1, turn: 90 },
      { file: 0, page: 0, turn: 270 },
      { file: 1, page: 0, turn: 180 },
    ]);
    const pages = (await PDFDocument.load(result.buffer)).getPages();
    expect(result.pageCount).toBe(3);
    expect(pages.map((page) => page.getWidth())).toEqual([130, 100, 120]);
    // 兩份檔案的第一頁原本就轉了 90 度。
    expect(pages.map((page) => page.getRotation().angle)).toEqual([90, 0, 270]);
    expect(pages[1].node.get(PDFName.of('Annots'))).toBeUndefined();
  });

  it('names the file that cannot be read and refuses an empty or oversized result', async () => {
    const a = await fixture('a.pdf', [100]);
    const broken = new File(['invalid'], 'broken.pdf');
    await expect(arrangePdf([a, broken], [{ file: 0, page: 0, turn: 0 }, { file: 1, page: 0, turn: 0 }]))
      .rejects.toThrow(/broken\.pdf：無法讀取/);
    await expect(arrangePdf([a], [])).rejects.toThrow('沒有可匯出');
    await expect(arrangePdf([a], Array.from({ length: 401 }, () => ({ file: 0, page: 0, turn: 0 as const }))))
      .rejects.toThrow('上限');
  });
});
