import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, type PDFObject, type PDFPage } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { copyPages, openSource } from './pdf-copy';
import type { FieldText } from './pdf-field';
import { listAnnotations } from './pdf-widgets';

const name = (value: string) => PDFName.of(value);
type Literal = Parameters<PDFDocument['context']['obj']>[0];
const add = (page: PDFPage, dict: Record<string, unknown>) => {
  const { context } = page.doc;
  const ref = context.register(context.obj({ Type: 'Annot', Rect: [20, 20, 60, 40], F: 4, ...dict } as Literal) as PDFObject);
  page.node.addAnnot(ref);
  return ref;
};
async function open(edit: (document: PDFDocument, pages: PDFPage[]) => void) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const pages = [document.addPage([200, 200]), document.addPage([210, 200])];
  edit(document, pages);
  await document.flush();
  return openSource(new File([new Uint8Array(await document.save({ updateFieldAppearances: false }))], 'a.pdf'));
}
async function save(output: PDFDocument, pages: PDFPage[]) {
  for (const page of pages) output.addPage(page);
  const bytes = await output.save({ useObjectStreams: false });
  const texts: string[] = [];
  const shown = await getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  for (let page = 1; page <= shown.numPages; page++) {
    texts.push((await (await shown.getPage(page)).getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join(''));
  }
  return { document: await PDFDocument.load(bytes), plain: new TextDecoder('latin1').decode(bytes), texts };
}
const kinds = (page: PDFPage) => listAnnotations(page).map(({ dict }) => String(dict.lookup(name('Subtype'))).slice(1));

describe('copying pages with notes and forms', () => {
  it('keeps notes with their windows and replies, but nothing that leads to another page', async () => {
    const source = await open((document, [first, second]) => {
      const { context } = document;
      const look = context.register(context.stream('1 0 0 rg 0 0 40 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 40, 20] }));
      second!.node.set(name('Private'), PDFString.of('OTHER PAGE'));
      const note = add(first!, { Subtype: 'Text', Contents: PDFString.of('NOTE'), T: PDFString.of('Alice'), AP: { N: look }, P: first!.ref, AA: { E: { S: 'GoTo', D: [second!.ref, 'Fit'] } } });
      const popup = add(first!, { Subtype: 'Popup', Parent: note, P: second!.ref });
      context.lookup(note, PDFDict).set(name('Popup'), popup);
      add(first!, { Subtype: 'Text', Contents: PDFString.of('REPLY'), IRT: note });
      add(first!, { Subtype: 'Ink', IRT: add(second!, { Subtype: 'Square' }), InkList: [[1, 2, 3, 4]] });
      add(first!, { Subtype: 'Screen', A: { S: 'JavaScript', JS: PDFString.of('BAD') } });
      add(first!, { Subtype: 'FileAttachment', FS: { Type: 'Filespec', F: PDFString.of('data.csv') } });
    });
    const output = await PDFDocument.create();
    const { document, plain } = await save(output, await copyPages(output, source, [0, 0]));
    expect(plain).not.toMatch(/OTHER PAGE|BAD|GoTo/);
    const pages = document.getPages();
    const lists = pages.map(listAnnotations);
    for (const page of pages) expect(kinds(page)).toEqual(['Text', 'Popup', 'Text', 'Ink', 'FileAttachment']);
    expect(new Set(lists.flat().map(({ entry }) => entry)).size).toBe(10);
    // 第二份的視窗與回覆，指向第二份自己的便利貼。
    for (const [note, popup, reply, ink] of lists) {
      expect([note!.dict.get(name('Popup')), popup!.dict.get(name('Parent')), reply!.dict.get(name('IRT')), ink!.dict.get(name('IRT'))]).toEqual([popup!.entry, note!.entry, note!.entry, undefined]);
      expect(note!.dict.lookup(name('Contents'), PDFString).asString()).toBe('NOTE');
    }
  });

  it('turns the answers of a form into page content, once per page', async () => {
    const painted: FieldText[] = [];
    const source = await open((document, [first, second]) => {
      const form = document.getForm();
      const person = form.createTextField('person');
      person.setText('Alice');
      person.addToPage(first!, { x: 20, y: 100, width: 100, height: 20 });
      const other = form.createTextField('other');
      other.setText('Bob');
      other.addToPage(second!, { x: 20, y: 100, width: 100, height: 20 });
      // 只存了內容、沒有存外觀的欄位，要自己寫上去。
      (form.acroForm.dict.lookup(name('Fields')) as PDFArray).push(add(first!, { Subtype: 'Widget', FT: 'Tx', T: PDFString.of('bare'), V: PDFString.of('Carol') }));
    });
    const paint = async (field: FieldText) => {
      painted.push(field);
      return Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (char) => char.charCodeAt(0));
    };
    for (let round = 0; round < 2; round++) {
      const output = await PDFDocument.create();
      const { document, plain, texts } = await save(output, await copyPages(output, source, [0], paint));
      expect(texts).toEqual(['Alice']);
      expect(kinds(document.getPage(0))).toEqual([]);
      expect(document.catalog.has(name('AcroForm'))).toBe(false);
      expect(plain).not.toMatch(/Bob|person/);
    }
    expect(painted.map(({ text }) => text)).toEqual(['Carol']);
  });
});
