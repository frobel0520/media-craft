import { describe, expect, it } from 'vitest';
import type { InspectReport } from '../types';
import { DATE_STYLES, parseTaken, readTaken, writeTaken } from './photo-date';

describe('parseTaken', () => {
  it('reads what cameras and date fields write', () => {
    expect(parseTaken('2026:12:25 14:03:22')).toEqual({ year: 2026, month: 12, day: 25, time: '14:03' });
    expect(parseTaken('2026-02-28')).toEqual({ year: 2026, month: 2, day: 28 });
    expect(parseTaken('2024:02:29 00:00:00')).toEqual({ year: 2024, month: 2, day: 29, time: '00:00' });
  });

  it('ignores cameras without a clock and dates that do not exist', () => {
    for (const text of [null, '', '0000:00:00 00:00:00', '    :  :     :  :  ', '2026:13:01 10:00:00', '2026:02:30 10:00:00', '昨天']) {
      expect(parseTaken(text)).toBeNull();
    }
    expect(parseTaken('2026:12:25 99:99:99')).toEqual({ year: 2026, month: 12, day: 25 });
  });
});

it('writes every style, with the time only when there is one', () => {
  const taken = { year: 2026, month: 9, day: 5, time: '08:07' };
  expect(DATE_STYLES.map(({ id }) => writeTaken(taken, id, false))).toEqual(['2026/09/05', "'26 9 5", '2026年9月5日', '民國115年9月5日', '2026-09-05']);
  expect(writeTaken(taken, 'slash', true)).toBe('2026/09/05 08:07');
  expect(writeTaken({ year: 2026, month: 9, day: 5 }, 'slash', true)).toBe('2026/09/05');
  expect(writeTaken({ year: 1905, month: 1, day: 2 }, 'roc', false)).toBe('民國前7年1月2日');
});

it('reads one photo at a time, and leaves unreadable ones to the user', async () => {
  const [a, b, c] = ['a', 'b', 'c'].map((name) => new File([name], `${name}.jpg`));
  const inspect = (bytes: Uint8Array) => {
    const name = new TextDecoder().decode(bytes);
    if (name === 'b') throw new Error('broken');
    return { dateTime: name === 'a' ? '2026:12:25 14:03:22' : null } as InspectReport;
  };
  const found = await readTaken([a!, b!, c!], inspect, new AbortController().signal);
  expect([...found.values()]).toEqual([{ year: 2026, month: 12, day: 25, time: '14:03' }, null, null]);
  await expect(readTaken([a!], inspect, AbortSignal.abort())).rejects.toThrow();
});
