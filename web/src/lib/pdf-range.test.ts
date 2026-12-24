import { describe, expect, it } from 'vitest';
import { formatPdfPages, parsePdfPages } from './pdf-range';

describe('PDF selection', () => {
  it('defaults to all pages and preserves requested order without repeating pages', () => {
    expect(parsePdfPages(' ', 3, 3)).toEqual([0, 1, 2]);
    expect(parsePdfPages('3, 1-2, 1', 3, 3)).toEqual([2, 0, 1]);
  });

  it('rejects malformed ranges, unavailable pages, and over-limit output', () => {
    for (const range of ['1,', 'x', '1--2', '2-1', '0', '4', '9'.repeat(50)]) {
      expect(() => parsePdfPages(range, 3, 3)).toThrow(/頁碼/);
    }
    expect(() => parsePdfPages('', 3, 2)).toThrow(/上限/);
    expect(() => parsePdfPages('1-3', 3, 2)).toThrow(/上限/);
  });

  it('accepts what a Chinese keyboard types', () => {
    expect(parsePdfPages('１，３～５、７－８', 9, 9)).toEqual([0, 2, 3, 4, 6, 7]);
  });

  it('writes selected pages back in the notation it reads', () => {
    expect(formatPdfPages([])).toBe('');
    expect(formatPdfPages([0, 2, 3, 4, 7, 8])).toBe('1,3-5,8-9');
    expect(parsePdfPages(formatPdfPages([0, 2, 3, 4, 7, 8]), 9, 9)).toEqual([0, 2, 3, 4, 7, 8]);
  });
});
