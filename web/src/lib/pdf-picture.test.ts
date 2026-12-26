import { PDFDict, PDFDocument, PDFName, type PDFRawStream } from 'pdf-lib';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { composePdf } from './pdf-files';
import { bleed, picturePage, placePicture, readJpeg, readPicture, readPng } from './pdf-picture';
import { encodeLosslessPng, joinBytes, PNG_SIGNATURE, pngChunk, u16, u32 } from './png';

const segment = (marker: number, body: ArrayLike<number>) => joinBytes([[0xff, marker], u16(body.length + 2), body]);
const ascii = (text: string) => [...text].map((letter) => letter.charCodeAt(0));
/** 描述檔只看第 16–19 個位元組寫的顏色種類。 */
const profile = (kind: string) => joinBytes([new Uint8Array(16), ascii(kind), new Uint8Array(120)]);
const exif = (orientation: number, little: boolean) => {
  const short = (value: number) => (little ? [value & 255, value >> 8] : u16(value));
  return [...ascii('Exif\0\0'), ...ascii(little ? 'II' : 'MM'), ...short(42), ...(little ? [8, 0, 0, 0] : [0, 0, 0, 8]), ...short(1),
    ...short(0x0112), ...short(3), ...(little ? [1, 0, 0, 0] : [0, 0, 0, 1]), ...short(orientation), 0, 0, 0, 0, 0, 0];
};
const SCAN = [0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9];

/** 只有標記的 JPEG，用來檢查放進 PDF 的方式。 */
function jpeg({ frame = 0xc0, bits = 8, channels = 3, extra = [] }: { frame?: number; bits?: number; channels?: number; extra?: Uint8Array[] } = {}) {
  return joinBytes([[0xff, 0xd8], ...extra, segment(frame, [bits, ...u16(30, 40), channels, ...new Uint8Array(channels * 3)]), SCAN]);
}
const file = (bytes: Uint8Array<ArrayBuffer>, name: string) => new File([bytes], name);

describe('reading pictures', () => {
  it('keeps the JPEG data and moves the rotation and the colour profile out', () => {
    const rgb = profile('RGB ');
    const half = (order: number, data: Uint8Array) => segment(0xe2, joinBytes([ascii('ICC_PROFILE\0'), [order, 2], data]));
    const picture = readJpeg(jpeg({ extra: [segment(0xe1, exif(6, true)), half(2, rgb.subarray(70)), half(1, rgb.subarray(0, 70))] }))!;
    expect(picture).toMatchObject({ width: 40, height: 30, orientation: 6, channels: 3, filter: 'DCTDecode', profile: { data: rgb, packed: false } });
    expect(picture.data).toEqual(jpeg());
    expect(readJpeg(jpeg({ extra: [segment(0xe1, exif(8, false))] }))!.orientation).toBe(8);
  });

  it('leaves out a profile for another kind of colour, and JPEGs a PDF cannot hold', () => {
    const icc = segment(0xe2, joinBytes([ascii('ICC_PROFILE\0'), [1, 1], profile('RGB ')]));
    expect(readJpeg(jpeg({ channels: 1, extra: [icc] }))!.profile).toBeUndefined();
    expect(readJpeg(jpeg({ frame: 0xc2 }))).not.toBeNull();
    for (const bad of [jpeg({ channels: 4 }), jpeg({ frame: 0xc3 }), jpeg({ frame: 0xc9 }), jpeg({ bits: 12 }), Uint8Array.of(1, 2, 3)]) expect(readJpeg(bad)).toBeNull();
  });

  it('uses the PNG data as it is unless it is transparent or interlaced', async () => {
    const png = (color: number, interlace: number, ...extra: Uint8Array[]) => joinBytes([
      PNG_SIGNATURE, pngChunk('IHDR', [...u32(4, 2), 8, color, 0, 0, interlace]), ...extra, pngChunk('IDAT', [1, 2]), pngChunk('IDAT', [3]), pngChunk('IEND', []),
    ]);
    expect(readPng(png(2, 0))).toMatchObject({ width: 4, height: 2, bits: 8, channels: 3, data: Uint8Array.of(1, 2, 3) });
    expect(readPng(png(0, 0))!.channels).toBe(1);
    expect(readPng(png(3, 0, pngChunk('PLTE', [1, 2, 3])))!.palette).toEqual(Uint8Array.of(1, 2, 3));
    for (const other of [png(6, 0), png(4, 0), png(2, 1), png(3, 0), png(2, 0, pngChunk('tRNS', [0, 0, 0, 0, 0, 0])), png(2, 0, pngChunk('eXIf', [0]))]) expect(readPng(other)).toBeNull();

    // 灰階圖帶著彩色的描述檔時不用它。
    const icc = (kind: string) => pngChunk('iCCP', joinBytes([ascii('any\0\0'), deflateSync(profile(kind))]));
    const read = async (color: number, kind: string) => (await readPicture(file(png(color, 0, icc(kind)), 'a.png'), (bytes) => bytes)).profile;
    expect(await read(2, 'RGB ')).toMatchObject({ packed: true });
    expect(await read(0, 'RGB ')).toBeUndefined();
  });
});

describe('placing pictures', () => {
  /** 圖片左上、右上、左下角各自落在頁面的哪一角。 */
  const corners = (orientation: number) => {
    const [a, b, c, d, e, f] = placePicture(orientation, { x: 0, y: 0, width: 2, height: 1 });
    return [[0, 1], [1, 1], [0, 0]].map(([u, v]) => `${b * u! + d * v! + f ? 'top' : 'bottom'} ${a * u! + c * v! + e ? 'right' : 'left'}`);
  };

  it('turns every way a camera can be held', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((orientation) => corners(orientation))).toEqual([
      ['top left', 'top right', 'bottom left'], ['top right', 'top left', 'bottom right'],
      ['bottom right', 'bottom left', 'top right'], ['bottom left', 'bottom right', 'top left'],
      ['top left', 'bottom left', 'top right'], ['top right', 'bottom right', 'top left'],
      ['bottom right', 'top right', 'bottom left'], ['bottom left', 'top left', 'bottom right'],
    ]);
  });

  it('fits A4 in the direction of the picture, or keeps the size of the picture', () => {
    const wide = picturePage(2400, 1200, 'a4');
    expect([wide.page.width, wide.page.height].map(Math.round)).toEqual([842, 595]);
    expect(wide.box.x).toBeCloseTo(24);
    expect(wide.box.width / wide.box.height).toBeCloseTo(2);
    expect(wide.box.y * 2 + wide.box.height).toBeCloseTo(wide.page.height);
    expect(picturePage(2400, 1200, 'a4-portrait').page.width).toBeCloseTo(595.28);
    expect(picturePage(600, 2400, 'a4').page.width).toBeCloseTo(595.28);
    expect(picturePage(640, 480, 'original')).toEqual({ page: { width: 480, height: 360 }, box: { x: 0, y: 0, width: 480, height: 360 } });
  });
});

describe('merging pictures and PDFs', () => {
  async function document(name: string, pages: number) {
    const doc = await PDFDocument.create();
    for (let page = 0; page < pages; page++) doc.addPage([100, 200]);
    return new File([new Uint8Array(await doc.save())], name);
  }
  const imagesOf = (doc: PDFDocument, page: number) => {
    const all = doc.getPage(page).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    return all ? all.keys().map((key) => all.lookup(key) as PDFRawStream) : [];
  };

  it('puts each picture on its own page, untouched, and shares the colour profile', async () => {
    const icc = segment(0xe2, joinBytes([ascii('ICC_PROFILE\0'), [1, 1], profile('RGB ')]));
    const photo = jpeg({ extra: [segment(0xe1, exif(6, true)), icc] });
    const png = await encodeLosslessPng(Uint8ClampedArray.from({ length: 300 * 4 }, (_, at) => (at % 4 === 3 ? 255 : (at * 7) % 251)), { width: 300, height: 1 });
    const steps: string[] = [];
    const { buffer, pageCount } = await composePdf([
      { file: file(photo, 'a.jpg'), range: '', picture: true }, { file: await document('b.pdf', 2), range: '2' },
      { file: file(photo, 'c.jpg'), range: '', picture: true }, { file: file(png, 'd.png'), range: '', picture: true },
    ], { onProgress: (done, total) => steps.push(`${done}/${total}`) });
    const doc = await PDFDocument.load(buffer);
    expect(pageCount).toBe(4);
    expect(steps).toEqual(['1/4', '2/4', '3/4', '4/4']);
    // 橫的照片轉正後是直的，所以用直頁。
    expect(doc.getPages().map((page) => Math.round(page.getWidth()))).toEqual([595, 100, 595, 842]);
    const [first, third] = [imagesOf(doc, 0)[0]!, imagesOf(doc, 2)[0]!];
    expect(first.contents).toEqual(jpeg());
    expect(first.dict.get(PDFName.of('ColorSpace'))!.toString()).toBe(third.dict.get(PDFName.of('ColorSpace'))!.toString());
    expect(String(imagesOf(doc, 3)[0]!.dict.get(PDFName.of('DecodeParms')))).toMatch(/Predictor 15/);
  });

  it('starts each document on the front side, and keeps pictures in a row together', async () => {
    const picture = { file: file(jpeg(), 'a.jpg'), range: '', picture: true };
    const three = { file: await document('b.pdf', 3), range: '' };
    const { buffer } = await composePdf([three, picture, picture, picture, three, picture], { even: true });
    const blank = (await PDFDocument.load(buffer)).getPages().map((page) => (page.node.Contents() || page.getWidth() === 100 ? 'x' : '-')).join('');
    // 三頁＋空白、三張圖＋空白、三頁＋空白、一張圖。空白頁和前一頁一樣大，所以 PDF 後面的看不出來，用頁數確認。
    expect(blank).toBe('xxxxxxx-xxxxx');
  });

  it('gives invisible pixels the color next to them, so edges do not turn gray', () => {
    const [red, blue, none] = [[255, 0, 0], [0, 0, 255], [0, 0, 0]];
    const colors = Uint8Array.from([none, none, none, none, red, blue, none, none, none].flat());
    bleed(colors, Uint8Array.from([0, 0, 0, 0, 255, 9, 0, 0, 0]), 3);
    expect([...colors]).toEqual([red, red, blue, red, red, blue, red, red, blue].flat());
    const empty = new Uint8Array(6);
    bleed(empty, new Uint8Array(2), 2);
    expect([...empty]).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('names the picture that cannot be read', async () => {
    await expect(composePdf([{ file: new File(['nope'], 'broken.jpg'), range: '', picture: true }])).rejects.toThrow(/^broken\.jpg：/);
  });
});
