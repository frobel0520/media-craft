import { degrees, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { deflateSync, crc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { markPdf, pageMark, pageNumberText, type PageNumberOptions, type PdfMark } from './pdf-marks';

/** 每個字都當成半個字級寬。 */
function measurer() {
  let size = 0;
  return {
    save() {}, restore() {},
    set font(value: string) { size = Number(/([\d.]+)px/.exec(value)![1]); },
    measureText: (text: string) => ({ width: text.length * size * 0.5 }),
  } as unknown as CanvasRenderingContext2D;
}
const NUMBERS: PageNumberOptions = { format: 'plain', position: 'bottom', size: 10, from: 1, first: 1 };
const number = (options: Partial<PageNumberOptions> = {}): PdfMark => ({ kind: 'number', options: { ...NUMBERS, ...options } });
const watermark = (position: 'tile' | 'center' | 'bottom-right', range = ''): PdfMark => ({
  kind: 'watermark', range, options: { mark: { kind: 'text', text: 'draft', color: '#5f6368', scale: 5, shadow: false }, opacity: 25, position },
});
const A4 = { width: 600, height: 800 };

describe('pageNumberText', () => {
  it.each([
    ['plain', '3'], ['dashes', '- 3 -'], ['total', '3 / 10'], ['page', '第 3 頁'], ['page-total', '第 3 頁，共 10 頁'],
  ] as const)('writes %s as %j', (format, expected) => expect(pageNumberText({ ...NUMBERS, format }, 2, 10)).toBe(expected));

  it('skips the cover, and counts the total from the first numbered page', () => {
    const options = { ...NUMBERS, format: 'total', from: 3, first: 1 } as const;
    expect([0, 1, 2, 9].map((page) => pageNumberText(options, page, 10))).toEqual([null, null, '1 / 8', '8 / 8']);
    expect(pageNumberText({ ...options, first: 5 }, 9, 10)).toBe('12 / 12');
  });
});

describe('pageMark', () => {
  it('sets the letters side by side, at the chosen edge', () => {
    const edges = (['bottom-left', 'bottom', 'bottom-right'] as const).map((position) => {
      const { pieces } = pageMark(measurer(), number({ position, format: 'total' }), A4, 0, 10)!;
      // 空白不必畫。
      expect(pieces.map(({ key }) => key)).toEqual(['1', '/', '1', '0']);
      expect(pieces[1].x - pieces[0].x).toBe(10);
      return [pieces[0].x - 2.5, pieces[3].x + 2.5];
    });
    expect(edges).toEqual([[28, 58], [285, 315], [542, 572]]);
    expect(pageMark(measurer(), number(), A4, 0, 1)!.pieces[0].y).toBe(772);
    expect(pageMark(measurer(), number({ position: 'top' }), A4, 0, 1)!.pieces[0].y).toBe(28);
    expect(pageMark(measurer(), number({ from: 2 }), A4, 0, 3)).toBeNull();
  });

  it('grows with pages larger than A3, so the number can still be read', () => {
    const [a3] = pageMark(measurer(), number(), { width: 842, height: 1191 }, 0, 1)!.pieces;
    const [photo] = pageMark(measurer(), number(), { width: 4210, height: 2526 }, 0, 1)!.pieces;
    expect(a3.height).toBe(15);
    expect(photo).toMatchObject({ height: 45, y: 2526 - 84 });
  });

  it('tiles the page without copies that would be out of sight', () => {
    const { pieces, angle } = pageMark(measurer(), watermark('tile'), A4, 0, 1)!;
    expect(angle).toBeLessThan(0);
    expect(pieces.length).toBeGreaterThan(8);
    for (const { x, y, width } of pieces) {
      expect(x > -width && x < A4.width + width && y > -width && y < A4.height + width).toBe(true);
    }
    expect(pageMark(measurer(), watermark('center'), A4, 0, 1)).toMatchObject({ angle: 0, pieces: [{ x: 300, y: 400 }] });
  });
});

describe('markPdf', () => {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    const check = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, check]);
  };
  const png = new Uint8Array(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
    chunk('IDAT', deflateSync(Buffer.from([0, 1, 2, 3, 128]))), chunk('IEND', Buffer.alloc(0)),
  ])).buffer;

  async function mark(options: PdfMark, sizes: Array<[number, number]>) {
    const document = await PDFDocument.create();
    for (const size of sizes) document.addPage(size);
    if (sizes.length > 1) document.getPage(1).setRotation(degrees(90));
    const file = new File([new Uint8Array(await document.save())], 'report.pdf');
    const drawn: Array<{ key: string; height: number }> = [];
    const progress: string[] = [];
    const { buffer } = await markPdf(file, options, (done, total) => progress.push(`${done}/${total}`), measurer(), async (_, { key, height }) => {
      drawn.push({ key, height });
      return png;
    });
    const pages = (await PDFDocument.load(buffer)).getPages();
    const marks = pages.map(({ node }) => node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict)?.keys().length ?? 0);
    return { drawn, marks, progress, buffer };
  }

  it('stores each letter once, however many pages there are', async () => {
    const { drawn, marks, progress } = await mark(number({ from: 2 }), Array.from({ length: 13 }, () => [600, 800]));
    expect(drawn.map(({ key }) => key).sort()).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    // 封面沒有，「11」只用到一種字。
    expect(marks).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 1, 2]);
    expect(progress).toEqual(['0/12', '10/12', '12/12']);
  });

  it('draws the watermark once, for the largest page, and only on the chosen pages', async () => {
    const { drawn, marks } = await mark(watermark('tile', '1,3-4'), [[300, 400], [600, 800], [1200, 1600], [600, 800]]);
    expect(marks).toEqual([1, 0, 1, 1]);
    expect(drawn).toEqual([{ key: '', height: 60 * 1.6 }]);
  });

  it('explains a page range that does not exist', async () => {
    await expect(mark(watermark('center', '5'), [[600, 800]])).rejects.toThrow('report.pdf：頁碼必須在 1–1 之間');
  });
});
