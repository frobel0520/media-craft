import { expect, it } from 'vitest';
import { moveItem } from './move-item';

const items = [{ id: 1 }, { id: 2 }, { id: 3 }];
const ids = (list: typeof items) => list.map(({ id }) => id);

it('moves an item to a position and stops at both ends', () => {
  expect(ids(moveItem(items, 3, 0))).toEqual([3, 1, 2]);
  expect(ids(moveItem(items, 1, 1))).toEqual([2, 1, 3]);
  expect(ids(moveItem(items, 1, 99))).toEqual([2, 3, 1]);
  expect(ids(moveItem(items, 2, -5))).toEqual([2, 1, 3]);
  // 沒有變動時回傳同一份清單，才不會多出一筆復原紀錄。
  expect(moveItem(items, 1, 0)).toBe(items);
  expect(moveItem(items, 42, 0)).toBe(items);
});
