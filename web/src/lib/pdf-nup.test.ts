import { degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, PDFString, rgb } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { placeContent, sheetPdf } from './pdf-nup';
import { planSheets, type SheetOptions } from './pdf-sheets';

const OPTIONS: SheetOptions = { way: 'flow', perSheet: 2, paper: 'a4', turn: 'auto', order: 'across', gap: 'none', border: false };
const A4 = { width: 595.28, height: 841.89 };
const name = (value: string) => PDFName.of(value);

const streams = (document: PDFDocument) => document.context.enumerateIndirectObjects()
  .flatMap(([, item]) => (item instanceof PDFRawStream ? [new TextDecoder('latin1').decode(decodePDFRawStream(item).decode())] : []));
async function make(document: PDFDocument, pages: number[], options: Partial<SheetOptions> = {}, first = A4) {
  const file = new File([new Uint8Array(await document.save())], 'notes.pdf');
  const progress: number[] = [];
  const { buffer, pageCount } = await sheetPdf(file, planSheets(pages, first, { ...OPTIONS, ...options }), (done, total) => progress.push(done / total));
  expect(progress.at(-1)).toBe(1);
  return { output: await PDFDocument.load(buffer), pageCount };
}
async function numbered(count: number) {
  const document = await PDFDocument.create();
  for (let page = 0; page < count; page++) document.addPage([A4.width, A4.height]).drawRectangle({ x: page + 1, y: 7, width: 50, height: 50, color: rgb(1, 0, 0) });
  return document;
}

describe('placeContent', () => {
  const area = { x: 10, y: 20, width: 200, height: 100 };
  const put = ([a, b, c, d, e, f]: number[], [x, y]: number[]) => [a * x + c * y + e, b * x + d * y + f].map((value) => Math.round(value * 100) / 100);

  // 頁面左上角、右下角轉正後，要落在紙上那一塊的左上角與右下角。
  it.each([
    [0, { x: 300, y: 400, width: 100, height: 50 }, [10, 120], [210, 20]],
    [90, { x: 300, y: 400, width: 50, height: 100 }, [10, 20], [210, 120]],
    [180, { x: 300, y: 400, width: 100, height: 50 }, [210, 20], [10, 120]],
    [270, { x: 300, y: 400, width: 50, height: 100 }, [210, 120], [10, 20]],
    [-90, { x: 300, y: 400, width: 50, height: 100 }, [210, 120], [10, 20]],
  ])('turns a page rotated by %d upright', (rotation, place, topLeft, bottomRight) => {
    const matrix = placeContent(place, area, rotation);
    expect(put(matrix, topLeft)).toEqual([place.x, place.y + place.height]);
    expect(put(matrix, bottomRight)).toEqual([place.x + place.width, place.y]);
  });
});

describe('sheetPdf', () => {
  it('puts two pages side by side and leaves nothing of the old pages behind', async () => {
    const document = await numbered(5);
    document.setTitle('期末報告');
    const { output, pageCount } = await make(document, [0, 1, 2]);
    expect(pageCount).toBe(2);
    expect(output.getTitle()).toBe('期末報告');
    const [first, second] = output.getPages();
    expect(first.getSize()).toEqual({ width: A4.height, height: A4.width });
    const forms = (page: typeof first) => page.node.Resources()!.lookup(name('XObject'), PDFDict).keys().length;
    expect([forms(first), forms(second)]).toEqual([2, 1]);
    // 第 4、5 頁沒有選，內容不能留在檔案裡。
    const text = streams(output).join('\n');
    expect([1, 2, 3, 4, 5].map((x) => text.includes(`1 0 0 1 ${x} 7 cm`))).toEqual([true, true, true, false, false]);
  });

  it('stores a repeated page only once', async () => {
    const { output } = await make(await numbered(1), [0], { way: 'repeat', perSheet: 4 });
    const text = streams(output);
    expect(text.filter((each) => each.includes('1 0 0 1 1 7 cm'))).toHaveLength(1);
    expect(text.find((each) => /Do/.test(each) && !each.includes('1 7 cm'))!.match(/ Do/g)).toHaveLength(4);
  });

  it('keeps filled fields and signatures as fixed content, and drops links and the form', async () => {
    const document = await numbered(2);
    const [page, other] = document.getPages();
    const field = document.getForm().createTextField('city');
    field.setText('TAIPEI');
    field.addToPage(page, { x: 50, y: 500, width: 200, height: 30 });
    const add = (dict: object) => page.node.lookup(name('Annots'), PDFArray).push(document.context.register(document.context.obj(dict as never)));
    const look = (text: string) => document.context.register(document.context.stream(text, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] }));
    add({ Type: 'Annot', Subtype: 'Ink', Rect: [10, 10, 60, 60], AP: { N: look('% INK') } });
    add({ Type: 'Annot', Subtype: 'Square', Rect: [10, 10, 60, 60], F: 2, AP: { N: look('% HIDDEN') } });
    add({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], A: { S: 'GoTo', D: [other.ref, 'Fit'] } });
    document.catalog.set(name('Outlines'), document.context.register(document.context.obj({ First: document.context.register(document.context.obj({ Title: PDFString.of('BOOKMARK') })) })));
    const { output } = await make(document, [0, 1]);
    const text = streams(output).join('\n');
    // 欄位的字以十六進位寫在外觀裡。
    expect(text).toContain(Buffer.from('TAIPEI').toString('hex').toUpperCase());
    expect(text).toContain('% INK');
    expect(text).not.toContain('% HIDDEN');
    expect([name('AcroForm'), name('Outlines')].map((key) => output.catalog.has(key))).toEqual([false, false]);
    expect(output.getPages()).toHaveLength(1);
    expect(output.getPages()[0].node.Annots()?.size() ?? 0).toBe(0);
  });

  it('draws around every page when asked, also around empty ones', async () => {
    const document = await numbered(1);
    document.addPage([A4.width, A4.height]);
    const { output } = await make(document, [0, 1], { border: true });
    expect(streams(output).find((each) => each.includes(' re'))!.match(/ re/g)!.length).toBeGreaterThanOrEqual(1);
    expect(streams(output).join('\n').match(/0\.6 G/g)).toHaveLength(2);
  });

  it('fits pages of other sizes and directions inside their own space', async () => {
    const document = await numbered(1);
    document.addPage([300, 300]).drawText('x');
    document.addPage([A4.height, A4.width]).setRotation(degrees(90));
    document.getPages()[2].drawText('y');
    const { output } = await make(document, [0, 1, 2], { perSheet: 4 });
    const page = streams(output).find((each) => each.match(/ Do/g)?.length === 3)!;
    const scales = [...page.matchAll(/([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) [\d.-]+ [\d.-]+ cm/g)].map(([, ...parts]) => parts.map((part) => Math.round(Number(part) * 100) / 100));
    expect(scales).toEqual([[0.5, 0, 0, 0.5], [0.99, 0, 0, 0.99], [0, -0.5, 0.5, 0]]);
  });
});
