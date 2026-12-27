import { expect, it } from 'vitest';
import { splitDelay } from './gif-edit';

it('splits a long frame without losing any time', () => {
  expect(splitDelay(0, 40)).toEqual([{ timestamp: 0, duration: 0.04 }]);
  const parts = splitDelay(300, 100);
  expect(parts).toHaveLength(3);
  expect(parts[0]!.timestamp).toBeCloseTo(0.3, 9);
  parts.slice(1).forEach(({ timestamp }, index) => expect(timestamp).toBeCloseTo(parts[index]!.timestamp + parts[index]!.duration, 9));
  expect(parts[2]!.timestamp + parts[2]!.duration).toBeCloseTo(0.4, 9);
});
