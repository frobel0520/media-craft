import { expect, it } from 'vitest';
import { toArrangement, turnPages, type PdfPageItem } from './pdf-page-list';

const a = new File(['a'], 'a.pdf');
const b = new File(['b'], 'b.pdf');
const pages: PdfPageItem[] = [
  { id: 1, file: a, page: 0, turn: 0 },
  { id: 2, file: a, page: 1, turn: 270 },
  { id: 3, file: b, page: 0, turn: 0 },
];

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
