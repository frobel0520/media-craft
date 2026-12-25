import { decodePDFRawStream, degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, type PDFPage } from 'pdf-lib';
import { expect, it } from 'vitest';
import type { PaperOptions } from './pdf-paper';
import { resizePdf } from './pdf-resize';

const name = (value: string) => PDFName.of(value);
const A4 = [595.28, 841.89];
const toA4: PaperOptions = { paper: 'a4', turn: 'each', enlarge: true, margin: 0 };
const numbers = (value: unknown) => (value as PDFArray).asArray().map((each) => (each instanceof PDFNumber ? Math.round(each.asNumber() * 10) / 10 : String(each)));

async function resize(document: PDFDocument, options = toA4) {
  const { buffer } = await resizePdf(new File([new Uint8Array(await document.save())], 'a.pdf'), options);
  return PDFDocument.load(buffer, { updateMetadata: false });
}
/** 接在原本內容前面的縮放設定。 */
const startOf = (page: PDFPage) => new TextDecoder().decode(decodePDFRawStream((page.node.lookup(name('Contents')) as PDFArray).lookup(0) as PDFRawStream).decode());
function matrixOf(page: PDFPage) {
  return startOf(page).match(/([-\d. ]+) cm/)![1].trim().split(' ').map(Number);
}

it('scales links, bookmarks and gradients together with the page', async () => {
  const document = await PDFDocument.create();
  const { context } = document;
  // 一半大的 A4，左下角不在原點。
  const page = document.addPage();
  page.setMediaBox(10, 20, A4[0] / 2, A4[1] / 2);
  page.drawText('hi');
  page.node.set(name('Annots'), context.obj([context.register(context.obj({
    Type: 'Annot', Subtype: 'Ink', Rect: [10, 20, 60, 70], QuadPoints: [10, 20, 60, 20], InkList: [[10, 20, 30, 40]], RD: [1, 2, 3, 4],
  }))]));
  const pattern = context.register(context.obj({ PatternType: 2, Matrix: [1, 0, 0, 1, 10, 20] }));
  page.node.Resources()!.set(name('Pattern'), context.obj({ P: pattern }));
  document.catalog.set(name('Dests'), context.obj({ here: [page.ref, 'XYZ', 10, 70, null], top: [page.ref, 'FitH', 70], whole: [page.ref, 'Fit'] }));

  const resized = await resize(document);
  const [out] = resized.getPages();
  expect(out.getSize()).toEqual({ width: A4[0], height: A4[1] });
  expect(matrixOf(out).map((value) => Math.round(value * 100) / 100)).toEqual([2, 0, 0, 2, -20, -40]);
  const note = (out.node.lookup(name('Annots')) as PDFArray).lookup(0) as PDFDict;
  expect(numbers(note.lookup(name('Rect')))).toEqual([0, 0, 100, 100]);
  expect(numbers(note.lookup(name('QuadPoints')))).toEqual([0, 0, 100, 0]);
  expect(numbers((note.lookup(name('InkList')) as PDFArray).lookup(0))).toEqual([0, 0, 40, 40]);
  expect(numbers(note.lookup(name('RD')))).toEqual([2, 4, 6, 8]);
  const moved = (out.node.Resources()!.lookup(name('Pattern')) as PDFDict).lookup(name('P')) as PDFDict;
  expect(numbers(moved.lookup(name('Matrix')))).toEqual([2, 0, 0, 2, 0, 0]);
  const targets = resized.catalog.lookup(name('Dests')) as PDFDict;
  expect(numbers(targets.lookup(name('here'))).slice(2)).toEqual([0, 100, 'null']);
  expect(numbers(targets.lookup(name('top'))).slice(2)).toEqual([100]);
  expect((targets.lookup(name('whole')) as PDFArray).size()).toBe(2);
});

it('keeps the turn of the page and hides what was cropped away', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage([500, 400]);
  page.drawText('hi');
  page.setCropBox(100, 50, 200, 300);
  page.setRotation(degrees(90));
  const [out] = (await resize(document)).getPages();
  expect(out.getRotation().angle).toBe(90);
  // 看起來是橫的，所以用橫的 A4；存的是還沒轉的方向。
  expect(out.getSize()).toEqual({ width: A4[0], height: A4[1] });
  expect(out.getCropBox()).toEqual(out.getMediaBox());
  const scale = A4[1] / 300;
  const matrix = matrixOf(out);
  expect(matrix[0]).toBeCloseTo(scale, 3);
  expect(matrix[4]).toBeCloseTo((A4[0] - 200 * scale) / 2 - 100 * scale, 1);
  expect(startOf(out)).toMatch(/100 50 200 300 re\s+W\s+n/);
});

it('handles pages that share contents, are empty, already fit, or use their own unit', async () => {
  const document = await PDFDocument.create();
  const first = document.addPage([200, 200]);
  first.drawText('hi');
  const twin = document.addPage([200, 200]);
  first.node.normalize();
  const shared = document.context.register(first.node.get(name('Contents'))!);
  first.node.set(name('Contents'), shared);
  twin.node.set(name('Contents'), shared);
  document.addPage([100, 100]);
  document.addPage([A4[0], A4[1]]);
  document.addPage([A4[0] / 2, A4[1] / 2]).node.set(name('UserUnit'), PDFNumber.of(2));
  const pages = (await resize(document)).getPages();
  expect(pages.slice(0, 2).map((page) => (page.node.lookup(name('Contents')) as PDFArray).size())).toEqual([3, 3]);
  expect(pages[2].getSize()).toEqual({ width: A4[0], height: A4[1] });
  expect(pages[3].node.lookup(name('CropBox'))).toBeUndefined();
  expect(pages[4].getSize().width).toBeCloseTo(A4[0] / 2);
});
