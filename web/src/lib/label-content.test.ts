import { describe, expect, it } from 'vitest';
import { MAX_KINDS, readLabels, serialNumbers } from './label-content';

describe('label content', () => {
  it('takes the code from the first column and prints the rest', () => {
    const { labels, problems } = readLabels('SKU-1 | 毛巾 | NT$ 120\n\nSKU-2\t含 | 的品名\t\n', 'barcode', 'code128');
    expect(problems).toEqual([]);
    expect(labels.map(({ barcode, lines }) => [barcode?.value, lines])).toEqual([['SKU-1', ['毛巾', 'NT$ 120']], ['SKU-2', ['含 | 的品名']]]);
  });

  it('keeps every column as text when there is no code', () => {
    expect(readLabels('王小明｜三年二班', 'text', 'ean13').labels).toEqual([{ lines: ['王小明', '三年二班'] }]);
  });

  it('says which line is wrong and keeps the others', () => {
    const { labels, problems } = readLabels('471234567890\nabc\n | 沒有號碼', 'barcode', 'ean13');
    expect(labels.map(({ barcode }) => barcode?.value)).toEqual(['4712345678900']);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^第 2 行：/);
    expect(problems[1]).toBe('第 3 行：第一欄是空的');
    expect(readLabels('x'.repeat(3000), 'qr', 'ean13').problems).toHaveLength(1);
    expect(readLabels('x\n'.repeat(MAX_KINDS + 1), 'text', 'ean13')).toEqual({ labels: [], problems: [`一次最多 ${MAX_KINDS} 種，目前 ${MAX_KINDS + 1} 種`] });
  });

  it('writes serial numbers', () => {
    expect(serialNumbers('A-', 9, 3, 3)).toBe('A-009\nA-010\nA-011');
  });
});
