import { expect, it } from 'vitest';
import { movePage, toArrangement, turnPages, type PdfPageItem } from './pdf-page-list';

const a = new File(['a'], 'a.pdf');
const b = new File(['b'], 'b.pdf');
const pages: PdfPageItem[] = [
  { id: 1, file: a, page: 0, turn: 0 },
  { id: 2, file: a, page: 1, turn: 270 },
  { id: 3, file: b, page: 0, turn: 0 },
];
const ids = (list: PdfPageItem[]) => list.map(({ id }) => id);

it('moves a page to a position and stops at both ends', () => {
  expect(ids(movePage(pages, 3, 0))).toEqual([3, 1, 2]);
  expect(ids(movePage(pages, 1, 1))).toEqual([2, 1, 3]);
  expect(ids(movePage(pages, 1, 99))).toEqual([2, 3, 1]);
  expect(ids(movePage(pages, 2, -5))).toEqual([2, 1, 3]);
  // 沒有變動時回傳同一份清單，才不會多出一筆復原紀錄。
  expect(movePage(pages, 1, 0)).toBe(pages);
  expect(movePage(pages, 42, 0)).toBe(pages);
});

it('turns one page or all of them clockwise', () => {
  expect(turnPages(pages, 2).map(({ turn }) => turn)).toEqual([0, 0, 0]);
  expect(turnPages(pages).map(({ turn }) => turn)).toEqual([90, 0, 90]);
});

it('sends each file once and points pages at it', () => {
  expect(toArrangement([pages[2], pages[0], pages[1]])).toEqual({
    files: [b, a],
    pages: [{ file: 0, page: 0, turn: 0 }, { file: 1, page: 0, turn: 0 }, { file: 1, page: 1, turn: 270 }],
  });
});
