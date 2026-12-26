import { describe, expect, it } from 'vitest';
import { readLabels, type LabelKind } from './label-content';
import { designLabel, LEAST_CELL, sizeProblem, wrap, type LabelLook, type Measure } from './label-design';
import { A4_SHEETS, edgesOf, ROLL_SHEETS, type Sheet } from './label-sheet';

/** 中文字一個字寬，英文半個字寬。 */
const measure: Measure = (text) => [...text].reduce((sum, letter) => sum + (letter < '\u0250' ? 0.5 : 1), 0);
const DOT = 25.4 / 600;
const lookFor = (sheet: Sheet, dot = DOT): LabelLook => ({ width: sheet.width, height: sheet.height, edge: edgesOf(sheet), dot, showCode: true });
const design = (text: string, kind: LabelKind, look: LabelLook) => designLabel(readLabels(text, kind, 'code128').labels[0]!, look, measure);

describe('wrap', () => {
  it('breaks between Chinese letters but keeps words together', () => {
    expect(wrap('有機燕麥片大包裝', 4, false, measure)).toEqual(['有機燕麥', '片大包裝']);
    expect(wrap('Elizabeth Montgomery', 5.5, false, measure)).toEqual(['Elizabeth', 'Montgomery']);
    expect(wrap('ABCDEFGHIJ', 2, false, measure)).toEqual(['ABCD', 'EFGH', 'IJ']);
  });
});

describe('label design', () => {
  const samples: ReadonlyArray<[LabelKind, string]> = [
    ['qr', 'https://example.com/menu'], ['qr', 'https://example.com/asset/0001 | A-0001 | 三樓會議室'], ['barcode', 'SKU-0001'],
    ['barcode', 'SKU-0001 | 有機燕麥片（大包裝 1.5 公斤） | NT$ 299'], ['text', '王小明 | 三年二班'], ['text', '100 台北市中正區重慶南路一段 122 號四樓之三 | 王小明 先生 收'],
  ];

  it('stays inside the label and never overlaps the code with words', () => {
    for (const sheet of [...A4_SHEETS, ...ROLL_SHEETS]) {
      const look = lookFor(sheet);
      for (const [kind, text] of samples) {
        const { rects, words } = design(text, kind, look);
        const about = `${sheet.width}×${sheet.height} ${text}`;
        for (const { x, y, width, height } of rects) {
          expect(Math.min(x - look.edge.x, sheet.width - look.edge.x - x - width), about).toBeGreaterThan(-0.05);
          expect(Math.min(y - look.edge.y, sheet.height - look.edge.y - y - height), about).toBeGreaterThan(-0.05);
        }
        const spans = words.map(({ text: written, x, y, size, align }) => {
          const wide = measure(written, false) * size;
          const left = align === 'center' ? x - wide / 2 : x;
          return { left, right: left + wide, top: y - size * 0.8, bottom: y + size * 0.15 };
        });
        for (const { left, right, top, bottom } of spans) {
          expect(Math.min(left, sheet.width - right, top, sheet.height - bottom), about).toBeGreaterThan(-0.05);
          // 夾在護線中間的號碼除外，這裡用的 Code 128 沒有護線。
          expect(rects.some((one) => one.x < right && one.x + one.width > left && one.y < bottom && one.y + one.height > top), about).toBe(false);
        }
      }
    }
  });

  it('leaves the white that scanners need and uses whole printer dots', () => {
    for (const sheet of [...A4_SHEETS, ...ROLL_SHEETS]) {
      for (const dot of [DOT, 25.4 / 203]) {
        const code = readLabels('https://example.com', 'qr', 'code128').labels[0]!;
        const { rects, finest } = designLabel(code, lookFor(sheet, dot), measure);
        expect(finest / dot).toBeCloseTo(Math.round(finest / dot));
        const [left, top] = [Math.min(...rects.map(({ x }) => x)), Math.min(...rects.map(({ y }) => y))];
        expect(Math.min(left, top)).toBeGreaterThanOrEqual(finest * 3.7);
        expect(rects.every(({ x, y }) => Math.abs(x / dot - Math.round(x / dot)) < 1e-6 && Math.abs(y / dot - Math.round(y / dot)) < 1e-6)).toBe(true);
      }
    }
  });

  it('warns when the code would be too small to scan', () => {
    const tiny = { width: 12, height: 10, edge: { x: 1, y: 1 }, dot: DOT, showCode: true };
    const art = design('https://example.com/a/very/long/address/that/needs/many/cells?id=1234567890', 'qr', tiny);
    expect(art.finest).toBeLessThan(LEAST_CELL);
    expect(sizeProblem([art], 'qr')).toMatch(/^條碼印出來太小/);
    expect(sizeProblem([art, design('1', 'qr', lookFor(A4_SHEETS[0]!))], 'qr')).toMatch(/^有 1 種條碼印出來太小/);
    expect(sizeProblem([design('SKU-0001', 'barcode', tiny)], 'barcode')).not.toBe('');
    expect(sizeProblem([design('字', 'text', tiny)], 'text')).toBe('');
  });

  it('prints the first line in bold and keeps short lines whole', () => {
    const { words } = design('Elizabeth Montgomery | Grade 3', 'text', lookFor(A4_SHEETS[8]!));
    expect(words.map(({ text, bold }) => [text, bold])).toEqual([['Elizabeth Montgomery', true], ['Grade 3', false]]);
  });

  it('leaves out the number under the bars when asked', () => {
    const look = { ...lookFor(A4_SHEETS[8]!), showCode: false };
    expect(design('SKU-0001', 'barcode', look).words).toEqual([]);
  });
});
