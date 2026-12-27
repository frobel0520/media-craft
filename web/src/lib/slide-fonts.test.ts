import { expect, it } from 'vitest';
import { PLAIN } from './pdf-looks';
import { slideFonts, slideWidth } from './slide-fonts';

it('keeps fonts that come with Office and replaces the others', () => {
  expect(slideFonts({ ...PLAIN, face: 'ABCDEF+Calibri-Bold' })).toEqual({ latin: 'Calibri', east: '微軟正黑體' });
  expect(slideFonts({ ...PLAIN, face: 'Carlito' }).latin).toBe('Calibri');
  expect(slideFonts({ ...PLAIN, face: 'ABCDEF+NimbusRomNo9L', font: 'serif' })).toEqual({ latin: 'Times New Roman', east: '新細明體' });
  expect(slideFonts({ ...PLAIN, font: 'kai' }).east).toBe('標楷體');
});

it('knows how wide text gets in the replacement font', () => {
  const look = { ...PLAIN, size: 10 };
  expect(slideWidth('中文', look)).toBe(20);
  expect(slideWidth('Wi', look)).toBeCloseTo(9.44 + 2.22);
  expect(slideWidth('é', look)).toBeCloseTo(slideWidth('e', look)!);
  expect(slideWidth('abc', { ...look, font: 'mono' })).toBeCloseTo(18);
  expect(slideWidth('W', { ...look, font: 'serif', bold: true })).toBeCloseTo(10);
  // 用原本的字型，不必算。
  expect(slideWidth('abc', { ...look, face: 'Calibri' })).toBeNull();
});
