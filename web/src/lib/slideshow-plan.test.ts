import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SlidePainter, type SlideLook } from './slideshow-draw';
import { planSlides, secondsForMusic, slideAt } from './slideshow-plan';

describe('planSlides', () => {
  it('keeps the total equal to the seconds people typed, with fades inside them', () => {
    const { times, totalSec } = planSlides([3, 2, 0.6], 0.6);
    expect(totalSec).toBeCloseTo(5.6);
    expect(times.map(({ startSec }) => startSec)).toEqual([0, 3, 5]);
    // 太短的照片淡入最多占一半。
    expect(times.map(({ fadeSec }) => fadeSec)).toEqual([0, 0.6, 0.3]);
    expect(times.map(({ visibleSec }) => visibleSec)).toEqual([3.6, 2.3, 0.6]);
  });

  it('finds the photo and how far it has faded in', () => {
    const { times } = planSlides([3, 2], 0.5);
    expect(slideAt(times, 0)).toEqual({ index: 0, elapsedSec: 0, shown: 1 });
    expect(slideAt(times, 2.99)).toMatchObject({ index: 0, shown: 1 });
    expect(slideAt(times, 3)).toMatchObject({ index: 1, shown: 0 });
    expect(slideAt(times, 3.25)).toMatchObject({ index: 1, shown: 0.5 });
    expect(slideAt(times, 99)).toMatchObject({ index: 1, shown: 1 });
  });

  it('switches on the exact frame when the seconds do not add up exactly', () => {
    const { times } = planSlides(Array(10).fill(0.7), 0);
    for (let index = 1; index < 10; index++) expect(slideAt(times, (index * 21) / 30).index).toBe(index);
  });
});

it('shares a song between the photos within the allowed range', () => {
  expect(secondsForMusic(100, 8)).toBe(12.5);
  expect(secondsForMusic(600, 2)).toBe(60);
  expect(secondsForMusic(5, 100)).toBe(0.3);
});

describe('SlidePainter', () => {
  const look: SlideLook = { fit: 'blur', color: '#000000', zoom: false, fadeSec: 0.5 };
  const slides = Array.from({ length: 5 }, (_, index) => ({ file: new File(['x'], `${index}.jpg`), seconds: 2 }));
  let decoded: string[] = [];

  beforeEach(() => {
    decoded = [];
    vi.stubGlobal('OffscreenCanvas', class {
      constructor(readonly width: number, readonly height: number) {}
      getContext() {
        return { drawImage: () => undefined, fillRect: () => undefined };
      }
    });
    vi.stubGlobal('createImageBitmap', async (file: File) => {
      decoded.push(file.name);
      if (file.name === 'bad.jpg') throw new Error('broken');
      return { width: 400, height: 300, close: () => undefined };
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads each photo once, one ahead of time', async () => {
    const painter = new SlidePainter(slides, look, 320, 180);
    await painter.prepare(0);
    expect(decoded).toEqual(['0.jpg', '1.jpg']);
    expect(painter.prepare(1)).toBeNull();
    await painter.prepare(2.1);
    await painter.prepare(4);
    await painter.prepare(6);
    expect(decoded).toEqual(['0.jpg', '1.jpg', '2.jpg', '3.jpg', '4.jpg']);
    // 前面的已經放掉，往回看時再讀一次。
    await painter.prepare(0);
    expect(decoded.at(-1)).toBe('1.jpg');
  });

  it('only asks for a new picture while something moves', () => {
    const states = (patch: Partial<SlideLook>, ...at: number[]) => {
      const painter = new SlidePainter(slides, { ...look, ...patch }, 320, 180);
      return new Set(at.map((time) => painter.stateAt(time))).size;
    };
    expect(states({}, 0, 1, 1.9)).toBe(1);
    expect(states({}, 2, 2.2, 2.4)).toBe(3);
    expect(states({}, 2.5, 3)).toBe(1);
    expect(states({ zoom: true }, 0, 1, 1.9)).toBe(3);
  });

  it('names the photo that cannot be read', async () => {
    const painter = new SlidePainter([{ file: new File(['x'], 'bad.jpg'), seconds: 1 }], look, 320, 180);
    await expect(painter.prepare(0)).rejects.toThrow(/^bad\.jpg：無法讀取這張圖片/);
  });
});
