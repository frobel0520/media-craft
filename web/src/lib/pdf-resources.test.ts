import { PDFDict, PDFDocument, PDFName, PDFRawStream, type PDFObject } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { composePdf, splitPdf } from './pdf-files';

const name = (value: string) => PDFName.of(value);

/** 兩頁共用同一份資源清單，像 LibreOffice 輸出的檔案；`contents` 是每一頁的內容。 */
async function shared(contents: string[], build: (doc: PDFDocument, image: (label: string) => PDFObject) => Record<string, Record<string, PDFObject>>) {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const image = (label: string) => context.register(context.stream(label, { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
  const resources = context.register(context.obj(build(doc, image) as never));
  for (const content of contents) {
    const page = doc.addPage([100, 100]);
    page.node.set(name('Resources'), resources);
    page.node.set(name('Contents'), context.register(context.flateStream(content)));
  }
  return new File([new Uint8Array(await doc.save())], 'shared.pdf');
}

/** 檔案裡所有的資料流，讀成文字。 */
async function streamsIn(buffer: ArrayBuffer) {
  const doc = await PDFDocument.load(buffer);
  return doc.context.enumerateIndirectObjects().flatMap(([, item]) => (item instanceof PDFRawStream ? [new TextDecoder().decode(item.contents)] : []));
}
const keysOf = async (buffer: ArrayBuffer, category: string) => {
  const group = (await PDFDocument.load(buffer)).getPage(0).node.Resources()!.lookup(name(category), PDFDict);
  return group.keys().map(String);
};

describe('pages taken out of a PDF', () => {
  it('carry only the images they draw, not those of the other pages', async () => {
    const file = await shared(['/Im1 Do', 'q /Im#32 Do Q'], (_, image) => ({ XObject: { Im1: image('FIRST'), Im2: image('SECOND') } }));
    const [one, two] = await splitPdf(file, [{ first: 0, last: 0 }, { first: 1, last: 1 }], () => undefined);
    expect((await streamsIn(one)).join()).toMatch(/FIRST/);
    expect((await streamsIn(one)).join()).not.toMatch(/SECOND/);
    expect((await streamsIn(two)).join()).toMatch(/SECOND/);
    expect((await streamsIn(two)).join()).not.toMatch(/FIRST/);
    // 擷取頁面也一樣；整份都留下時，清單維持原樣。
    expect(await keysOf((await composePdf([{ file, range: '2' }])).buffer, 'XObject')).toEqual(['/Im2']);
    expect(await keysOf((await composePdf([{ file, range: '' }])).buffer, 'XObject')).toEqual(['/Im1', '/Im2']);
  });

  it('keep what a drawing without its own list borrows from the page', async () => {
    const file = await shared(['/Fm Do', '/Im2 Do'], ({ context }, image) => ({
      XObject: {
        Fm: context.register(context.flateStream('/Inner Do', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1] })),
        Inner: image('FIRST'), Im2: image('SECOND'),
      },
    }));
    const [one] = await splitPdf(file, [{ first: 0, last: 0 }], () => undefined);
    expect(await keysOf(one, 'XObject')).toEqual(['/Fm', '/Inner']);
  });

  it('keep the whole list when the content cannot be read', async () => {
    const doc = await PDFDocument.load(await (await shared(['/Im1 Do', ''], (_, image) => ({ XObject: { Im1: image('FIRST'), Im2: image('SECOND') } }))).arrayBuffer());
    doc.getPage(0).node.set(name('Contents'), doc.context.register(PDFRawStream.of(doc.context.obj({ Filter: 'JBIG2Decode' }) as PDFDict, new Uint8Array([1]))));
    const [one] = await splitPdf(new File([new Uint8Array(await doc.save())], 'odd.pdf'), [{ first: 0, last: 0 }], () => undefined);
    expect(await keysOf(one, 'XObject')).toEqual(['/Im1', '/Im2']);
  });
});
