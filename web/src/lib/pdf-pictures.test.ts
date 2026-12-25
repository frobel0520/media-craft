import { PDFDocument, PDFName, type PDFObject, type PDFRef } from 'pdf-lib';
import { beforeEach, expect, it } from 'vitest';
import { isTiny, pictureNames } from './pdf-picture-list';
import { findPictures } from './pdf-pictures';

const name = (value: string) => PDFName.of(value);
/** 灰階、寬 2 高 1 的 JPEG，內容只要讀得到大小就好。 */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 2, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9]);
let document: PDFDocument;

beforeEach(async () => { document = await PDFDocument.create(); });

function image(contents: Uint8Array, dict: Record<string, unknown> = {}): PDFRef {
  const { context } = document;
  return context.register(context.stream(contents, {
    Type: 'XObject', Subtype: 'Image', Width: 2, Height: 1, ColorSpace: 'DeviceGray', BitsPerComponent: 8, ...dict,
  } as never));
}
const jpeg = (last: number, dict = {}) => image(JPEG.map((value, index) => (index === 27 ? last : value)), { Filter: 'DCTDecode', ...dict });
const pixels = (...values: number[]) => image(new Uint8Array(values));

function page(content: string, xobjects: Record<string, PDFObject>) {
  const { context } = document;
  const added = document.addPage([100, 100]);
  added.node.set(name('Resources'), context.obj({ XObject: xobjects } as never));
  added.node.set(name('Contents'), context.register(context.stream(content)));
  return added;
}
const find = async (seen: number[] = []) => findPictures(new File([new Uint8Array(await document.save())], 'a.pdf'), (done) => seen.push(done));
/** 分辨是哪一張：JPEG 看最後一個資料位元組，其他看是第幾頁。 */
const marks = ({ pictures }: Awaited<ReturnType<typeof find>>) =>
  pictures.map(({ page: at, source }) => `${at}:${typeof source === 'number' ? `頁${source}` : new Uint8Array(source)[27]}`);

it('lists each picture once, on the first page that draws it, in drawing order', async () => {
  const [one, two, unused] = [jpeg(1), jpeg(2), jpeg(3)];
  const all = { A: one, B: two, C: unused };
  page('/B Do /A Do', all);
  // 另外存的一份，內容一模一樣。
  page('/A Do /D Do /E Do', { ...all, D: jpeg(2), E: jpeg(4) });
  const seen: number[] = [];
  const found = await find(seen);
  expect(marks(found)).toEqual(['0:2', '0:1', '1:4']);
  expect(found).toMatchObject({ pageCount: 2, sheets: null });
  expect(seen).toEqual([0, 1, 2]);
});

it('finds pictures inside forms and stamps, without wandering to other pages', async () => {
  const { context } = document;
  const form = (inner: PDFObject) => context.register(context.stream('/In Do', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: { XObject: { In: inner } } } as never));
  const first = page('/F Do', { F: form(jpeg(1)) });
  const second = page('/G Do', { G: jpeg(2) });
  first.node.set(name('Annots'), context.obj([
    { Type: 'Annot', Subtype: 'Link', A: { S: 'GoTo', D: [second.ref, 'Fit'] } },
    { Type: 'Annot', Subtype: 'Stamp', P: first.ref, AP: { N: form(jpeg(3)) } },
    { Type: 'Annot', Subtype: 'Widget', AP: { N: { A: form(jpeg(4)), Off: form(jpeg(5)) } } },
  ] as never));
  expect(marks(await find())).toEqual(['0:1', '0:3', '0:4', '0:5', '1:2']);
});

it('keeps the original JPEG unless colours or transparency would be lost', async () => {
  page('/A Do /B Do /C Do /D Do /E Do /F Do', {
    A: jpeg(1),
    B: jpeg(2, { SMask: pixels(255, 255) }),
    C: jpeg(3, { SMask: pixels(255, 90) }),
    D: jpeg(4, { Decode: [1, 0] }),
    E: jpeg(5, { ColorSpace: 'DeviceCMYK' }),
    F: pixels(10, 20),
  });
  const found = await find();
  expect(marks(found)).toEqual(['0:1', '0:2', '0:頁0', '0:頁1', '0:頁2', '0:頁3']);
  expect(found.pictures.map(({ clear }) => clear)).toEqual([false, false, true, false, false, false]);
  expect(new Uint8Array(found.pictures[0].source as ArrayBuffer)).toEqual(JPEG.map((value, index) => (index === 27 ? 1 : value)));
  const sheets = await PDFDocument.load(found.sheets!);
  expect(sheets.getPages().map((sheet) => sheet.getSize())).toEqual(Array.from({ length: 4 }, () => ({ width: 2, height: 1 })));
});

it('returns nothing when the pages only have text', async () => {
  page('BT ET', {});
  expect(await find()).toEqual({ pageCount: 1, pictures: [], sheets: null });
});

it('names files by page and tells icons from pictures', () => {
  const at = (index: number, type = 'image/jpeg') => ({ page: index, type });
  expect(pictureNames('報告.PDF', [at(2), at(2, 'image/png'), at(11)], 12)).toEqual(['報告-p03-1.jpg', '報告-p03-2.png', '報告-p12-1.jpg']);
  expect([[48, 48], [2000, 3], [64, 16], [300, 200]].map(([width, height]) => isTiny({ width, height }))).toEqual([true, true, false, false]);
});
