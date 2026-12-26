import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { covered, fontsIn, isDrawn, mergeLines, readMarks, turnLines, type PageContent, type PageMarks, type PdfFont } from './page-marks';

/** 用指定的內容做一頁 200 × 100 點的 PDF，再讀出字與線的位置。 */
async function marksOf(content: string, edit?: (document: PDFDocument) => void): Promise<PageContent> {
  const document = await PDFDocument.create();
  const page = document.addPage([200, 100]);
  page.node.setFontDictionary(PDFName.of('F1'), (await document.embedFont(StandardFonts.Courier)).ref);
  page.node.set(PDFName.of('Contents'), document.context.register(document.context.stream(content)));
  edit?.(document);
  const task = getDocument({ data: await document.save(), verbosity: 0 });
  const read = await (await task.promise).getPage(1);
  const list = await read.getOperatorList();
  const fonts = new Map<string, PdfFont>();
  await Promise.all(fontsIn(list).map((name) => new Promise<void>((resolve) => {
    read.commonObjs.get(name, (font: PdfFont) => {
      fonts.set(name, font);
      resolve();
    });
  })));
  const marks = readMarks(list, read.getViewport({ scale: 1 }).transform, (name) => fonts.get(name));
  await task.destroy();
  return marks;
}
const round = (value: number) => Math.round(value * 100) / 100 + 0;
const placed = ({ letters }: PageMarks) => letters.map(({ text, x, y, width }) => [text, round(x), round(y), round(width)]);

describe('letters', () => {
  it('knows where every letter is, even when two columns share one text command', async () => {
    // Courier 每個字寬 0.6 個字級；-1000 是往右移一個字級。
    expect(placed(await marksOf('BT /F1 10 Tf 20 70 Td [(AB) -1000 (C)] TJ ET'))).toEqual([['A', 20, 30, 6], ['B', 26, 30, 6], ['C', 42, 30, 6]]);
  });

  it('follows spacing, stretching, rise and line moves', async () => {
    const marks = await marksOf('BT /F1 10 Tf 2 Tc 3 Tw 200 Tz 14 TL 10 80 Td (A B) Tj T* 5 Ts (C) Tj 0 -20 TD 0 Ts 0 Tc 0 Tw 100 Tz (D) Tj T* (E) Tj ET');
    expect(placed(marks).filter(([text]) => text !== ' ')).toEqual([['A', 10, 20, 12], ['B', 48, 20, 12], ['C', 10, 29, 12], ['D', 10, 54, 6], ['E', 10, 74, 6]]);
    expect(marks.letters.filter(({ starts }) => starts).map(({ text }) => text)).toEqual(['A', 'C', 'D', 'E']);
  });

  it('gives the size and direction of turned text and goes back after Q', async () => {
    const { letters } = await marksOf('q 0 2 -2 0 100 10 cm BT /F1 5 Tf (A) Tj ET Q BT /F1 8 Tf 1 0 0 1 30 40 Tm (B) Tj ET');
    expect(letters.map(({ text, x, y, size, angle }) => [text, round(x), round(y), round(size), round(angle)])).toEqual([['A', 100, 90, 10, -90], ['B', 30, 60, 8, 0]]);
  });

  it('reads text inside form objects', async () => {
    const marks = await marksOf('q 1 0 0 1 50 10 cm /X1 Do Q', (document) => {
      const page = document.getPage(0);
      const form = document.context.stream('BT /F1 10 Tf 5 5 Td (Z) Tj ET', {
        Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 50], Matrix: [1, 0, 0, 1, 10, 0], Resources: page.node.Resources()!,
      });
      page.node.setXObject(PDFName.of('X1'), document.context.register(form));
    });
    expect(placed(marks)).toEqual([['Z', 65, 85, 6]]);
  });
});

describe('lines', () => {
  it('finds strokes, thin boxes and the edges of filled boxes', async () => {
    const { across, down } = await marksOf('0 0 m 0 0 l S 10 90 m 110 90 l S 10 50 100 1 re f 10 20 m 10 90 l S 150 10 30 20 re f');
    expect(across.map(({ at, from, to }) => [round(at), from, to])).toEqual([[10, 10, 110], [49.5, 10, 110], [70, 150, 180], [90, 150, 180]]);
    expect(down.map(({ at, from, to }) => [round(at), from, to])).toEqual([[10, 10, 80], [150, 70, 90], [180, 70, 90]]);
  });

  it('ignores curves, slanted lines and paths that are only used to clip', async () => {
    const { across, down } = await marksOf('10 10 m 40 40 80 40 110 10 c S 10 10 m 90 60 l S 20 20 60 40 re W n');
    expect([across, down]).toEqual([[], []]);
  });

  it('joins pieces of one line and keeps separate ones', () => {
    expect(mergeLines([{ at: 10, from: 50, to: 90 }, { at: 10.4, from: 0, to: 49 }, { at: 10, from: 120, to: 150 }, { at: 30, from: 0, to: 9 }]))
      .toEqual([{ at: 10.4, from: 0, to: 90 }, { at: 10, from: 120, to: 150 }, { at: 30, from: 0, to: 9 }]);
    expect(covered([{ at: 10, from: 0, to: 30 }], 11, 0, 60)).toBeCloseTo(0.5);
    expect(covered([{ at: 10, from: 0, to: 30 }], 15, 0, 60)).toBe(0);
  });

  it('turns lines the same way as text', () => {
    const lines = { across: [{ at: 5, from: 1, to: 4 }], down: [{ at: 7, from: 2, to: 3 }] };
    expect(turnLines(lines, 0)).toEqual(lines);
    expect(turnLines(lines, 90)).toEqual({ across: [{ at: -7, from: 2, to: 3 }], down: [{ at: 5, from: -4, to: -1 }] });
    expect(turnLines(turnLines(lines, 90), 270)).toEqual(lines);
    expect(turnLines(turnLines(lines, 180), 180)).toEqual(lines);
  });
});

describe('looks and shapes', () => {
  it('remembers the colour, the font and whether the text can be seen', async () => {
    const { letters } = await marksOf('BT /F1 10 Tf 10 80 Td (A) Tj 1 0 0 rg (B) Tj 2 Tr (C) Tj 3 Tr (D) Tj ET');
    expect(letters.map(({ text, look }) => [text, look!.color, look!.outlined, look!.hidden ?? false])).toEqual([['A', '#000000', false, false], ['B', '#ff0000', false, false], ['C', '#ff0000', true, false], ['D', '#ff0000', false, true]]);
    expect(letters[0]!.look!.font.fallbackName).toBe('monospace');
  });

  it('tells lines, boxes and other shapes apart, and cuts them to what can be seen', async () => {
    const { shapes } = await marksOf('0 0 1 RG 10 90 m 110 90 l S 1 0 0 rg 10 50 40 20 re f 10 20 m 40 40 l 70 20 l h f 0 1 0 rg q 100 0 50 50 re W n 80 20 60 60 re f Q 10 10 20 20 re S');
    expect(shapes.map(({ kind, color, left, top, right, bottom }) => [kind, color, ...[left, top, right, bottom].map(round)])).toEqual([
      ['line', '#0000ff', 10, 10, 110, 10], ['box', '#ff0000', 10, 30, 50, 50], ['path', '#ff0000', 10, 60, 70, 80], ['box', '#00ff00', 100, 50, 140, 80], ['box', null, 10, 70, 30, 90],
    ]);
  });

  it('can draw one shape alone, without the text and without losing the clipping', () => {
    const list = { fnArray: [OPS.save, OPS.constructPath, OPS.constructPath, OPS.showText, OPS.paintImageXObject, OPS.restore], argsArray: [null, [OPS.endPath], [OPS.fill], [[]], ['img'], null] };
    const drawn = (only?: number[]) => list.fnArray.map((_, index) => isDrawn(list, index, only));
    expect(drawn()).toEqual([true, true, true, false, true, true]);
    expect(drawn([4])).toEqual([true, true, false, false, true, true]);
  });
});
