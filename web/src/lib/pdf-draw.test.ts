import { decodePDFRawStream, degrees, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { drawPdf, sheetMatrix } from './pdf-draw';
import { straighten, type PdfDrawing } from './pdf-drawing';

const base = { id: 1, page: 0, color: '#ff0000', size: 4 };
const highlight: PdfDrawing = { ...base, kind: 'lines', style: 'highlight', boxes: [{ x: 50, y: 100, width: 200, height: 20 }, { x: 50, y: 130, width: 80, height: 20 }] };
const arrow: PdfDrawing = { ...base, id: 2, kind: 'arrow', from: { x: 100, y: 300 }, to: { x: 200, y: 200 } };

async function paper(turn = 0) {
  const document = await PDFDocument.create();
  document.addPage([600, 800]).setRotation(degrees(turn));
  document.addPage([600, 800]);
  return new File([new Uint8Array(await document.save())], 'notes.pdf');
}
async function draw(items: PdfDrawing[], fixed: boolean, turn = 0) {
  const { buffer, pageCount } = await drawPdf(await paper(turn), items, fixed);
  expect(pageCount).toBe(2);
  return PDFDocument.load(buffer);
}
const numbers = (list: PDFArray) => list.asArray().map((item) => Math.round((item as PDFNumber).asNumber() * 10) / 10);
function annotations(document: PDFDocument, page = 0) {
  const list = document.getPage(page).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  return (list?.asArray() ?? []).map((_, index) => {
    const dict = list!.lookup(index, PDFDict);
    const look = dict.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N')) as PDFRawStream;
    return {
      type: String(dict.get(PDFName.of('Subtype'))), dict, look: look.dict,
      rect: numbers(dict.lookup(PDFName.of('Rect'), PDFArray)), content: new TextDecoder().decode(decodePDFRawStream(look).decode()),
    };
  });
}

describe('drawPdf', () => {
  it('saves notes that other software knows, with the highlighter underneath', async () => {
    const [first, second] = annotations(await draw([arrow, highlight], false));
    expect(first.type).toBe('/Highlight');
    // 左上、右上、左下、右下，由下往上量。
    expect(numbers(first.dict.lookup(PDFName.of('QuadPoints'), PDFArray))).toEqual([50, 700, 250, 700, 50, 680, 250, 680, 50, 670, 130, 670, 50, 650, 130, 650]);
    expect(first.rect).toEqual([49.5, 649.5, 250.5, 700.5]);
    expect(first.content).toContain('/Sheer gs');
    expect(first.content).toContain('50 100 200 20 re');
    expect(second.type).toBe('/Line');
    expect(numbers(second.dict.lookup(PDFName.of('L'), PDFArray))).toEqual([100, 500, 200, 600]);
    expect(second.content).not.toContain('gs');
  });

  it('names every shape', async () => {
    const box = { x: 10, y: 10, width: 50, height: 30 };
    const points = [{ x: 10, y: 10 }, { x: 20, y: 30 }, { x: 40, y: 20 }];
    const lines = [{ x: 10, y: 10, width: 50, height: 10 }];
    const items: PdfDrawing[] = [
      { ...base, kind: 'box', box }, { ...base, kind: 'ring', box }, { ...base, kind: 'pen', points }, { ...base, kind: 'marker', points },
      { ...base, kind: 'lines', style: 'underline', boxes: lines }, { ...base, kind: 'lines', style: 'strike', boxes: lines },
    ];
    expect(annotations(await draw(items, false)).map(({ type }) => type)).toEqual(['/Ink', '/Square', '/Circle', '/Ink', '/Underline', '/StrikeOut']);
  });

  it('puts the marks on the right page only', async () => {
    const document = await draw([{ ...arrow, page: 1 }], false);
    expect(annotations(document, 0)).toHaveLength(0);
    expect(annotations(document, 1)).toHaveLength(1);
  });

  it('draws into the page when nobody should be able to remove the marks', async () => {
    const document = await draw([highlight, arrow], true);
    expect(annotations(document)).toHaveLength(0);
    const contents = document.getPage(0).node.Contents() as PDFArray;
    const text = contents.asArray().map((_, index) => new TextDecoder().decode(decodePDFRawStream(contents.lookup(index) as PDFRawStream).decode())).join('\n');
    expect(text.match(/\/Drawn\S* Do/g)).toHaveLength(2);
  });

  it('keeps the frame of the note around the drawing on a page that is turned', async () => {
    const [{ rect }] = annotations(await draw([highlight], false, 90));
    // 畫面上往右是紙張的上方，往下是紙張的右邊。
    expect(rect).toEqual([99.5, 49.5, 150.5, 250.5]);
  });
});

it.each([[0, 40, 750], [90, 50, 40], [180, 560, 50], [270, 550, 760]])('finds a spot on a page turned %d degrees', (turn, x, y) => {
  const [a, b, c, d, e, f] = sheetMatrix({ x: 0, y: 0, width: 600, height: 800 }, turn);
  expect([a * 40 + c * 50 + e, b * 40 + d * 50 + f]).toEqual([x, y]);
});

it('straightens strokes that are nearly level or upright', () => {
  const wobble = [{ x: 0, y: 10 }, { x: 50, y: 13 }, { x: 100, y: 10 }];
  expect(straighten(wobble, 14)).toEqual([{ x: 0, y: 11 }, { x: 100, y: 11 }]);
  expect(straighten(wobble.map(({ x, y }) => ({ x: y, y: x })), 14)).toEqual([{ x: 11, y: 0 }, { x: 11, y: 100 }]);
  const slope = [{ x: 0, y: 0 }, { x: 60, y: 50 }];
  expect(straighten(slope, 14)).toEqual(slope);
});
