import { describe, expect, it } from 'vitest';
import { parseChapters, partName, planParts, widestGap, type SplitPoints, type SplitRule } from './media-split-plan';

/** 每 `every` 秒有一個可以分開的地方，每秒 1000 位元組。 */
const media = (durationSec: number, every: number): SplitPoints => {
  const times = Array.from({ length: Math.ceil(durationSec / every) }, (_, index) => index * every);
  return { times, bytes: times.map((time) => time * 1000), durationSec, totalBytes: durationSec * 1000 };
};
const plan = (points: SplitPoints, rule: SplitRule, exact?: boolean) => planParts(points, rule, exact).map(({ startSec, endSec }) => [startSec, endSec]);

describe('planParts', () => {
  it('never lets a part get longer than asked, even when it has to end early', () => {
    expect(plan(media(150, 7), { by: 'seconds', seconds: 60 })).toEqual([[0, 56], [56, 112], [112, 150]]);
  });

  it('cuts at exactly the asked length when the parts are compressed again', () => {
    expect(plan(media(150, 7), { by: 'seconds', seconds: 60 }, true)).toEqual([[0, 60], [60, 120], [120, 150]]);
  });

  it('does not make an extra file for the last few milliseconds', () => {
    const points = { ...media(120, 2), durationSec: 120.03 };
    expect(plan(points, { by: 'seconds', seconds: 60 })).toEqual([[0, 60], [60, 120.03]]);
    expect(plan(points, { by: 'seconds', seconds: 60 }, true)).toEqual([[0, 60], [60, 120.03]]);
  });

  it('explains what to do when the video cannot be cut that often', () => {
    expect(() => plan(media(60, 10), { by: 'seconds', seconds: 5 })).toThrow('每段長一點');
  });

  it('divides evenly, and merges parts that would start at the same place', () => {
    expect(plan(media(100, 1), { by: 'count', count: 4 })).toEqual([[0, 25], [25, 50], [50, 75], [75, 100]]);
    expect(plan(media(20, 10), { by: 'count', count: 5 })).toEqual([[0, 10], [10, 20]]);
  });

  it('keeps every part under the size limit', () => {
    expect(plan(media(100, 3), { by: 'bytes', bytes: 40_000 })).toEqual([[0, 39], [39, 78], [78, 100]]);
    expect(() => plan(media(100, 10), { by: 'bytes', bytes: 5000 })).toThrow('大小上限太小');
  });

  it('starts each chapter no later than asked and keeps its title', () => {
    const cuts = [{ sec: 0, title: '開場' }, { sec: 31, title: '第一章' }, { sec: 60, title: '' }];
    expect(planParts(media(90, 4), { by: 'cuts', cuts })).toEqual([
      { startSec: 0, endSec: 28, title: '開場' }, { startSec: 28, endSec: 60, title: '第一章' }, { startSec: 60, endSec: 90, title: '' },
    ]);
    expect(planParts(media(90, 4), { by: 'cuts', cuts }, true)[1]).toEqual({ startSec: 31, endSec: 60, title: '第一章' });
  });

  it('refuses to make hundreds of files', () => {
    for (const exact of [false, true]) expect(() => plan(media(1000, 1), { by: 'seconds', seconds: 2 }, exact)).toThrow('最多切成 200 段');
  });
});

it('finds the longest stretch without a place to cut', () => {
  expect(widestGap({ times: [0, 2, 9, 11], bytes: [], durationSec: 13, totalBytes: 0 })).toBe(7);
});

describe('parseChapters', () => {
  it('reads times with or without hours, titles, brackets and dashes', () => {
    expect(parseChapters('1:02:03 結尾\n0:00 開場\n\n（1:30）第一章\n5：05.5 - 第二章\n10:00', 7200)).toEqual([
      { sec: 0, title: '開場' }, { sec: 90, title: '第一章' }, { sec: 305.5, title: '第二章' }, { sec: 600, title: '' }, { sec: 3723, title: '結尾' },
    ]);
  });

  it('points at the line that is wrong', () => {
    expect(() => parseChapters('0:00\n第一章', 60)).toThrow('第 2 行看不懂');
    expect(() => parseChapters('1:305', 600)).toThrow('第 1 行看不懂');
    expect(() => parseChapters('0:30\n1:30', 60)).toThrow('第 2 行的時間超過檔案長度');
  });
});

it('names the files in order and drops characters that file names cannot have', () => {
  expect(partName('演講.final.mp4', 0, 5, '', 'mp4')).toBe('演講.final-01.mp4');
  expect(partName('talk.mp3', 8, 120, 'Q&A: 你/我？ ', 'mp3')).toBe('talk-009 Q&A- 你-我？.mp3');
});
