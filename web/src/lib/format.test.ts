import { expect, it } from 'vitest';
import { formatSavings } from './format';

it('never claims a file with content shrank by 100%', () => {
  expect(formatSavings(1_000_000, 100)).toEqual({ label: '-99%', reduced: true });
  expect(formatSavings(100, 0).label).toBe('-100%');
  expect(formatSavings(100, 150)).toEqual({ label: '+50%', reduced: false });
});
