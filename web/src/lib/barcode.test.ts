import { describe, expect, it } from 'vitest';
import { checkDigit, code128Symbols, makeBarcode, type Barcode } from './barcode';

const drawn = ({ width, bars }: Barcode) => {
  const line = Array<string>(width).fill('0');
  for (const { x, width: wide } of bars) line.fill('1', x, x + wide);
  return line.join('');
};

describe('retail barcodes', () => {
  it('works out the last digit, or checks the one that was typed', () => {
    expect(checkDigit('400638133393')).toBe('1');
    expect(makeBarcode('471234567890', 'ean13').value).toBe('4712345678900');
    expect(makeBarcode(' 978-986-1-23456-X'.replace('X', checkDigit('978986123456')), 'ean13').value).toMatch(/^978986123456\d$/);
    expect(() => makeBarcode('4006381333932', 'ean13')).toThrow('最後一碼應該是 1');
    expect(() => makeBarcode('12345', 'ean13')).toThrow('EAN-13 是 13 碼（最後一碼可以不填），目前 5 碼');
    expect(() => makeBarcode('ABC', 'upca')).toThrow('UPC-A 只能是數字');
  });

  it('draws EAN-13 as in the standard', () => {
    const code = makeBarcode('4006381333931', 'ean13');
    // 第一碼 4 的左半是 L G L L G G。
    expect(drawn(code)).toBe([
      '101', '0001101', '0100111', '0101111', '0111101', '0001001', '0110011', '01010', '1000010', '1000010', '1000010', '1110100', '1000010', '1100110', '101',
    ].join(''));
    expect(code.bars.filter(({ tall }) => tall)).toHaveLength(6);
    expect(code.letters.map(({ letter }) => letter).join('')).toBe('4006381333931');
    expect(code.letters[0]!.x).toBeLessThan(0);
  });

  it('draws UPC-A as EAN-13 with a leading zero, and EAN-8 with four digits on each side', () => {
    expect(drawn(makeBarcode('036000291452', 'upca'))).toBe(drawn(makeBarcode('0036000291452', 'ean13')));
    const short = makeBarcode('9638507', 'ean8');
    expect([short.value, short.width, short.letters.length]).toEqual(['96385074', 67, 8]);
  });
});

describe('Code 128', () => {
  it('uses the fewest symbols: pairs of digits take one', () => {
    const START_C = 105;
    expect(code128Symbols('123456').slice(0, -2)).toEqual([START_C, 12, 34, 56]);
    expect(code128Symbols('A1').slice(0, -2)).toEqual([104, 33, 17]);
    // 前面的字母用 B，四個以上的數字才值得換成 C。
    expect(code128Symbols('AB1234').slice(0, -2)).toEqual([104, 33, 34, 99, 12, 34]);
    expect(code128Symbols('A12B').slice(0, -2)).toEqual([104, 33, 17, 18, 34]);
  });

  it('turns full-width letters into plain ones and refuses Chinese', () => {
    expect(makeBarcode('ＳＫＵ－０１', 'code128').value).toBe('SKU-01');
    expect(() => makeBarcode('貨號1', 'code128')).toThrow('中文請改用 QR Code');
    expect(() => makeBarcode('A'.repeat(41), 'code128')).toThrow('最多 40 個字');
  });
});

describe('Code 39', () => {
  it('is wrapped in stars and written in capitals', () => {
    const code = makeBarcode('ab-1', 'code39');
    expect(code.value).toBe('AB-1');
    // 6 個字各 15 格，字和字之間 1 格。
    expect(code.width).toBe(6 * 15 + 5);
    expect(drawn(code).startsWith('1000101110111010')).toBe(true);
    expect(() => makeBarcode('a_b', 'code39')).toThrow('Code 39 只能放');
  });

  it('accepts only a proper invoice carrier', () => {
    expect(makeBarcode('/abc+123', 'carrier').value).toBe('/ABC+123');
    for (const wrong of ['ABC+123', '/ABC123', '/ABC12345', '/ABC_123']) expect(() => makeBarcode(wrong, 'carrier')).toThrow('共 8 個字');
  });
});
