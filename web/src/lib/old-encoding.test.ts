import { expect, it } from 'vitest';
import { guessEncoding, looksGarbled, rereadText } from './old-encoding';

const asLatin = (...bytes: number[]) => String.fromCharCode(...bytes);
/** 「測試」「晴天」分別用不同編碼存，再被當成英文。 */
const BIG5 = asLatin(0xb4, 0xfa, 0xb8, 0xd5);
const GBK = asLatin(0xb2, 0xe2, 0xca, 0xd4);
const SHIFT_JIS = asLatin(0x83, 0x65, 0x83, 0x58, 0x83, 0x67);

it('reads text again in the encoding it was saved in', () => {
  expect(rereadText(BIG5, 'big5')).toBe('測試');
  expect(rereadText(GBK, 'gb18030')).toBe('测试');
  expect(rereadText(SHIFT_JIS, 'shift_jis')).toBe('テスト');
  expect(rereadText(`${BIG5} Live`, 'big5')).toBe('測試 Live');
  // 只有半個字，讀不通。
  expect(rereadText(asLatin(0xb4, 0xfa, 0xb8), 'big5')).toBeNull();
});

it('guesses the encoding from what comes out as common characters', () => {
  expect(guessEncoding([BIG5, 'Album'])).toBe('big5');
  expect(guessEncoding([GBK])).toBe('gb18030');
  expect(guessEncoding([SHIFT_JIS])).toBe('shift_jis');
});

it('leaves real accented names alone', () => {
  for (const name of ['Björk', 'Beyoncé', 'Sigur Rós', 'Édith Piaf', 'Café del Mar', 'Déjà Vu', 'Title', '測試', '']) {
    expect(looksGarbled(name) && rereadText(name, guessEncoding([name])) !== null, name).toBe(false);
  }
});
