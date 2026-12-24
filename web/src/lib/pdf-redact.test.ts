import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFString, StandardFonts, degrees, type PDFPage,
} from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { redactPdf } from './pdf-redact';

/** 1 × 1 的灰階 JPEG。 */
const JPEG = Uint8Array.from(atob('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='), (c) => c.charCodeAt(0)).buffer;
const name = (value: string) => PDFName.of(value);

async function redact(document: PDFDocument, pages: number[]) {
  const file = new File([new Uint8Array(await document.save({ useObjectStreams: false }))], 'form.pdf');
  const { buffer, pageCount } = await redactPdf(file, pages.map((page) => ({ page, image: JPEG })));
  return { pageCount, bytes: new Uint8Array(buffer), output: await PDFDocument.load(buffer, { updateMetadata: false }) };
}
/** 檔案裡的所有內容，壓縮過的先解開；pdf-lib 用十六進位寫字，兩種寫法都要找。 */
function everything(document: PDFDocument): string {
  return document.context.enumerateIndirectObjects().map(([, object]) => {
    if (!(object instanceof PDFRawStream)) return object.toString();
    const filter = object.dict.lookup(name('Filter'));
    return object.dict.toString() + new TextDecoder('latin1').decode(filter === name('DCTDecode') ? object.contents : decodePDFRawStream(object).decode());
  }).join('\n');
}
const holds = (document: PDFDocument, text: string) => {
  const hex = [...text].map((letter) => letter.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  const all = everything(document);
  return all.includes(text) || all.toLowerCase().includes(hex);
};
async function twoPages() {
  const document = await PDFDocument.create({ updateMetadata: false });
  const font = await document.embedFont(StandardFonts.Helvetica);
  const pages = ['SECRET', 'PUBLIC'].map((text) => {
    const page = document.addPage([600, 800]);
    page.drawText(text, { x: 50, y: 700, size: 20, font });
    return page;
  });
  return { document, pages, font };
}
/** 每一頁共用同一份資源清單，很多軟體都這樣輸出。 */
function shareResources(document: PDFDocument, pages: PDFPage[], xobjects: Record<string, string>, content: string[]) {
  const { context } = document;
  const entries = Object.fromEntries(Object.entries(xobjects).map(([key, body]) => [
    key, context.register(context.stream(body, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100] })),
  ]));
  const shared = context.register(context.obj({ XObject: context.register(context.obj(entries)) }));
  pages.forEach(({ node }, index) => {
    node.set(name('Resources'), shared);
    node.set(name('Contents'), context.register(context.flateStream(content[index])));
  });
  return entries;
}

it('replaces the page with its picture and leaves the others as they were', async () => {
  const { document } = await twoPages();
  expect(holds(document, 'SECRET')).toBe(true);
  const { output, pageCount } = await redact(document, [0]);
  expect(pageCount).toBe(2);
  expect([holds(output, 'SECRET'), holds(output, 'PUBLIC')]).toEqual([false, true]);
  const [first, second] = output.getPages();
  expect(first.getSize()).toEqual({ width: 600, height: 800 });
  expect(everything(output)).toContain('/DCTDecode');
  expect(second.node.lookup(name('Resources'), PDFDict).lookup(name('Font'), PDFDict).keys()).toHaveLength(1);
});

it('keeps the shown size of a turned and cropped page', async () => {
  const { document, pages } = await twoPages();
  pages[0].setRotation(degrees(90));
  pages[0].setCropBox(100, 100, 300, 500);
  const [page] = (await redact(document, [0])).output.getPages();
  expect([page.getSize(), page.getRotation().angle, page.getCropBox()]).toEqual([{ width: 500, height: 300 }, 0, { x: 0, y: 0, width: 500, height: 300 }]);
});

describe('leaves no copy of the covered text', () => {
  it('in lists that every page shares', async () => {
    const { document, pages } = await twoPages();
    const forms = shareResources(document, pages, { Scan: '(SECRET SCAN) Tj', Logo: '(LOGO) Tj', Nested: '/Deep Do', Deep: '(DEEP) Tj' }, ['/Scan Do /Logo Do', 'q /Logo Do Q /Nested Do']);
    expect(Object.keys(forms)).toHaveLength(4);
    const { output } = await redact(document, [0]);
    expect([holds(output, 'SECRET SCAN'), holds(output, 'LOGO'), holds(output, 'DEEP')]).toEqual([false, true, true]);
  });

  it('in lists inherited from the page tree', async () => {
    const { document, pages } = await twoPages();
    shareResources(document, pages, { Scan: '(SECRET SCAN) Tj', Logo: '(LOGO) Tj' }, ['/Scan Do', '/Logo Do']);
    document.catalog.Pages().set(name('Resources'), pages[0].node.get(name('Resources'))!);
    for (const { node } of pages) node.delete(name('Resources'));
    const { output } = await redact(document, [0]);
    expect([holds(output, 'SECRET SCAN'), holds(output, 'LOGO')]).toEqual([false, true]);
  });

  it('in bookmarks, properties, attachments and hidden text', async () => {
    const { document, pages } = await twoPages();
    const { context, catalog } = document;
    document.setTitle('SECRET TITLE');
    await document.attach(new TextEncoder().encode('SECRET ATTACHMENT'), 'a.txt');
    catalog.set(name('Metadata'), context.register(context.stream('SECRET XMP', { Type: 'Metadata', Subtype: 'XML' })));
    catalog.set(name('Outlines'), context.register(context.obj({ First: context.register(context.obj({ Title: PDFString.of('SECRET BOOKMARK') })) })));
    const element = context.register(context.obj({ Type: 'StructElem', S: 'P', Pg: pages[0].ref, ActualText: PDFString.of('SECRET SPOKEN') }));
    catalog.set(name('StructTreeRoot'), context.register(context.obj({ Type: 'StructTreeRoot', K: [element] })));
    pages[0].node.set(name('PieceInfo'), context.obj({ App: { Private: PDFString.of('SECRET DRAFT') } }));
    // 另一頁的連結直接指到結構元素，也不能把它帶出來。
    pages[1].node.set(name('Annots'), context.obj([context.register(context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 9, 9], A: { S: 'GoTo', D: [pages[0].ref, 'Fit'], SD: [element, 'Fit'] },
    }))]));
    context.register(PDFString.of('SECRET LEFTOVER'));
    const { output, bytes } = await redact(document, [0]);
    expect(holds(output, 'SECRET')).toBe(false);
    expect(new TextDecoder('latin1').decode(bytes)).not.toContain('SECRET');
    // 連結還在，而且指到換成圖片的那一頁。
    const [link] = output.getPages()[1].node.lookup(name('Annots'), PDFArray).asArray();
    const target = (output.context.lookup(link, PDFDict).lookup(name('A'), PDFDict).lookup(name('D'), PDFArray).get(0)) as PDFRef;
    expect(target).toBe(output.getPages()[0].ref);
  });

  it('in form fields, while other fields still work', async () => {
    const { document, pages } = await twoPages();
    const form = document.getForm();
    const add = (field: string, text: string, on: PDFPage[]) => {
      const input = form.createTextField(field);
      input.setText(text);
      for (const page of on) input.addToPage(page, { x: 50, y: 500, width: 200, height: 30 });
    };
    add('person.id', 'SECRET ID', [pages[0]]);
    add('person.city', 'TAIPEI', [pages[1]]);
    add('unused', 'SECRET UNUSED', []);
    form.acroForm.dict.set(name('XFA'), PDFString.of('SECRET XFA'));
    form.acroForm.dict.set(name('DR'), document.context.obj({ Font: {}, XObject: { Old: document.context.register(document.context.stream('SECRET DR')) } }));
    const { output } = await redact(document, [0]);
    expect(holds(output, 'SECRET')).toBe(false);
    expect(output.getForm().getFields().map((field) => field.getName())).toEqual(['person.city']);
    expect(output.getForm().getTextField('person.city').getText()).toBe('TAIPEI');

    // 整份都換成圖片時，表單和字型一個都不留。
    const whole = (await redact(document, [0, 1])).output;
    expect(whole.catalog.has(name('AcroForm'))).toBe(false);
    expect(everything(whole)).not.toContain('/BaseFont');
  });
});

it('drops the names of deleted resources from shared lists', async () => {
  const { document, pages } = await twoPages();
  shareResources(document, pages, { Scan: '(SECRET SCAN) Tj', Logo: '(LOGO) Tj' }, ['/Scan Do', '/Logo Do']);
  const { output } = await redact(document, [0]);
  const shared = output.getPages()[1].node.lookup(name('Resources'), PDFDict).lookup(name('XObject'), PDFDict);
  expect(shared.keys()).toEqual([name('Logo')]);
});

it('refuses when it cannot tell what the other pages use', async () => {
  const { document, pages } = await twoPages();
  pages[1].node.set(name('Contents'), document.context.register(document.context.stream('/Scan Do', { Filter: 'Unknown' })));
  await expect(redact(document, [0])).rejects.toThrow('form.pdf：有頁面的內容無法檢查');
});
