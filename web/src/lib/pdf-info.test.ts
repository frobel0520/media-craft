import { PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, type PDFContext } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { PdfInfoTexts } from './pdf-limits';
import { fromXmp, hasPhotoInfo, readPdfDate, readPdfInfo, setPdfInfo } from './pdf-info';

const name = (value: string) => PDFName.of(value);
/** 標頭、EXIF、XMP 以外的必要區段、影像資料；不是真的圖片，只檢查區段有沒有留下。 */
const PHOTO = Uint8Array.of(
  0xff, 0xd8, 0xff, 0xe1, 0, 10, ...new TextEncoder().encode('Exif\0GPS'), 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9,
);
const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description pdf:Producer="Lib &amp; Co" pdfaid:part="2">
  <pdfaid:conformance>B</pdfaid:conformance>
  <dc:title><rdf:Alt><rdf:li xml:lang="x-default">合約 &lt;草稿&gt;</rdf:li></rdf:Alt></dc:title>
  <dc:creator><rdf:Seq><rdf:li>王小明</rdf:li><rdf:li>李四</rdf:li></rdf:Seq></dc:creator>
  <xmp:ModifyDate>2020-01-02T03:04:05Z</xmp:ModifyDate><xmpMM:History><rdf:Seq/></xmpMM:History>
</rdf:Description></rdf:RDF></x:xmpmeta>`;

async function sample({ xmp = XMP, info = true } = {}, edit: (context: PDFContext, document: PDFDocument) => void = () => undefined) {
  const document = await PDFDocument.create({ updateMetadata: false });
  const { context, catalog } = document;
  const page = document.addPage([300, 300]);
  if (info) {
    context.trailerInfo.Info = context.register(context.obj({
      Title: PDFHexString.fromText('合約 <草稿>'), Author: PDFHexString.fromText('王小明'), Creator: PDFString.of('Writer 9'),
      CreationDate: PDFString.of("D:20190501120000+08'00'"), Company: PDFHexString.fromText('範例公司'), Trapped: 'False',
    }));
  }
  if (xmp) catalog.set(name('Metadata'), context.register(context.flateStream(new TextEncoder().encode(xmp), { Type: 'Metadata', Subtype: 'XML' })));
  const photo = context.register(context.stream(PHOTO, { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, Filter: 'DCTDecode' }));
  page.node.newXObject('Photo', photo);
  page.node.set(name('PieceInfo'), context.obj({ App: { Private: PDFString.of('PRIVATE') } }));
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [0, 0, 9, 9], T: PDFHexString.fromText('陳大文'), M: PDFString.of('D:2023') })));
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Widget', Rect: [0, 0, 9, 9], T: PDFString.of('field-name') })));
  await document.attach(new Uint8Array([1]), '名單.csv');
  // 改版前留下、已經沒有用到的資料。
  context.register(context.obj({ Author: PDFString.of('OLDAUTHOR') }));
  edit(context, document);
  return new File([new Uint8Array(await document.save({ useObjectStreams: false }))], 'contract.pdf');
}
const texts = (change: Partial<PdfInfoTexts> = {}): PdfInfoTexts => ({ title: '合約 <草稿>', author: '王小明', subject: '', keywords: '', ...change });
const toFile = ({ buffer }: { buffer: ArrayBuffer }) => new File([buffer], 'done.pdf');
/** 檔案裡的所有內容；先存成不壓縮的，才找得到文字。 */
async function latin(file: File) {
  const document = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  return new TextDecoder('latin1').decode(await document.save({ useObjectStreams: false }));
}

describe('readPdfInfo', () => {
  it('lists the document information, wherever it is stored', async () => {
    expect(await readPdfInfo(await sample())).toEqual({
      texts: texts(),
      rows: [
        { label: '製作的軟體', value: 'Writer 9' }, { label: '轉成 PDF 的軟體', value: 'Lib & Co' }, { label: '建立時間', value: '2019/05/01 12:00' },
        { label: '修改時間', value: '2020/01/02 03:04' }, { label: 'Company', value: '範例公司' }, { label: '編輯紀錄', value: '有' },
        { label: '註解的作者', value: '陳大文' }, { label: '照片的拍攝資訊', value: '1 張照片' },
      ],
      attachments: ['名單.csv'], fields: 1, notes: 1, bare: 1,
    });
    expect((await readPdfInfo(await sample({ info: false }))).texts).toEqual(texts({ author: '王小明、李四' }));
  });

  it('explains a file it cannot read', async () => {
    await expect(readPdfInfo(new File(['nothing'], 'a.pdf'))).rejects.toThrow('a.pdf：無法讀取 PDF');
  });
});

describe('setPdfInfo', () => {
  it('changes a field in both places and keeps the rest', async () => {
    const changed = toFile(await setPdfInfo(await sample(), texts({ title: '新的 & 標題' }), false));
    const before = await readPdfInfo(await sample());
    const { rows, ...rest } = await readPdfInfo(changed);
    expect(rest).toEqual({ ...before, rows: undefined, texts: texts({ title: '新的 & 標題' }) });
    expect(rows).toEqual(before.rows.filter(({ label }) => label !== '編輯紀錄'));
    const document = await PDFDocument.load(await changed.arrayBuffer(), { updateMetadata: false });
    const xml = new TextDecoder().decode((document.catalog.lookup(name('Metadata')) as PDFRawStream).contents);
    expect(['dc:title', 'dc:creator', 'pdfaid:part', 'pdfaid:conformance', 'xmp:CreateDate'].map((key) => fromXmp(xml, key)))
      .toEqual(['新的 & 標題', '王小明、李四', '2', 'B', '2019-05-01T12:00:00+08:00']);
  });

  it('removes everything, including what is hidden in pages, notes, photos and old versions', async () => {
    const wiped = toFile(await setPdfInfo(await sample(), texts({ title: '', author: '' }), true));
    expect(await readPdfInfo(wiped)).toEqual({ texts: texts({ title: '', author: '' }), rows: [], attachments: ['名單.csv'], fields: 1, notes: 1, bare: 1 });
    const text = await latin(wiped);
    for (const secret of ['PRIVATE', 'OLDAUTHOR', 'Writer', 'Exif', 'GPS', 'D:2023', 'xmpMM']) expect(text).not.toContain(secret);
    expect(text).toContain('field-name');
    // 長期保存的標示要留著。
    expect(text).toContain('<pdfaid:part>2</pdfaid:part>');
    const plain = toFile(await setPdfInfo(await sample({ xmp: XMP.replaceAll('pdfaid', 'other') }), texts({ title: '', author: '' }), true));
    expect(await latin(plain)).not.toContain('/Metadata');
  });

  it('does not add a second copy to a file without one', async () => {
    const changed = toFile(await setPdfInfo(await sample({ xmp: '', info: false }), texts({ keywords: 'a, b' }), false));
    expect((await readPdfInfo(changed)).texts).toEqual(texts({ keywords: 'a, b' }));
    expect(await latin(changed)).not.toContain('/Metadata');
  });
});

it('reads the dates that PDF files use', () => {
  expect(['D:20190501120000Z', 'D:2019', "20190501120000-05'30'", 'yesterday'].map((date) => readPdfDate(date)))
    .toEqual(['2019/05/01 12:00', '2019/01/01', '2019/05/01 12:00', 'yesterday']);
  expect(["D:20190501120000-05'30'", 'D:20190501120000Z', 'D:20190501', 'x', '2019-05-01T12:00:00+08:00'].map((date) => readPdfDate(date, true)))
    .toEqual(['2019-05-01T12:00:00-05:30', '2019-05-01T12:00:00Z', '2019-05-01', '', '2019-05-01T12:00:00+08:00']);
  expect(readPdfDate('2019-05-01T12:34:56+08:00')).toBe('2019/05/01 12:34');
});

it('finds photo information only in front of the picture', () => {
  expect(hasPhotoInfo(PHOTO)).toBe(true);
  expect(hasPhotoInfo(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 2, 0xff, 0xda, 0, 2, 0xff, 0xe1, 0, 2, 0, 0))).toBe(false);
});

it('reads names that contain references', () => {
  expect(fromXmp('<dc:title>A &#x4E2D;&#25991; &quot;B&quot; &unknown;</dc:title>', 'dc:title')).toBe('A 中文 "B" &unknown;');
  expect(fromXmp("<rdf:Description xmp:CreatorTool='Tool'/>", 'xmp:CreatorTool')).toBe('Tool');
  expect(fromXmp('<rdf:Description/>', 'dc:title')).toBe('');
});
