import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, type PDFPage } from 'pdf-lib';
import { expect, it } from 'vitest';
import type { PdfFoldPlan } from './pdf-fold';
import { halvePdf } from './pdf-halve';

const fileOf = async (document: PDFDocument) => new File([new Uint8Array(await document.save())], 'a.pdf');
async function halve(document: PDFDocument, plan: Partial<PdfFoldPlan> & Pick<PdfFoldPlan, 'cuts'>) {
  const { buffer, pageCount } = await halvePdf(await fileOf(document), { way: 'across', first: 'start', ...plan });
  const made = await PDFDocument.load(buffer);
  expect(made.getPageCount()).toBe(pageCount);
  return made.getPages();
}
const box = (page: PDFPage) => { const { x, y, width, height } = page.getCropBox(); return [x, y, width, height].map(Math.round); };

it('makes two pages that share one picture', async () => {
  const document = await PDFDocument.create();
  document.addPage([300, 400]);
  document.addPage([800, 400]).drawText('spread');
  document.addPage([300, 400]);
  const pages = await halve(document, { cuts: [null, 0.45, null] });
  expect(pages.map(box)).toEqual([[0, 0, 300, 400], [0, 0, 360, 400], [360, 0, 440, 400], [0, 0, 300, 400]]);
  expect(pages.map((page) => page.getMediaBox())).toEqual(pages.map((page) => page.getCropBox()));
  expect(pages[1]!.node.get(PDFName.of('Contents'))).toEqual(pages[2]!.node.get(PDFName.of('Contents')));
});

it.each([
  [0, [[100, 500, 120, 400], [220, 500, 180, 400]]],
  // 順時針轉 90 度顯示：畫面的左邊是紙的下緣。
  [90, [[100, 500, 300, 160], [100, 660, 300, 240]]],
  [180, [[280, 500, 120, 400], [100, 500, 180, 400]]],
  [270, [[100, 740, 300, 160], [100, 500, 300, 240]]],
])('cuts what is seen when the page is turned by %d degrees', async (angle, expected) => {
  const document = await PDFDocument.create();
  const page = document.addPage([300, 400]);
  page.setMediaBox(100, 500, 300, 400);
  page.setRotation(degrees(angle));
  const pages = await halve(document, { cuts: [0.4] });
  expect(pages.map(box)).toEqual(expected);
  expect(pages.map((each) => each.getRotation().angle)).toEqual([angle, angle]);
});

it('starts with the right or the lower half when asked', async () => {
  const document = await PDFDocument.create();
  document.addPage([800, 400]);
  document.addPage([800, 400]);
  expect((await halve(document, { first: 'end', cuts: [0.5, 0.25] })).map(box)).toEqual([[400, 0, 400, 400], [0, 0, 400, 400], [200, 0, 600, 400], [0, 0, 200, 400]]);
  expect((await halve(document, { way: 'down', cuts: [0.25, null] })).map(box)).toEqual([[0, 300, 800, 100], [0, 0, 800, 300], [0, 0, 800, 400]]);
});

it('keeps each link on its own half', async () => {
  const document = await PDFDocument.create();
  const page = document.addPage([800, 400]);
  const link = (x: number) => document.context.register(document.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [x, 10, x + 50, 30], P: page.ref }));
  page.node.set(PDFName.of('Annots'), document.context.obj([link(100), link(600), link(700)]));
  const pages = await halve(document, { cuts: [0.5] });
  const links = pages.map(({ node }) => node.lookup(PDFName.of('Annots'), PDFArray));
  expect(links.map((list) => list.size())).toEqual([1, 2]);
  expect(links[1]!.lookup(0, PDFDict).get(PDFName.of('P'))).toEqual(pages[1]!.ref);
});
