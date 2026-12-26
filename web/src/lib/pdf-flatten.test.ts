import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString, StandardFonts, type PDFObject, type PDFPage } from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { beforeEach, describe, expect, it } from 'vitest';
import { readStyle, type FieldPainter, type FieldText } from './pdf-field';
import { countAnnotations, flattenPdf } from './pdf-flatten';
import { listAnnotations } from './pdf-widgets';

const name = (value: string) => PDFName.of(value);
/** 1 × 1 的透明 PNG。 */
const DOT = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (char) => char.charCodeAt(0));
const painted: Array<FieldText & { width: number; height: number }> = [];
const paint: FieldPainter = async (field, { width, height }) => {
  painted.push({ ...field, width, height });
  return DOT;
};
beforeEach(() => { painted.length = 0; });

async function sample(edit: (document: PDFDocument, page: PDFPage) => void = () => undefined) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const { context, catalog } = document;
  const page = document.addPage([400, 400]);
  page.drawText('Body', { x: 20, y: 350, font: await document.embedFont(StandardFonts.Helvetica) });
  const form = document.getForm();
  const person = form.createTextField('group.person');
  person.setText('Alice');
  person.addToPage(page, { x: 20, y: 300, width: 100, height: 20 });
  const agree = form.createCheckBox('agree');
  agree.addToPage(page, { x: 20, y: 270, width: 15, height: 15 });
  agree.check();
  const look = context.register(context.stream('1 0 0 rg 0 0 10 10 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10] }));
  const add = (dict: Record<string, unknown>) => {
    const ref = context.register(context.obj({ Type: 'Annot', Rect: [200, 200, 220, 220], F: 4, ...dict } as Parameters<typeof context.obj>[0]) as PDFObject);
    page.node.addAnnot(ref);
    return ref;
  };
  const note = add({ Subtype: 'Text', Contents: PDFString.of('PRIVATENOTE'), AP: { N: look } });
  add({ Subtype: 'Popup', Parent: note });
  add({ Subtype: 'Square', C: [1, 0, 0] });
  add({ Subtype: 'Ink', F: 2, Contents: PDFString.of('HIDDENNOTE'), AP: { N: look } });
  add({ Subtype: 'Link', A: { S: 'URI', URI: PDFString.of('https://example.com/') } });
  // 文件結構也會連到欄位，欄位的內容不能因此留在檔案裡。
  catalog.set(name('StructTreeRoot'), context.register(context.obj({ Type: 'StructTreeRoot', K: { Type: 'OBJR', Obj: person.acroField.ref } })));
  catalog.set(name('OpenAction'), context.obj({ S: 'JavaScript', JS: PDFString.of('calculate()') }));
  edit(document, page);
  await document.flush();
  return new File([new Uint8Array(await document.save({ updateFieldAppearances: false }))], 'form.pdf');
}

/** 頁面內容畫了什麼、留下哪些註解，以及檔案裡的所有內容。 */
async function inspect({ buffer }: { buffer: ArrayBuffer }) {
  const document = await PDFDocument.load(buffer.slice(0), { updateMetadata: false });
  const page = document.getPage(0);
  const plain = new TextDecoder('latin1').decode(await document.save({ useObjectStreams: false, updateFieldAppearances: false }));
  const read = await (await getDocument({ data: new Uint8Array(buffer.slice(0)), verbosity: 0 }).promise).getPage(1);
  const { items } = await read.getTextContent();
  const { fnArray } = await read.getOperatorList();
  return {
    kinds: listAnnotations(page).map(({ dict }) => String(dict.lookup(name('Subtype')))), plain, counts: countAnnotations(document),
    text: items.flatMap((item) => ('str' in item && item.str.trim() ? [item.str] : [])),
    images: fnArray.filter((each) => each === OPS.paintImageXObject).length, catalog: document.catalog.keys().map(String),
  };
}
/** 拿掉欄位的外觀，就像只填了內容的檔案。 */
const forgetLooks = (page: PDFPage) => {
  for (const { dict } of listAnnotations(page)) if (dict.lookup(name('Subtype')) === name('Widget')) dict.delete(name('AP'));
};

describe('flattenPdf', () => {
  it('turns fields and notes into page content', async () => {
    const file = await sample();
    expect((await inspect({ buffer: await file.arrayBuffer() })).counts).toEqual({ fields: 2, notes: 3, bare: 1 });
    const { kinds, text, plain, catalog } = await inspect(await flattenPdf(file, { fields: true, notes: 'fix' }, paint));
    expect(kinds).toEqual(['/Square', '/Link']);
    expect(text).toEqual(['Body', 'Alice']);
    expect(painted).toEqual([]);
    expect(catalog).not.toContain('/AcroForm');
    expect(catalog).not.toContain('/OpenAction');
    for (const gone of ['PRIVATENOTE', 'HIDDENNOTE', 'group', 'agree', '/Popup']) expect(plain).not.toContain(gone);
  });

  it('can remove the notes and leave the form alone, or the other way round', async () => {
    const removed = await inspect(await flattenPdf(await sample(), { fields: false, notes: 'remove' }, paint));
    expect(removed.kinds).toEqual(['/Widget', '/Widget', '/Link']);
    expect(removed.catalog).toEqual(expect.arrayContaining(['/AcroForm', '/OpenAction']));
    expect(removed.plain).not.toContain('1 0 0 rg 0 0 10 10 re f');
    const kept = await inspect(await flattenPdf(await sample(), { fields: true, notes: 'keep' }, paint));
    expect(kept.kinds).toEqual(['/Text', '/Popup', '/Square', '/Ink', '/Link']);
    expect(kept.text).toEqual(['Body', 'Alice']);
  });

  it('writes the answers of forms that were saved without their looks', async () => {
    const file = await sample((document, page) => {
      forgetLooks(page);
      const { context } = document;
      const fields = document.getForm().acroForm.dict.lookup(name('Fields')) as PDFArray;
      const add = (dict: Record<string, unknown>) => {
        const ref = context.register(context.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [20, 100, 140, 120], F: 4, FT: 'Tx', ...dict } as Parameters<typeof context.obj>[0]) as PDFObject);
        page.node.addAnnot(ref);
        fields.push(ref);
      };
      add({ T: PDFString.of('a'), V: PDFHexString.fromText('第一行\r\n第二行'), Ff: 1 << 12, Q: 1, DA: PDFString.of('/Helv 9 Tf 0 0 1 rg'), MK: { R: 90, BC: [1, 0, 0] } });
      add({ T: PDFString.of('b'), V: PDFString.of('A1234'), Ff: 1 << 24, MaxLen: 10 });
      add({ T: PDFString.of('c'), V: PDFString.of('pass'), Ff: 1 << 13 });
      add({ T: PDFString.of('empty'), V: PDFString.of(' ') });
      add({ T: PDFString.of('hidden'), V: PDFString.of('HIDDENVALUE'), F: 2 });
      add({ T: PDFString.of('push'), FT: 'Btn', Ff: 1 << 16, V: 'On' });
    });
    const { images, plain } = await inspect(await flattenPdf(file, { fields: true, notes: 'keep' }, paint));
    const base = { size: 0, align: 0, multiline: false, cells: 0, color: 'rgb(0 0 0)', turn: 0, width: 120, height: 20 };
    expect(painted).toEqual([
      expect.objectContaining({ text: 'Alice', width: 101, height: 21 }),
      expect.objectContaining({ text: '✓', align: 1, width: 16 }),
      { ...base, text: '第一行\n第二行', multiline: true, align: 1, size: 9, color: 'rgb(0 0 255)', turn: 90 },
      { ...base, text: 'A1234', cells: 10 },
      { ...base, text: '••••' },
    ]);
    expect(images).toBe(5);
    expect(plain).not.toContain('HIDDENVALUE');
  });

  it('writes an answer whose look is still blank', async () => {
    const file = await sample((document, page) => {
      const blank: PDFRef = document.context.register(document.context.stream('/Tx BMC EMC', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20] }));
      (listAnnotations(page)[0]!.dict.lookup(name('AP')) as PDFDict).set(name('N'), blank as PDFObject);
    });
    await flattenPdf(file, { fields: true, notes: 'keep' }, paint);
    expect(painted.map(({ text }) => text)).toEqual(['Alice']);
  });
});

it('reads the size and colour of a field', () => {
  expect(readStyle('/Helv 12 Tf 0.5 g')).toEqual({ size: 12, color: 'rgb(128 128 128)' });
  expect(readStyle('0 1 1 0 k /F1 0 Tf')).toEqual({ size: 0, color: 'rgb(255 0 0)' });
  expect(readStyle('')).toEqual({ size: 0, color: 'rgb(0 0 0)' });
});
