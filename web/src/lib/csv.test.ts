import { expect, it } from 'vitest';
import { csvFile, toCsv } from './csv';

it('quotes commas, quotes and line breaks', () => {
  expect(toCsv([['日期', '金額'], ['a "b"', '1,200'], ['上\n下', '']])).toBe('日期,金額\r\n"a ""b""","1,200"\r\n"上\n下",\r\n');
});

it('stops a cell from running as a formula but leaves numbers and dashes alone', () => {
  expect(toCsv([['=HYPERLINK("x")', '@SUM(A1)', '+cmd|x', '-A1(1)', '-1,200', '-', '+5', '- 備註']])).toBe('"\'=HYPERLINK(""x"")",\'@SUM(A1),\'+cmd|x,\'-A1(1),"-1,200",-,+5,- 備註\r\n');
});

it('marks the file as UTF-8 for Excel', async () => {
  const file = csvFile('a.csv', [['中']]);
  expect([file.name, file.type]).toEqual(['a.csv', 'text/csv']);
  expect([...new Uint8Array(await file.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
});
