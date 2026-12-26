import { expect, it } from 'vitest';
import { arrange, isColumned, type Box, type LayoutPart } from './page-layout';

type Named = Box & { name: string };
const text = (name: string, left: number, top: number, width: number, size = 10): Named => ({ name, left, right: left + width, top, bottom: top + size * 1.1, size, text: true });
const picture = (name: string, left: number, top: number, width: number, height: number): Named => ({ name, left, right: left + width, top, bottom: top + height, size: 10, text: false });
/** `上 | 下` 是由上往下，`[左 + 右]` 是並排。 */
const show = (parts: ReadonlyArray<LayoutPart<Named>>): string => parts.map((part) => ('items' in part ? part.items.map(({ name }) => name).join(' ') : `[${part.cells.map((cell) => show(cell.parts)).join(' + ')}]`)).join(' | ');

it('puts blocks whose lines do not match side by side', () => {
  expect(show(arrange([text('公司', 80, 80, 90), text('地址', 80, 98, 110), text('電話', 80, 116, 60), text('請款單', 400, 84, 100, 20), text('單號', 420, 112, 80), text('內文', 80, 200, 420), text('結尾', 80, 218, 300)], []))).toBe('[公司 地址 電話 + 請款單 單號] | 內文 結尾');
});

it('leaves rows that line up to tabs and tables', () => {
  expect(show(arrange([text('甲方', 80, 80, 90), text('乙方', 300, 80, 90), text('代表人', 80, 98, 90), text('代表人二', 300, 98, 90)], []))).toBe('甲方 乙方 代表人 代表人二');
});

it('puts a picture beside the lines that explain it', () => {
  expect(show(arrange([picture('照片', 80, 100, 200, 150), text('一月', 320, 120, 100), text('二月', 320, 140, 100), text('標題', 80, 60, 300)], []))).toBe('標題 | [照片 + 一月 二月]');
});

it('keeps what is inside a sidebar together', () => {
  const panel = { left: 0, top: 0, right: 180, bottom: 800 };
  expect(show(arrange([text('姓名', 20, 40, 80), text('技能', 20, 300, 80), text('經歷', 220, 40, 300), text('學歷', 220, 300, 300)], [panel]))).toBe('[姓名 技能 + 經歷 學歷]');
});

it('knows a two-column article from blocks that only stand side by side', () => {
  const column = (left: number, width: number, count: number) => Array.from({ length: count }, (_, index) => text('字', left, 100 + index * 15, width));
  expect(isColumned([...column(80, 200, 8), ...column(310, 200, 8), text('標題', 80, 60, 430, 20)])).toBe(true);
  expect(isColumned([...column(80, 200, 8), ...column(310, 130, 8)])).toBe(false);
  expect(isColumned(column(80, 430, 12))).toBe(false);
});
