import { crc32, deflateSync } from 'node:zlib';
import { decodePDFRawStream, degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, type PDFPage } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { seamGroups, seamPdf, seamStrip, type SeamOptions } from './pdf-seam';

const options: SeamOptions = { height: 4, level: 50, side: 'right', most: 10, fronts: false, inset: false };
const A4 = { width: 595, height: 842 };
const CM = 72 / 2.54;

/** 寬 `width`、高 1 的 PNG。 */
function png(width: number): ArrayBuffer {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, check] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    check.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, check]);
  };
  const header = Buffer.from([0, 0, 0, width, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  return new Uint8Array(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc(1 + width * 4, 200))), chunk('IEND', Buffer.alloc(0)),
  ])).buffer;
}

function content(page: PDFPage) {
  const { Contents } = page.node.normalizedEntries();
  return (Contents as PDFArray).asArray().map((part) => {
    const stream = page.doc.context.lookup(part);
    return stream instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1') : `${stream}`;
  }).join('\n');
}

describe('seamGroups', () => {
  it('shares the pages out evenly, so that the last seal is not left with one page', () => {
    expect(seamGroups(4, options)).toEqual([[0, 1, 2, 3]]);
    expect(seamGroups(21, options).map(({ length }) => length)).toEqual([7, 7, 7]);
    expect(seamGroups(11, options).map(({ length }) => length).sort()).toEqual([5, 6]);
    expect(seamGroups(21, options).flat()).toEqual(Array.from({ length: 21 }, (_, index) => index));
    expect(seamGroups(3, { most: 2, fronts: false })).toEqual([[0, 1, 2]]);
  });

  it('uses only the front of each sheet when printing on both sides', () => {
    expect(seamGroups(7, { most: 10, fronts: true })).toEqual([[0, 2, 4, 6]]);
  });

  it('needs at least two sheets', () => {
    expect(seamGroups(1, options)).toEqual([]);
    expect(seamGroups(2, { most: 10, fronts: true })).toEqual([]);
  });
});

describe('seamStrip', () => {
  it('puts the left end of the seal on the first page, against the right edge', () => {
    const strips = [0, 1, 2, 3].map((index) => seamStrip(A4, 1, options, index, 4));
    for (const [index, { strip, whole }] of strips.entries()) {
      expect(strip.width).toBeCloseTo(CM);
      expect(strip.height).toBeCloseTo(4 * CM);
      expect(strip.x + strip.width).toBeCloseTo(A4.width);
      expect(strip.y + strip.height / 2).toBeCloseTo(A4.height / 2);
      // 露出來的是整個章的第幾份。
      expect((strip.x - whole.x) / strip.width).toBeCloseTo(index);
      expect(whole.width).toBeCloseTo(4 * CM);
    }
  });

  it('puts the right end of the seal on the first page when fanned out to the left', () => {
    const { strip, whole } = seamStrip(A4, 1, { ...options, side: 'left', inset: true }, 0, 4);
    expect(strip.x).toBeCloseTo(0.5 * CM);
    expect(strip.x + strip.width).toBeCloseTo(whole.x + whole.width);
  });

  it('stays on the page at either end', () => {
    expect(seamStrip(A4, 1, { ...options, level: 0 }, 0, 4).strip.y).toBe(0);
    const { strip } = seamStrip(A4, 1, { ...options, level: 100 }, 0, 4);
    expect(strip.y + strip.height).toBeCloseTo(A4.height);
  });

  it('is larger on pages made from photos, and never wider than half the page', () => {
    expect(seamStrip({ width: 1684, height: 2400 }, 1, options, 0, 4).strip.height).toBeCloseTo(8 * CM);
    const { strip, whole } = seamStrip({ width: 200, height: 842 }, 3, options, 0, 2);
    expect(strip.width).toBeCloseTo(100);
    expect(whole.width / whole.height).toBeCloseTo(3);
  });
});

it('clips one shared picture on every page', async () => {
  const document = await PDFDocument.create();
  for (const turn of [0, 90, 0]) document.addPage([600, 800]).setRotation(degrees(turn));
  const file = new File([new Uint8Array(await document.save())], 'contract.pdf');
  const { buffer, pageCount } = await seamPdf(file, png(3), { ...options, most: 5 });
  expect(pageCount).toBe(3);
  const saved = await PDFDocument.load(buffer);
  const names = saved.getPages().map((page) => {
    const drawn = content(page);
    expect(drawn).toMatch(/ re\nW\nn\n[^\n]+ cm\n\/Seam\S* Do/);
    const { XObject } = page.node.normalizedEntries();
    return `${(XObject as PDFDict).get(PDFName.of(/\/(Seam\S*) Do/.exec(drawn)![1]))}`;
  });
  expect(new Set(names).size).toBe(1);
  // 章寬 12 公分、三頁各 4 公分；第一頁的範圍貼著右邊。
  const [x, y, width, height] = /([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re/.exec(content(saved.getPage(0)))!.slice(1).map(Number);
  expect([x + width, width, height, y + height / 2].map((value) => Math.round(value * 10) / 10)).toEqual([600, 113.4, 113.4, 400]);
  // 轉了 90 度的頁面：畫面的右邊是紙的上緣。
  const turned = /([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) re/.exec(content(saved.getPage(1)))!.slice(1).map(Number);
  expect(Math.round(turned[1] + turned[3])).toBe(800);
});
