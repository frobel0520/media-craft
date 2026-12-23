import { describe, expect, it } from 'vitest';
import { formatBytes, formatSavings, uniqueNames } from './format';

it('picks a unit people can read', () => {
  expect([512, 2048, 5 * 1024 ** 2, 1.5 * 1024 ** 3].map(formatBytes)).toEqual(['512 B', '2.0 KB', '5.00 MB', '1.50 GB']);
});

it('never claims a file with content shrank by 100%', () => {
  expect(formatSavings(1_000_000, 100)).toEqual({ label: '-99%', reduced: true, larger: false });
  expect(formatSavings(100, 0).label).toBe('-100%');
});

it('describes files that grew or stayed about the same', () => {
  expect(formatSavings(100, 150)).toEqual({ label: '+50%', reduced: false, larger: true });
  expect(formatSavings(100, 1280).label).toBe('變成 12.8 倍');
  expect(formatSavings(100, 100).label).toBe('大小不變');
  expect(formatSavings(100_000, 99_900).label).toBe('大小幾乎不變');
});

describe('uniqueNames', () => {
  it.each([
    [['a.png', 'a.png', 'b.png', 'a.png'], ['a.png', 'a-2.png', 'b.png', 'a-3.png']],
    [['a.png', 'a.png', 'a-2.png'], ['a.png', 'a-2.png', 'a-2-2.png']],
    [['a-2.png', 'a.png', 'a.png'], ['a-2.png', 'a.png', 'a-3.png']],
    [['Icon.svg', 'icon.svg'], ['Icon.svg', 'icon-2.svg']],
    [['README', 'README'], ['README', 'README-2']],
  ])('numbers repeated names in %j', (names, expected) => {
    expect(uniqueNames(names)).toEqual(expected);
  });
});
