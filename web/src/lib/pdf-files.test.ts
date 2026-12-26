import { describe, expect, it } from 'vitest';
import { degrees, PDFDocument, PDFName } from 'pdf-lib';
import { arrangePdf, composePdf, splitPdf } from './pdf-files';

async function fixture(name: string, widths: number[]) {
  const doc = await PDFDocument.create();
  for (const width of widths) doc.addPage([width, 200]);
  doc.getPage(0).setRotation(degrees(90));
  doc.getPage(0).node.set(PDFName.of('Annots'), doc.context.obj([]));
  doc.getPage(0).node.set(PDFName.of('AA'), doc.context.obj({}));
  return new File([new Uint8Array(await doc.save())], name, { type: 'application/pdf' });
}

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

  it('starts each document on a front page, but keeps drawings one after another', async () => {
    const one = await fixture('one.pdf', [100]);
    const { buffer } = await composePdf([{ file: one, range: '', drawing: true }, { file: one, range: '', drawing: true }, { file: one, range: '' }, { file: one, range: '' }], { even: true });
    expect((await PDFDocument.load(buffer)).getPageCount()).toBe(5);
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

describe('PDF splitting', () => {
  it('writes one file per part, in order, and reports each one', async () => {
    const a = await fixture('a.pdf', [100, 110, 120, 130]);
    const progress: string[] = [];
    const buffers = await splitPdf(a, [{ first: 0, last: 1 }, { first: 3, last: 3 }, { first: 1, last: 2 }], (done, total) => progress.push(`${done}/${total}`));
    const widths = await Promise.all(buffers.map(async (buffer) => (await PDFDocument.load(buffer)).getPages().map((page) => page.getWidth())));
    expect(widths).toEqual([[100, 110], [130], [110, 120]]);
    expect(progress).toEqual(['1/3', '2/3', '3/3']);
    await expect(splitPdf(new File(['invalid'], 'invalid.pdf'), [{ first: 0, last: 0 }], () => undefined)).rejects.toThrow(/invalid\.pdf：無法讀取/);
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

  it('adds blank pages as big as the page they follow', async () => {
    const a = await fixture('a.pdf', [100, 110]);
    const { buffer } = await arrangePdf([a], [
      { file: 0, page: 1, turn: 0 }, { file: 0, page: 1, turn: 0, blank: true }, { file: 0, page: 1, turn: 90, blank: true },
    ]);
    const [page, blank, turned] = (await PDFDocument.load(buffer)).getPages();
    const { width, height } = page.getSize();
    expect(blank.getSize()).toEqual({ width, height });
    expect(turned.getSize()).toEqual({ width: height, height: width });
    expect(blank.node.Contents()).toBeUndefined();
  });

  it('starts every file on the front side when printing on both sides', async () => {
    const [a, b, c] = await Promise.all([fixture('a.pdf', [100]), fixture('b.pdf', [110, 120]), fixture('c.pdf', [130])]);
    const { buffer } = await composePdf([a, b, c].map((file) => ({ file, range: '' })), { even: true });
    expect((await PDFDocument.load(buffer)).getPages().map((page) => Boolean(page.node.Contents()))).toHaveLength(5);
    expect((await composePdf([a, b, c].map((file) => ({ file, range: '' })))).pageCount).toBe(4);
  });

  it('names the file that cannot be read and refuses an empty or oversized result', async () => {
    const a = await fixture('a.pdf', [100]);
    const broken = new File(['invalid'], 'broken.pdf');
    await expect(arrangePdf([a, broken], [{ file: 0, page: 0, turn: 0 }, { file: 1, page: 0, turn: 0 }]))
      .rejects.toThrow(/broken\.pdf：無法讀取/);
    await expect(arrangePdf([a], [])).rejects.toThrow('沒有可以輸出');
    await expect(arrangePdf([a], Array.from({ length: 401 }, () => ({ file: 0, page: 0, turn: 0 as const }))))
      .rejects.toThrow('上限');
  });
});
