import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { LabelArt } from './label-design';
import { makeLabelPdf, type LabelSheetOptions } from './label-pdf';
import { A4_SHEETS, orderLabels, ROLL_SHEETS } from './label-sheet';

const sheet = A4_SHEETS[8]!;
const art = (x: number): LabelArt => ({
  rects: [{ x, y: 2, width: 3, height: 4 }], finest: 1,
  words: [{ text: '甲', x: 1, y: 9, size: 3, bold: true, align: 'left' }, { text: '乙', x: 5, y: 9, size: 3, bold: false, align: 'left' }, { text: '丙', x: 1, y: 15, size: 3, bold: false, align: 'left' }],
});
const text = (stream: unknown) => new TextDecoder('latin1').decode(decodePDFRawStream(stream as PDFRawStream).decode());

async function make(options: Partial<LabelSheetOptions> = {}) {
  const painted: string[] = [];
  const file = await makeLabelPdf({
    sheet, arts: [art(1), art(2)], order: orderLabels(2, { copies: 13, fill: false, start: 0 }, 24), start: 0, frame: false, shift: { x: 0, y: 0 }, fileName: 'labels.pdf',
    paint: (words) => {
      painted.push(words.map((word) => word.text).join(''));
      return { bits: Uint8Array.of(0b01111111), columns: 1, rows: 1, x: words[0]!.x, y: words[0]!.y - 3, width: 2, height: 4 };
    },
    ...options,
  });
  const pdf = await PDFDocument.load(await file.arrayBuffer());
  const pages = pdf.getPages().map((page) => ({
    size: page.getSize(), content: text(pdf.context.lookup(page.node.get(PDFName.of('Contents')))),
    forms: page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict),
  }));
  return { file, pdf, pages, painted };
}

describe('label PDF', () => {
  it('stores each kind once and places it in order', async () => {
    const { file, pdf, pages, painted } = await make();
    expect(file.name).toBe('labels.pdf');
    expect(pages).toHaveLength(2);
    expect(pages[0]!.size.width).toBeCloseTo(595.28, 1);
    expect(pages[0]!.content.match(/\/L0 Do/g)).toHaveLength(13);
    expect(pages[0]!.content.match(/\/L1 Do/g)).toHaveLength(11);
    expect(pages[1]!.content.match(/\/L1 Do/g)).toHaveLength(2);
    expect(pages[0]!.content).toContain('q 1 0 0 1 70 0.5 cm /L0 Do Q');
    expect(pages[1]!.forms.keys().map(String)).toEqual(['/L1']);
    // 同一行的字畫在同一張圖，兩種貼紙各兩行。
    expect(painted).toEqual(['甲乙', '丙', '甲乙', '丙']);
    const form = pdf.context.lookup(pages[0]!.forms.get(PDFName.of('L0')));
    expect(text(form)).toContain('1 2 3 4 re\nf');
    expect(text(form)).toContain('q 2 0 0 -4 1 10 cm /W0 Do Q');
    expect(String(pdf.catalog.get(PDFName.of('ViewerPreferences')))).toContain('/PrintScaling /None');
  });

  it('draws the frames and moves everything by the correction', async () => {
    const { pages } = await make({ frame: true, order: [0], start: 1, shift: { x: 1, y: -2 } });
    expect(pages[0]!.content).toContain('70 0.5 70 37 re S');
    const [, right, up] = /q\n[\d.]+ 0 0 -[\d.]+ ([\d.]+) ([\d.]+) cm/.exec(pages[0]!.content)!;
    expect(Number(right)).toBeCloseTo(72 / 25.4, 2);
    expect(Number(up)).toBeCloseTo((299 * 72) / 25.4, 2);
  });

  it('makes one page per label for a label printer', async () => {
    const { pages } = await make({ sheet: ROLL_SHEETS[0]!, order: [0, 1, 1] });
    expect(pages).toHaveLength(3);
    expect(pages[0]!.size.width).toBeCloseTo((40 * 72) / 25.4);
  });

  it('stops when cancelled', async () => {
    const cancel = new AbortController();
    cancel.abort();
    const order = Array.from({ length: 2000 }, (_, index) => index);
    await expect(make({ arts: order.map(art), order, signal: cancel.signal, paint: () => { const until = performance.now() + 1; while (performance.now() < until); return null; } })).rejects.toThrow();
  });
});
