import { expect, it } from 'vitest';
import { isNumericCell, toCellValue } from './cell-value';

it('turns numbers into values that still look the same', () => {
  expect(['1,234', '12.50', '-3', '1,234,567.89', '0', '0.5'].map(toCellValue)).toEqual([
    { value: 1234, format: '#,##0' }, { value: 12.5, format: '0.00' }, { value: -3, format: '0' }, { value: 1234567.89, format: '#,##0.00' }, { value: 0, format: '0' }, { value: 0.5, format: '0.0' },
  ]);
  expect(['NT$1,200', '-$5.00', '$ -5', '(1,234)', '（$20）', '18.5%', '+2%', '300 元', '−7'].map(toCellValue)).toEqual([
    { value: 1200, format: '"NT$"#,##0' }, { value: -5, format: '"$"0.00' }, { value: -5, format: '"$"0' }, { value: -1234, format: '#,##0;(#,##0)' }, { value: -20, format: '"$"0;("$"0)' },
    { value: 0.185, format: '0.0%' }, { value: 0.02, format: '+0%;-0%;0%' }, { value: 300, format: '0"元"' }, { value: -7, format: '0' },
  ]);
});

it('turns dates into Excel days', () => {
  expect(toCellValue('2026/01/05')).toEqual({ value: 46027, format: 'yyyy/mm/dd' });
  expect(toCellValue('2026-1-5')).toEqual({ value: 46027, format: 'yyyy\\-m\\-d' });
  expect(toCellValue('2026/01/05 18:00')).toEqual({ value: 46027.75, format: 'yyyy/mm/dd hh:mm' });
  expect(['2026/02/30', '2026/13/01', '1900/01/01', '2026/01/05 25:00', '2026/01-05'].map(toCellValue)).toEqual(['2026/02/30', '2026/13/01', '1900/01/01', '2026/01/05 25:00', '2026/01-05']);
});

it('keeps account numbers, phone numbers and other codes as text', () => {
  const codes = ['000826', '0912345678', '1234567890123456', '123456789012', '02-1234-5678', '115/01/05', '01/02/2026', '1,23', '12,34,567', '3-5', '(12', '-(5)-', '1.2.3', 'A12', '=1+1', '', '-', '12 34'];
  expect(codes.map(toCellValue)).toEqual(codes);
});

it('knows which cells go to the right', () => {
  expect(['1,234', '2026/01/05', '000826', '餘額'].map(isNumericCell)).toEqual([true, false, false, false]);
});
