import { describe, expect, it } from 'vitest';
import { addCut, joinGain, keptSpans, Timeline, toSampleSpans, type Span } from './cuts';

const span = (startSec: number, endSec: number): Span => ({ startSec, endSec });

describe('addCut', () => {
  it('keeps cuts in order and merges the ones that touch', () => {
    const cuts = addCut(addCut([], span(7, 8)), span(3, 5));
    expect(cuts).toEqual([span(3, 5), span(7, 8)]);
    expect(addCut(cuts, span(5, 6))).toEqual([span(3, 6), span(7, 8)]);
    expect(addCut(cuts, span(4, 7.5))).toEqual([span(3, 8)]);
    expect(addCut(cuts, span(3.5, 4))).toEqual(cuts);
  });
});

describe('keptSpans', () => {
  it('returns the whole range when nothing in it is cut', () => {
    expect(keptSpans(span(0, 10), [])).toEqual([span(0, 10)]);
    expect(keptSpans(span(0, 3), [span(3, 5)])).toEqual([span(0, 3)]);
    // 沒有剪掉任何部分時，很短的範圍也照樣保留。
    expect(keptSpans(span(1, 1.01), [])).toEqual([span(1, 1.01)]);
  });

  it('leaves the parts between the cuts, within the range', () => {
    const cuts = [span(3, 5), span(7, 8)];
    expect(keptSpans(span(0, 10), cuts)).toEqual([span(0, 3), span(5, 7), span(8, 10)]);
    expect(keptSpans(span(4, 7.5), cuts)).toEqual([span(5, 7)]);
  });

  it('drops slivers too short to notice, and can end up empty', () => {
    expect(keptSpans(span(0, 10), [span(0, 4), span(4.03, 10)])).toEqual([]);
    expect(keptSpans(span(3, 5), [span(2, 6)])).toEqual([]);
  });
});

describe('Timeline', () => {
  const timeline = new Timeline([span(1, 3), span(5, 7), span(8, 8.5)]);

  it('knows how long the output is', () => {
    expect(timeline.length).toBe(4.5);
    expect(new Timeline([]).length).toBe(0);
  });

  it('maps both ways, and a cut time to the join', () => {
    expect([0, 1, 2, 3, 4, 5, 6.5, 8.25, 9].map((at) => timeline.toOutput(at))).toEqual([0, 0, 1, 2, 2, 2, 3.5, 4.25, 4.5]);
    expect([0, 1.5, 2, 3.5, 4, 4.25].map((at) => timeline.toSource(at))).toEqual([1, 2.5, 5, 6.5, 8, 8.25]);
  });
});

describe('sample spans', () => {
  it('counts whole samples and stays within the sound', () => {
    expect(toSampleSpans([span(0, 0.5), span(1, 3)], 100, 250)).toEqual([
      { first: 0, last: 50, at: 0, joined: [false, true] },
      { first: 100, last: 250, at: 50, joined: [true, false] },
    ]);
  });

  it('fades only at the joins', () => {
    const [before, after] = toSampleSpans([span(0, 1), span(2, 3)], 1000);
    expect([0, 500, 994, 997, 999].map((at) => joinGain(before!, at, 1000))).toEqual([1, 1, 1, 0.4, 0]);
    expect([2000, 2002, 2005, 2999].map((at) => joinGain(after!, at, 1000))).toEqual([0, 0.4, 1, 1]);
  });
});
