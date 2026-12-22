import { describe, expect, it } from 'vitest';
import { formatSavings, uniqueNames } from './format';

it('never claims a file with content shrank by 100%', () => {
  expect(formatSavings(1_000_000, 100)).toEqual({ label: '-99%', reduced: true });
  expect(formatSavings(100, 0).label).toBe('-100%');
  expect(formatSavings(100, 150)).toEqual({ label: '+50%', reduced: false });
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
