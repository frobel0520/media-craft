import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeQrCode, QrTooLong, type QrCode, type QrLevel } from './qr-code';

const repeat = (letters: string, length: number) => letters.repeat(Math.ceil(length / letters.length)).slice(0, length);
const TEXT = {
  n: (length: number) => repeat('0123456789', length),
  a: (length: number) => repeat(':/.-+*%$ ZYXWVUTSRQPONMLKJIHGFEDCBA9876543210', length),
  b: (length: number) => repeat('abcdefghijklmnopqrstuvwxyz', length),
};
const cells = ({ size, isDark }: QrCode, dark = '1', light = '0') => (
  Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => (isDark(x, y) ? dark : light)).join(''))
);

/** 正確答案由另一個獨立的編碼器（Python 的 qrcode 套件）產生：版本、等級、遮罩、內容種類、長度、圖案的 SHA-256 開頭。 */
const KNOWN: ReadonlyArray<[number, QrLevel, number, keyof typeof TEXT, number, string]> = [
  [1, 'M', 0, 'n', 34, 'ed4ebac49a076236'],
  [1, 'H', 1, 'a', 10, '48d798269666805b'],
  [2, 'L', 2, 'b', 30, '386045e6a5f13883'],
  [5, 'Q', 3, 'b', 55, '38b39849749e3217'],
  [7, 'M', 4, 'a', 170, '76be16752ffc6668'],
  [10, 'H', 5, 'b', 119, 'ad8ed74c397eed01'],
  [14, 'L', 6, 'n', 1100, '0e5bc165846f6ec4'],
  [22, 'Q', 7, 'b', 560, '554ad62da0990817'],
  [27, 'M', 0, 'a', 1600, 'cf5b786e91980815'],
  [32, 'H', 2, 'b', 840, '7f30abf6b2ea9949'],
  [40, 'L', 5, 'b', 2953, '9bdfec4cd6dc9660'],
  [40, 'H', 3, 'n', 3057, '3bdeb00466c53abf'],
];

describe('makeQrCode', () => {
  it.each(KNOWN)('matches another encoder: version %i, %s, mask %i, %s × %i', (version, level, mask, kind, length, expected) => {
    const qr = makeQrCode(TEXT[kind](length), level, { mask });
    expect([qr.version, qr.level]).toEqual([version, level]);
    expect(createHash('sha256').update(cells(qr).join('')).digest('hex').slice(0, 16)).toBe(expected);
  });

  it('draws the pattern everyone knows', () => {
    const drawn = cells(makeQrCode('MEDIA CRAFT'), '#', '.');
    for (const corner of [drawn.slice(0, 7).map((row) => row.slice(0, 7)), drawn.slice(0, 7).map((row) => row.slice(-7)), drawn.slice(-7).map((row) => row.slice(0, 7))]) {
      expect(corner).toEqual(['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######']);
    }
  });

  it('uses a higher level when the size stays the same', () => {
    expect(makeQrCode('A')).toMatchObject({ version: 1, level: 'H' });
    expect(makeQrCode(TEXT.b(14))).toMatchObject({ version: 1, level: 'M' });
  });

  it('goes up one version when a byte no longer fits', () => {
    expect(makeQrCode(TEXT.b(15)).version).toBe(2);
    expect(makeQrCode('A', 'M', { minVersion: 5 })).toMatchObject({ version: 5, size: 37 });
  });

  it('counts bytes, not letters, for Chinese', () => {
    expect(makeQrCode('字'.repeat(777), 'M').version).toBe(40);
    expect(() => makeQrCode('字'.repeat(778), 'M')).toThrow(QrTooLong);
  });

  it('knows which codeword each cell belongs to', () => {
    const qr = makeQrCode(TEXT.b(55), 'Q');
    const seen = new Map<string, number>();
    for (let y = 0; y < qr.size; y++) {
      for (let x = 0; x < qr.size; x++) {
        const at = qr.codewordAt(x, y);
        if (at) seen.set(`${at.block}/${at.index}`, (seen.get(`${at.block}/${at.index}`) ?? 0) + 1);
      }
    }
    expect(seen.size).toBe(134);
    expect(new Set(seen.values())).toEqual(new Set([8]));
    expect(qr.codewordAt(0, 0)).toBeNull();
  });
});
