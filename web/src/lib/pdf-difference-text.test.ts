import { expect, it } from 'vitest';
import type { Difference } from './pdf-compare';
import { countKinds, listText, placeText, sheetsOf } from './pdf-difference-text';

const mark = (page: number) => ({ page, box: { x: 0, y: 0, width: 1, height: 1 } });
const make = (difference: Partial<Difference>): Difference => ({ kind: 'changed', before: '', after: '', lead: '', tail: '', old: [], new: [], ...difference });
const changed = make({ before: '三', after: '六', lead: '為期', tail: '個月', old: [mark(1)], new: [mark(2)] });
const added = make({ kind: 'added', after: '新的一句。', old: [], new: [mark(0)] });
const look = make({ kind: 'look', old: [mark(3)], new: [mark(3)] });

it('says where a difference is', () => {
  expect([changed, added, look].map(placeText)).toEqual(['舊的第 2 頁、新的第 3 頁', '新的第 1 頁', '第 4 頁']);
  expect(placeText(make({ repeats: 12 }))).toBe('頁首或頁尾，共 12 頁');
});

it('writes a list that can be pasted somewhere else', () => {
  expect(listText([changed, added, look, make({ kind: 'removed', whole: true, old: [mark(4)] })])).toBe([
    '1. 舊的第 2 頁、新的第 3 頁　修改：「三」→「六」（…為期＿個月…）', '2. 新的第 1 頁　新增：「新的一句。」', '3. 第 4 頁　畫面：圖片、線條或格式不同', '4. 舊的第 5 頁　刪除：少了一頁，只有圖片或空白',
  ].join('\n'));
  expect(countKinds([look, changed, changed])).toBe('修改 2、畫面 1');
});

it('leaves out the pages without a difference, but keeps the ones without a partner', () => {
  const result = { pairs: [{ old: 0, new: 0 }, { old: 1, new: 2 }, { old: null, new: 1 }], differences: [changed] };
  expect(sheetsOf(result, true)).toEqual([{ old: { page: 1, marks: changed.old }, new: { page: 2, marks: changed.new } }, { old: null, new: { page: 1, marks: [] } }]);
  expect(sheetsOf(result, false)).toHaveLength(3);
});
