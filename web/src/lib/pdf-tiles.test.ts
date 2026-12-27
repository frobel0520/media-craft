import { decodePDFRawStream, degrees, PDFDocument, PDFName, PDFRawStream, rgb, type PDFPage } from 'pdf-lib';
import { expect, it } from 'vitest';
import { planPoster, type PosterOptions } from './pdf-poster';
import { tilePdf } from './pdf-tiles';

const options: PosterOptions = { paper: 'a4', turn: 'portrait', by: 'sheets', across: 2, width: 60, margin: 10, overlap: 10, guides: true };
const MM = 72 / 25.4;

function content(page: PDFPage) {
  const { Contents } = page.node.normalizedEntries();
  return Contents!.asArray().map((part) => {
    const stream = page.doc.context.lookup(part);
    return stream instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1') : `${stream}`;
  }).join('\n');
}
const numbers = (line: string) => line.trim().split(/\s+/).slice(0, -1).map(Number);

async function open(...turns: number[]) {
  const document = await PDFDocument.create();
  for (const turn of turns) {
    const page = document.addPage(turn % 180 ? [842, 595] : [595, 842]);
    page.setRotation(degrees(turn));
    page.drawRectangle({ x: 10, y: 10, width: 50, height: 50, color: rgb(1, 0, 0) });
  }
  return new File([new Uint8Array(await document.save())], 'plan.pdf');
}

it('shows the matching part of the page on every sheet and stores the page once', async () => {
  const plan = planPoster({ width: 595, height: 842 }, options);
  const progress: number[] = [];
  const { buffer, pageCount } = await tilePdf(await open(0, 0), [{ page: 1, plan }], true, (done) => progress.push(done));
  expect(pageCount).toBe(4);
  expect(progress.at(-1)).toBe(4);
  const pages = (await PDFDocument.load(buffer)).getPages();
  const forms = new Set<string>();
  for (const [index, page] of pages.entries()) {
    const drawn = content(page);
    const { part } = plan.tiles[index]!;
    const [x, y, width, height] = numbers(/^.* re$/m.exec(drawn)![0]);
    expect([x, y! + height!, width, height].map((value) => Math.round(value! * 10))).toEqual([10 * MM, plan.sheet.height - 10 * MM, part.width, part.height].map((value) => Math.round(value * 10)));
    const [scale, , , , left, bottom] = numbers(/^.* cm$/m.exec(drawn)![0]);
    expect(scale).toBeCloseTo(plan.size.width / 595);
    expect(left).toBeCloseTo(10 * MM - part.x);
    expect(bottom! + 842 * scale!).toBeCloseTo(plan.sheet.height - 10 * MM + part.y);
    const name = /\/(Page\S*) Do/.exec(drawn)![1]!;
    forms.add(`${page.node.normalizedEntries().XObject!.get(PDFName.of(name))}`);
  }
  expect(forms.size).toBe(1);
  // 編號，以及只有後面還有一張時才有的虛線。
  expect(content(pages[0]!)).toContain('<312D31> Tj');
  expect(content(pages[0]!).match(/\[2 2\] 0 d/g)).toHaveLength(2);
  expect(content(pages[1]!).match(/\[2 2\] 0 d/g)).toHaveLength(1);
  expect(content(pages[3]!)).not.toContain('[2 2] 0 d');
});

it('turns the content upright on pages that are shown rotated', async () => {
  const plan = planPoster({ width: 595, height: 842 }, options);
  const { buffer } = await tilePdf(await open(90), [{ page: 0, plan }], false, () => undefined);
  const [first] = (await PDFDocument.load(buffer)).getPages();
  const [a, b, c, d] = numbers(/^.* cm$/m.exec(content(first!))![0]);
  expect([a, d]).toEqual([0, 0]);
  expect(b).toBeLessThan(0);
  expect(c).toBeGreaterThan(0);
  expect(content(first!)).not.toContain('Tj');
});

it('says which page a sheet belongs to when there are several', async () => {
  const plan = planPoster({ width: 595, height: 842 }, options);
  const { buffer, pageCount } = await tilePdf(await open(0, 0), [{ page: 0, plan }, { page: 1, plan }], true, () => undefined);
  expect(pageCount).toBe(8);
  const pages = (await PDFDocument.load(buffer)).getPages();
  expect(content(pages[4]!)).toContain(`<${Buffer.from('p2  1-1').toString('hex').toUpperCase()}> Tj`);
});
