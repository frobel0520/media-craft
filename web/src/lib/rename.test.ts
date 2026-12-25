import { expect, it } from 'vitest';
import { DEFAULT_RULE, planNames, safeName, sortItems, splitName, type RenameItem, type RenameRule } from './rename';

const item = (name: string, day = 25): RenameItem => ({ file: new File(['x'], name), moment: { date: new Date(2026, 11, day, 14, 3, 22), from: 'taken' } });
const names = (files: RenameItem[], rule: Partial<RenameRule> = {}) => planNames(files, { ...DEFAULT_RULE, ...rule }).map(({ name }) => name);

it('writes the date and a number by default', () => {
  expect(names([item('IMG_1.JPG'), item('IMG_2.HEIC', 26)])).toEqual(['20261225_01.jpg', '20261226_02.heic']);
});

it('fills in every code and leaves other braces alone', () => {
  expect(names([item('海邊.png')], { pattern: '京都 {日期}-{時間} {編號} {原檔名} {其他}', dateFormat: 'dash', start: 7, digits: 3 }))
    .toEqual(['京都 2026-12-25-140322 007 海邊 {其他}.png']);
});

it('uses enough digits for the last number', () => {
  const many = Array.from({ length: 12 }, (_, index) => item(`${index}.txt`));
  expect(names(many, { pattern: '{編號}', start: 95 })).toEqual(Array.from({ length: 12 }, (_, index) => `${String(95 + index).padStart(3, '0')}.txt`));
});

it('swaps text in the original name without treating it as a pattern', () => {
  expect(names([item('IMG_1 (a+b).jpg'), item('x.jpg')], { pattern: '{原檔名}', find: '(a+b)', replacement: '$&' })).toEqual(['IMG_1 $&.jpg', 'x.jpg']);
  expect(names([item('IMG_0012.jpg')], { pattern: '{原檔名}', find: 'IMG_', replacement: '' })).toEqual(['0012.jpg']);
});

it('keeps names apart, ignoring upper and lower case', () => {
  const plans = planNames([item('a.jpg'), item('b.JPG'), item('c.png'), item('d.jpg')], { ...DEFAULT_RULE, pattern: '合照', lowerExtension: false });
  expect(plans).toEqual([
    { name: '合照.jpg', repeated: false }, { name: '合照 (2).JPG', repeated: true }, { name: '合照.png', repeated: false }, { name: '合照 (3).jpg', repeated: true },
  ]);
});

it('replaces characters that systems refuse', () => {
  expect(safeName(' a/b\\c:d*e?"<>|\n. ')).toBe('a_b_c_d_e______');
  expect(safeName('con')).toBe('_con');
  expect(safeName('...')).toBe('');
  const long = safeName('👨‍👩‍👧家'.repeat(40));
  expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(200);
  expect(long.endsWith('家') || long.endsWith('👨‍👩‍👧')).toBe(true);
  // 全部都不能用時，留著原本的名稱。
  expect(names([item('原本.jpg')], { pattern: ' . ' })).toEqual(['原本.jpg']);
});

it('finds the extension', () => {
  expect(['a.b.JPG', 'x.tar.gz', '.env', 'README', '第1.2版'].map(splitName)).toEqual([['a.b', '.JPG'], ['x', '.tar.gz'], ['.env', ''], ['README', ''], ['第1.2版', '']]);
});

it('orders files by name, date or as added', () => {
  const files = [item('b10.jpg', 3), item('b9.jpg', 5), item('a.jpg', 4), item('c.jpg', 3)];
  const order = (by: Parameters<typeof sortItems>[1]) => sortItems(files, by).map(({ file }) => file.name[0]! + file.name.replace(/\D/g, ''));
  expect(order('name')).toEqual(['a', 'b9', 'b10', 'c']);
  expect(order('oldest')).toEqual(['b10', 'c', 'a', 'b9']);
  expect(order('newest')).toEqual(['b9', 'a', 'b10', 'c']);
  expect(order('added')).toEqual(['b10', 'b9', 'a', 'c']);
});
