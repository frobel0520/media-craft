import { describe, expect, it } from 'vitest';
import { Timeline } from './cuts';
import { fadePainter, joinPainters } from './video-fade';
import { clockText, gaugePainter, resolveGauge, type VideoClock, type VideoGauge } from './video-gauge';

const LOOK: VideoClock = { kind: 'down', style: 'clock', color: '#ffffff', scale: 10, position: 'top-right', backing: true };
const BAR = { edge: 'bottom', color: '#1a73e8', thickness: 2 } as const;

/** 記下畫了哪些方塊與字；每個字的寬度照字元編號不同，像真的字型。 */
function sketch() {
  const rects: number[][] = [];
  const texts: Array<{ text: string; x: number }> = [];
  let origin = [0, 0];
  let clear = true;
  const context = {
    canvas: { width: 400, height: 200 }, font: '', fillStyle: '', globalAlpha: 1,
    save() {}, restore() { origin = [0, 0]; }, beginPath() {}, fill() {}, translate(x: number, y: number) { origin = [x, y]; },
    measureText: (text: string) => ({ width: text === '1' ? 6 : text === ':' || text === '.' ? 4 : 10 }),
    roundRect(x: number, y: number, width: number, height: number) { rects.push([origin[0]! + x, origin[1]! + y, width, height]); },
    fillRect(...rect: number[]) { rects.push(rect); },
    fillText(text: string, x: number) {
      if (clear) texts.push({ text: '', x: 0 });
      clear = false;
      const last = texts.at(-1)!;
      last.text += text;
      last.x = Math.max(last.x, origin[0]! + x);
    },
  };
  return {
    context: context as unknown as CanvasRenderingContext2D, rects, texts,
    next() { clear = true; rects.length = 0; texts.length = 0; },
  };
}

describe('clockText', () => {
  const text = (kind: VideoClock['kind'], style: VideoClock['style'], at: number, span = { startSec: 2, endSec: 12 }) => clockText({ kind, style }, span, at);

  it('counts down to one, and up from zero', () => {
    expect([2, 2.99, 3, 11, 11.9].map((at) => text('down', 'seconds', at))).toEqual(['10', '10', '9', '1', '1']);
    expect([2, 2.99, 3, 11.9].map((at) => text('up', 'seconds', at))).toEqual(['0', '0', '1', '9']);
  });

  it('writes minutes, hours and tenths', () => {
    const long = { startSec: 0, endSec: 3725 };
    expect([0, 3000, 3720].map((at) => text('down', 'clock', at, long))).toEqual(['1:02:05', '12:05', '0:05']);
    expect(text('up', 'clock', 65, long)).toBe('1:05');
    expect([0, 0.25, 9.96].map((at) => text('down', 'tenths', at, { startSec: 0, endSec: 10 }))).toEqual(['0:10.0', '0:09.8', '0:00.1']);
    expect(text('up', 'tenths', 61.3, long)).toBe('1:01.3');
  });

  it('forgives frame times that are a hair early', () => {
    expect(text('up', 'seconds', 2.9999)).toBe('1');
    expect(text('down', 'seconds', 2.9999)).toBe('9');
  });
});

describe('resolveGauge', () => {
  const timeline = new Timeline([{ startSec: 2, endSec: 6 }, { startSec: 10, endSec: 16 }]);
  const span = (range: { startSec: number; endSec: number } | null, speed = 1, backward = false) =>
    resolveGauge({ clock: { ...LOOK, range }, bar: null }, timeline, speed, backward)!.clock!.span;

  it('uses the time of the finished video', () => {
    // 4 秒到 12 秒，中間剪掉 4 秒，再加快兩倍。
    expect(span({ startSec: 4, endSec: 12 }, 2)).toEqual({ startSec: 1, endSec: 3 });
    expect(span({ startSec: 4, endSec: 12 }, 2, true)).toEqual({ startSec: 2, endSec: 4 });
    expect(span(null, 1, true)).toEqual({ startSec: 0, endSec: Infinity });
  });

  it('is not needed when nothing is chosen', () => {
    expect(resolveGauge({ clock: null, bar: null }, timeline, 1)).toBeNull();
    expect(resolveGauge({ clock: null, bar: BAR }, timeline, 1)).toEqual({ clock: null, bar: BAR });
  });
});

describe('gaugePainter', () => {
  const size = { width: 400, height: 200 };
  const gauge = (look: Partial<VideoClock> = {}, span = { startSec: 0, endSec: 10 }, bar: VideoGauge['bar'] = null): VideoGauge => ({ clock: { ...LOOK, ...look, span }, bar });

  it('fills the bar until the very end', () => {
    const { context, rects, next } = sketch();
    const { paint } = gaugePainter({ clock: null, bar: BAR }, 8, size)!;
    paint(context, 2, 2);
    expect(rects).toEqual([[0, 196, 400, 4], [0, 196, 100, 4]]);
    next();
    paint(context, 7.9, 8);
    expect(rects[1]).toEqual([0, 196, 400, 4]);
    next();
    gaugePainter({ clock: null, bar: { ...BAR, edge: 'top' } }, 8, size)!.paint(context, 0, 0);
    expect(rects).toEqual([[0, 0, 400, 4], [0, 0, 0, 4]]);
  });

  it('only shows the time while it runs', () => {
    const { context, texts, next } = sketch();
    const { paint, stateAt } = gaugePainter(gauge({}, { startSec: 3, endSec: 6 }), 10, size)!;
    const shown = [2.9, 3, 4, 5.9, 6].map((at) => {
      next();
      paint(context, at, at + 0.04);
      return texts.map(({ text }) => text).join();
    });
    expect(shown).toEqual(['', '0:03', '0:02', '0:01', '']);
    expect([stateAt(3, 3), stateAt(3.5, 3.5), stateAt(4, 4)]).toEqual(['0:03|0', '0:03|0', '0:02|0']);
  });

  it('keeps the box and every digit in place while the numbers change', () => {
    const { context, rects, texts, next } = sketch();
    const { paint } = gaugePainter(gauge({ style: 'seconds' }), 10, size)!;
    const seen = [0, 1, 8, 9].map((at) => {
      next();
      paint(context, at, at);
      return { box: [...rects[0]!], ...texts[0]! };
    });
    expect(seen.map(({ text }) => text)).toEqual(['10', '9', '2', '1']);
    expect(new Set(seen.map(({ box }) => box.join())).size).toBe(1);
    // 9、2 和 1 都只有一個字，寬度不同也在同一個位置。
    expect(new Set(seen.slice(1).map(({ x }) => x)).size).toBe(1);
  });

  it('makes room for the bar on the same side', () => {
    const top = (position: VideoClock['position'], bar: VideoGauge['bar']) => {
      const { context, rects } = sketch();
      gaugePainter(gauge({ position }, undefined, bar), 10, size)!.paint(context, 0, 0);
      return rects.at(-1)![1]!;
    };
    expect(top('bottom', BAR)).toBe(top('bottom', null) - 4);
    expect(top('top-left', BAR)).toBe(top('top-left', null));
    expect(top('top-left', { ...BAR, edge: 'top' })).toBe(top('top-left', null) + 4);
    expect(top('center', BAR)).toBe(top('center', null));
  });

  it('lasts for the whole video, however long it turns out to be', () => {
    const { context, texts } = sketch();
    gaugePainter(gauge({}, { startSec: 0, endSec: Infinity }), 12, size)!.paint(context, 0, 0);
    expect(texts[0]!.text).toBe('0:12');
  });

  it('says when a picture that stays for long has to be drawn again', () => {
    const near = (values: number[]) => values.map((value) => Number(value.toFixed(3))).sort((a, b) => a - b);
    // 倒數 2.5 秒：先顯示 3，剩 2 秒與 1 秒時才跳。
    expect(near(gaugePainter(gauge({}, { startSec: 1, endSec: 3.5 }), 10, size)!.changes)).toEqual([1, 1.5, 2.5, 3.5, 3.5]);
    expect(near(gaugePainter(gauge({ kind: 'up' }, { startSec: 1, endSec: 3.5 }), 10, size)!.changes)).toEqual([1, 1, 2, 3, 3.5]);
    // 進度條最多每秒 15 次；影片很長時，走不到 1 px 就不必畫。
    expect(gaugePainter({ clock: null, bar: BAR }, 10, size)!.changes).toHaveLength(150);
    expect(gaugePainter({ clock: null, bar: BAR }, 4000, size)!.changes).toHaveLength(399);
  });

  it('draws nothing when there is nothing to draw', () => {
    expect(gaugePainter(null, 5, size)).toBeNull();
    expect(gaugePainter({ clock: null, bar: null }, 5, size)).toBeNull();
    // 選的時間整段剪掉了。
    const { context, texts } = sketch();
    gaugePainter(gauge({}, { startSec: 4, endSec: 4 }), 10, size)!.paint(context, 4, 4);
    expect(texts).toEqual([]);
  });

  it('is covered by the fade', () => {
    const { context, rects } = sketch();
    const fade = fadePainter({ inSec: 1, outSec: 0, color: '#000000' }, 10);
    const bar = gaugePainter({ clock: null, bar: BAR }, 10, size);
    const both = joinPainters(bar, fade)!;
    both.paint(context, 0.5, 0.5);
    expect(rects.map(([, , , height]) => height)).toEqual([4, 4, 200]);
    expect(both.changes).toHaveLength(bar!.changes.length + fade!.changes.length);
    expect(joinPainters(null, fade)).toBe(fade);
    expect(joinPainters(null, null)).toBeNull();
  });
});
