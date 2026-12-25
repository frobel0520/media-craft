import { describe, expect, it } from 'vitest';
import { grayJpeg } from './jpeg-gray';
import { BASELINE, PROGRESSIVE, RESTARTS } from './jpeg-gray.fixtures';

const same = (a: Uint8Array | null, b: Uint8Array | null) => Buffer.from(a!).equals(Buffer.from(b!));

describe('grayJpeg', () => {
  it('keeps the size and leaves one component', () => {
    const gray = grayJpeg(BASELINE)!;
    const frame = gray.findIndex((byte, index) => byte === 0xff && gray[index + 1] === 0xc0);
    // 8 位元、高 20、寬 28、一種顏色。
    expect([...gray.subarray(frame + 4, frame + 10)]).toEqual([8, 0, 20, 0, 28, 1]);
    expect([...gray.subarray(0, 2), ...gray.subarray(-2)]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    expect(gray.length).toBeLessThan(BASELINE.length);
  });

  it('gives the same picture for every way of storing it', () => {
    // 同一張圖片、同樣的畫質，係數完全相同，結果就要一個位元組都不差。
    expect(same(grayJpeg(PROGRESSIVE), grayJpeg(BASELINE))).toBe(true);
    expect(same(grayJpeg(RESTARTS), grayJpeg(BASELINE))).toBe(true);
  });

  it('leaves alone what it cannot read', () => {
    expect(grayJpeg(grayJpeg(BASELINE)!)).toBeNull();
    expect(grayJpeg(BASELINE.subarray(0, 300))).toBeNull();
    expect(grayJpeg(new Uint8Array(40))).toBeNull();
    expect(grayJpeg(new Uint8Array())).toBeNull();
    // Adobe 標記寫明是直接存紅綠藍。
    const adobe = [0xff, 0xee, 0, 14, 0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0];
    expect(grayJpeg(Uint8Array.from([...BASELINE.subarray(0, 2), ...adobe, ...BASELINE.subarray(2)]))).toBeNull();
    adobe[15] = 1;
    expect(same(grayJpeg(Uint8Array.from([...BASELINE.subarray(0, 2), ...adobe, ...BASELINE.subarray(2)])), grayJpeg(BASELINE))).toBe(true);
  });

  it('never throws on damaged data', () => {
    for (let at = 0; at < PROGRESSIVE.length; at++) {
      const broken = PROGRESSIVE.slice();
      broken[at] ^= 0x5a;
      expect(() => grayJpeg(broken)).not.toThrow();
    }
  });
});
