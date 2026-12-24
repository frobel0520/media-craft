import { describe, expect, it } from 'vitest';
import { formatPdfPart } from './pdf-range';
import { partFileName, splitAt, splitEvery, toggleCut } from './pdf-split';

const text = (parts: ReturnType<typeof splitEvery>) => parts.map(formatPdfPart).join(',');

describe('splitting a PDF', () => {
  it('cuts every few pages and leaves the remainder in the last part', () => {
    expect(text(splitEvery(3, 1))).toBe('1,2,3');
    expect(text(splitEvery(10, 4))).toBe('1-4,5-8,9-10');
    expect(text(splitEvery(8, 4))).toBe('1-4,5-8');
  });

  it('reads one part per range in the written order, including full-width input', () => {
    expect(splitAt('1-3,4-8', 8)).toEqual([{ first: 0, last: 2 }, { first: 3, last: 7 }]);
    expect(text(splitAt('６－８、１～３，5', 8))).toBe('6-8,1-3,5');
    expect(() => splitAt('1-3,1-3', 8)).toThrow('頁碼 1-3 寫了兩次');
    expect(() => splitAt('1-9', 8)).toThrow('頁碼必須在 1–8 之間');
    expect(() => splitAt('', 8)).toThrow('頁碼格式不正確');
  });

  it('starts a new part at a page, or joins it back to the previous one', () => {
    const cut = (from: string, page: number) => {
      const next = toggleCut(splitAt(from, 9), page - 1);
      return next && `${next.joined ? '合' : '分'} ${text(next.parts)}`;
    };
    expect(cut('1-9', 4)).toBe('分 1-3,4-9');
    expect(cut('1-3,4-9', 4)).toBe('合 1-9');
    expect(cut('4-9,1-3', 4)).toBe('合 1-9');
    // 前一頁沒有輸出，或這一頁不輸出。
    expect(cut('1-2,4-9', 4)).toBeNull();
    expect(cut('1-2,4-9', 3)).toBeNull();
  });

  it('names parts so that they sort by page', () => {
    expect(partFileName('合約.pdf', { first: 0, last: 2 }, 120)).toBe('合約-p001-003.pdf');
    expect(partFileName('scan.PDF', { first: 8, last: 8 }, 12)).toBe('scan-p09.pdf');
  });
});
