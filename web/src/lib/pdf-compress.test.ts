import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, StandardFonts } from 'pdf-lib';
import { deflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { bareJpeg, compressPdf, fitImage, undoPredictor, type JpegEncoder } from './pdf-compress';

const n = (value: string) => PDFName.of(value);
const segment = (marker: number, ...body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
/** 只有標頭的 JPEG，後面補滿到指定大小。 */
function jpeg(width: number, height: number, components: number, size = 20_000) {
  const head = [
    0xff, 0xd8, ...segment(0xe0, 1), ...segment(0xe1, 69, 120), ...segment(0xe2, 73, 67), ...segment(0xee, 65),
    ...segment(0xc0, 8, height >> 8, height & 255, width >> 8, width & 255, components), ...segment(0xda, 1),
  ];
  const bytes = new Uint8Array(size);
  bytes.set(head);
  return bytes;
}

type Literal = Record<string, string | number | boolean | number[] | Record<string, number>>;
type Entry = { dict: Literal; data: Uint8Array };
async function pdf(entries: Entry[], edit?: (doc: PDFDocument) => void) {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]).drawText('keep this text', { font: await doc.embedFont(StandardFonts.Helvetica) });
  const refs = entries.map(({ dict, data }) => doc.context.register(PDFRawStream.of(
    doc.context.obj({ Type: 'XObject', Subtype: 'Image', BitsPerComponent: 8, ...dict } as Literal), data)));
  const images = doc.context.obj(Object.fromEntries(refs.map((ref, index) => [`I${index}`, ref])));
  doc.getPage(0).node.normalizedEntries().Resources.set(n('XObject'), images);
  edit?.(doc);
  return { refs, file: new File([new Uint8Array(await doc.save())], 'scan.pdf') };
}
const imageAt = (doc: PDFDocument, ref: PDFRef) => doc.context.lookup(ref) as PDFRawStream;
const small: JpegEncoder = async () => new Uint8Array([1, 2, 3]);
async function run(entries: Entry[], encode: JpegEncoder = small, level: 'clear' | 'balanced' | 'small' = 'balanced') {
  const { refs, file } = await pdf(entries);
  const spy = vi.fn(encode);
  const result = await compressPdf(file, level, () => undefined, spy);
  const doc = await PDFDocument.load(result.buffer);
  return { calls: spy.mock.calls, result, streams: refs.map((ref) => imageAt(doc, ref)), doc };
}
const rgb = { ColorSpace: 'DeviceRGB', Filter: 'DCTDecode', Width: 2480, Height: 3508 };
const noise = (length: number) => Uint8Array.from({ length }, (_, index) => (index * 7919) % 251);

describe('compressPdf', () => {
  it('shrinks page-size scans to the chosen resolution and swaps in the new picture', async () => {
    const { calls, streams, doc } = await run([{ dict: rgb, data: jpeg(2480, 3508, 3) }]);
    expect(calls[0].slice(1)).toEqual([1240, 1753, 0.72]);
    const [{ dict, contents }] = streams;
    expect([dict.get(n('Width')), dict.get(n('Height'))].map(String)).toEqual(['1240', '1753']);
    expect(dict.get(n('ColorSpace'))).toBe(n('DeviceRGB'));
    expect([...contents]).toEqual([1, 2, 3]);
    expect(doc.getPage(0).node.Contents()).toBeDefined();
  });

  it('turns grey pictures into colour ones, because that is what the browser writes', async () => {
    const { streams } = await run([{ dict: { ...rgb, ColorSpace: 'DeviceGray', Decode: [0, 1] }, data: jpeg(100, 100, 1) }]);
    expect(streams[0].dict.get(n('ColorSpace'))).toBe(n('DeviceRGB'));
    expect(streams[0].dict.has(n('Decode'))).toBe(false);
  });

  it('reads uncompressed-style pixels, including the row filters other programs add', async () => {
    const [width, height] = [100, 60];
    const pixels = noise(width * height * 3);
    const rows = new Uint8Array(height * (width * 3 + 1));
    for (let row = 0; row < height; row++) {
      rows[row * (width * 3 + 1)] = 1;
      for (let i = 0; i < width * 3; i++) {
        const at = row * width * 3 + i;
        rows[row * (width * 3 + 1) + 1 + i] = pixels[at] - (i >= 3 ? pixels[at - 3] : 0);
      }
    }
    const base = { ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', Width: width, Height: height };
    const { calls } = await run([
      { dict: base, data: new Uint8Array(deflateSync(pixels, { level: 0 })) },
      { dict: { ...base, DecodeParms: { Predictor: 15, Colors: 3, Columns: width } }, data: new Uint8Array(deflateSync(rows, { level: 0 })) },
    ]);
    expect(calls).toHaveLength(2);
    for (const [source] of calls) {
      if (source.type !== 'pixels') throw new Error('expected pixels');
      expect([...source.rgba.slice(4, 8)]).toEqual([pixels[3], pixels[4], pixels[5], 255]);
      expect(source.rgba.at(-2)).toBe(pixels.at(-1));
    }
  });

  it.each([
    ['CMYK', { ...rgb, ColorSpace: 'DeviceCMYK' }, jpeg(100, 100, 4)],
    ['inverted colours', { ...rgb, Decode: [1, 0, 1, 0, 1, 0] }, jpeg(100, 100, 3)],
    ['a colour used as transparency', { ...rgb, Mask: [0, 0, 0, 0, 0, 0] }, jpeg(100, 100, 3)],
    ['a stencil', { ImageMask: true, Filter: 'FlateDecode', Width: 10, Height: 10 }, noise(20_000)],
    ['JPEG 2000', { ...rgb, Filter: 'JPXDecode' }, noise(20_000)],
    ['a header that disagrees with the document', rgb, jpeg(100, 100, 1)],
    ['a damaged picture', rgb, noise(20_000)],
    ['a small icon', rgb, jpeg(100, 100, 3, 4_000)],
  ])('leaves %s alone', async (_, dict, data) => {
    const { calls, streams } = await run([{ dict, data }]);
    expect(calls).toHaveLength(0);
    expect(streams[0].contents).toEqual(data);
  });

  it('keeps transparency masks, and pictures blended with theirs, as they are', async () => {
    const gray = { ColorSpace: 'DeviceGray', Filter: 'FlateDecode', Width: 200, Height: 100 };
    const mask = new Uint8Array(deflateSync(noise(20_000), { level: 0 }));
    const { refs, file } = await pdf([{ dict: gray, data: mask }, { dict: { ...gray, Matte: [0] }, data: mask }, { dict: rgb, data: jpeg(100, 100, 3) }, { dict: rgb, data: jpeg(100, 100, 3) }], (doc) => {
      const images = doc.context.enumerateIndirectObjects().filter(([, item]) => item instanceof PDFRawStream && item.dict.get(n('Subtype')) === n('Image'));
      (images[2][1] as PDFRawStream).dict.set(n('SMask'), images[0][0]);
      (images[3][1] as PDFRawStream).dict.set(n('SMask'), images[1][0]);
    });
    const { buffer } = await compressPdf(file, 'small', () => undefined, small);
    const doc = await PDFDocument.load(buffer);
    const lengths = refs.map((ref) => imageAt(doc, ref).contents.length);
    expect(lengths).toEqual([mask.length, mask.length, 3, 20_000]);
    expect(imageAt(doc, refs[2]).dict.get(n('SMask'))).toBeInstanceOf(PDFRef);
  });

  it('keeps the original picture when the new one is hardly smaller or cannot be made', async () => {
    const data = jpeg(100, 100, 3);
    expect((await run([{ dict: rgb, data }], async () => new Uint8Array(19_000))).streams[0].contents).toEqual(data);
    expect((await run([{ dict: rgb, data }], async () => { throw new Error('no'); })).streams[0].contents).toEqual(data);
  });

  it('keeps links, bookmarks and forms, and says when a signature will break', async () => {
    const { file } = await pdf([], (doc) => {
      doc.getPage(0).node.set(n('Annots'), doc.context.obj([{ Subtype: 'Link' }]));
      doc.catalog.set(n('Outlines'), doc.context.obj({ Title: PDFHexString.fromText('章節') }));
      doc.catalog.set(n('AcroForm'), doc.context.obj({ SigFlags: 3, Fields: [] }));
    });
    const { buffer, signed, pageCount } = await compressPdf(file, 'balanced', () => undefined, small);
    const doc = await PDFDocument.load(buffer);
    expect([signed, pageCount]).toEqual([true, 1]);
    expect(doc.getPage(0).node.lookup(n('Annots'), PDFArray).size()).toBe(1);
    expect(doc.catalog.has(n('Outlines'))).toBe(true);
    expect(doc.catalog.lookup(n('AcroForm'), PDFDict).get(n('SigFlags'))).toEqual(PDFNumber.of(3));
  });

  it('reports progress and names the file it cannot read', async () => {
    const steps: string[] = [];
    const { file } = await pdf([{ dict: rgb, data: jpeg(9, 9, 3) }, { dict: rgb, data: jpeg(9, 9, 3) }]);
    await compressPdf(file, 'clear', (done, total) => steps.push(`${done}/${total}`), small);
    expect(steps).toEqual(['0/2', '1/2', '2/2']);
    await expect(compressPdf(new File(['nope'], 'bad.pdf'), 'clear', () => undefined, small)).rejects.toThrow('bad.pdf：無法讀取 PDF');
  });
});

describe('compressPdf to a size', () => {
  /** 檔案大小跟著像素與品質變，`busy` 是這張圖片的複雜程度。 */
  const model = (busy: (width: number) => number): JpegEncoder => async (source, width, height, quality) =>
    new Uint8Array(Math.round(width * height * quality * busy(source.width)));
  const pages = (count: number, size = 900_000) => Array.from({ length: count }, (_, index) =>
    ({ dict: { ...rgb, Width: 2480 + index }, data: jpeg(2480 + index, 3508, 3, size) }));
  const fit = async (entries: Entry[], targetBytes: number, encode: JpegEncoder) => {
    const { file } = await pdf(entries);
    const spy = vi.fn(encode);
    const progress: number[] = [];
    const result = await compressPdf(file, { targetBytes }, (done, total) => progress.push(done / total), spy);
    return { ...result, size: result.buffer.byteLength, calls: spy.mock.calls.length, progress, original: file.size };
  };

  it('uses most of the space without going over, in few rounds', async () => {
    // 有的頁面很單純，有的很複雜，而且不照順序。
    const encode = model((width) => 0.05 + ((width * 7) % 10) * 0.03);
    for (const target of [2_000_000, 5_000_000, 9_000_000]) {
      const { size, fit: outcome, calls, progress } = await fit(pages(20), target, encode);
      expect(size).toBeLessThanOrEqual(target);
      expect(size).toBeGreaterThan(target * 0.75);
      expect(outcome!.reached).toBe(true);
      expect(calls).toBeLessThan(110);
      expect(progress.every((value, index) => index === 0 || value >= progress[index - 1])).toBe(true);
      expect(progress.at(-1)).toBe(1);
    }
  });

  it('leaves the pictures alone when tidying up is enough', async () => {
    const encode = vi.fn(small);
    const { fit: outcome, size, original } = await fit(pages(2), 1_900_000, encode);
    expect(encode).not.toHaveBeenCalled();
    expect(outcome).toEqual({ reached: true, dpi: null });
    expect(size).toBeLessThanOrEqual(original);
  });

  it('gives the smallest version when nothing fits', async () => {
    const cmyk = { dict: { ...rgb, ColorSpace: 'DeviceCMYK' }, data: jpeg(100, 100, 4, 500_000) };
    const { fit: outcome, size } = await fit([cmyk, ...pages(2)], 400_000, model(() => 0.1));
    expect(outcome).toEqual({ reached: false, dpi: 60 });
    expect(size).toBeGreaterThan(500_000);
    expect(size).toBeLessThan(560_000);
    expect((await fit([cmyk], 400_000, small)).fit!.reached).toBe(false);
    expect((await fit([], 100, small)).fit).toEqual({ reached: false, dpi: null });
  });
});

describe('picture helpers', () => {
  it('drops the orientation and colour profile a PDF ignores, and keeps the rest', () => {
    const { bytes, ...size } = bareJpeg(jpeg(300, 200, 3, 100))!;
    expect(size).toEqual({ width: 300, height: 200, components: 3 });
    const markers = [...bytes].flatMap((byte, index) => (byte === 0xff ? [bytes[index + 1]] : []));
    expect(markers).toEqual([0xd8, 0xe0, 0xee, 0xc0, 0xda]);
    expect(bareJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]))).toBeNull();
  });

  it('undoes every row filter', () => {
    // 每列依序使用不處理、左、上、平均、Paeth。
    const data = new Uint8Array([0, 10, 20, 1, 10, 10, 2, 5, 5, 3, 5, 5, 4, 1, 1]);
    expect([...undoPredictor(data, 15, 2, 5, 1)!]).toEqual([10, 20, 10, 20, 15, 25, 12, 23, 13, 24]);
    expect([...undoPredictor(new Uint8Array([1, 2, 3, 1, 1, 1]), 2, 3, 2, 1)!]).toEqual([1, 3, 6, 1, 2, 3]);
    expect(undoPredictor(new Uint8Array(3), 15, 2, 5, 1)).toBeNull();
    expect(undoPredictor(new Uint8Array(3), 1, 2, 5, 1)).toBeNull();
  });

  it('never enlarges, and lines the long side up with the long side of the page', () => {
    const page = { long: 842, short: 595 };
    expect(fitImage(800, 600, page, 150)).toEqual({ width: 800, height: 600 });
    expect(fitImage(3508, 2480, page, 150)).toEqual({ width: 1753, height: 1240 });
    // 切成長條的掃描檔照頁寬縮小，不會被壓扁。
    expect(fitImage(3508, 100, page, 150)).toEqual({ width: 1754, height: 50 });
  });
});
