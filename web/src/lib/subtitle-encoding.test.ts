import { describe, expect, it } from 'vitest';
import { decodeSubtitles, guessSubtitleEncoding } from './subtitle-encoding';

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
const utf8 = (text: string) => new TextEncoder().encode(text);

describe('guessSubtitleEncoding', () => {
  it.each([
    ['big5', '你怎麼現在才來？', 'p0Gr57vysnumYqR+qNOhSA=='],
    ['gb18030', '你怎么现在才来？', 'xOPU9cO0z9bU2rLFwLSjvw=='],
    ['shift_jis', 'どうして今ごろ来たの？', 'gseCpIK1gsSNoYKyguuXiIK9gsyBSA=='],
    ['euc-kr', '왜 이제야 왔어?', 'v9YgwMzBpr7fIL/Uvu4/'],
    ['windows-1252', 'Où étais-tu passé ?', 'T/kg6XRhaXMtdHUgcGFzc+kgPw=='],
  ] as const)('recognises %s from a single sentence', (encoding, text, base64) => {
    expect(decodeSubtitles(bytesOf(base64))).toEqual({ text, encoding, rescued: false });
  });

  it('recognises UTF-16 with and without a mark, and UTF-8 with a few broken letters', () => {
    const wide = (text: string) => Uint8Array.from([...text].flatMap((letter) => [letter.charCodeAt(0) & 0xff, letter.charCodeAt(0) >> 8]));
    expect(guessSubtitleEncoding(wide('1\n00:00:01,000 --> 00:00:02,000\n你好'))).toBe('utf-16le');
    expect(guessSubtitleEncoding(wide('1\n00:00:01,000 --> 00:00:02,000\n你好').map((_, index, all) => all[index ^ 1]!))).toBe('utf-16be');
    expect(guessSubtitleEncoding(Uint8Array.from([0xff, 0xfe, 0x60, 0x4f]))).toBe('utf-16le');
    const long = utf8('這句話很長很長很長很長很長很長很長很長很長很長');
    expect(guessSubtitleEncoding(long.subarray(0, long.length - 1))).toBe('utf-8');
    expect(guessSubtitleEncoding(utf8('plain text'))).toBe('utf-8');
  });
});

describe('decodeSubtitles', () => {
  const garbled = (base64: string) => utf8(new TextDecoder('windows-1252').decode(bytesOf(base64)));

  it('rescues text that was saved after being read with the wrong encoding', () => {
    expect(decodeSubtitles(garbled('p0Gr57vysnumYqR+qNOhSA=='))).toEqual({ text: '你怎麼現在才來？', encoding: 'big5', rescued: true });
    expect(decodeSubtitles(garbled('gseCpIK1gsSNoYKyguuXiIK9gsyBSA=='), 'shift_jis')).toEqual({ text: 'どうして今ごろ来たの？', encoding: 'shift_jis', rescued: true });
  });

  it('leaves real accented letters alone', () => {
    for (const text of ['Où étais-tu passé ?', 'Beyoncé, ça va très bien', '你好 café']) expect(decodeSubtitles(utf8(text))).toEqual({ text, encoding: 'utf-8', rescued: false });
  });

  it('uses the chosen encoding even when it looks wrong', () => {
    expect(decodeSubtitles(bytesOf('p0Gr57vysnumYqR+qNOhSA=='), 'gb18030').encoding).toBe('gb18030');
  });
});
