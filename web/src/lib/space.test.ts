import { describe, expect, it } from 'vitest';
import { DEFAULT_ECHO, roomResponse, SPACES, spaceFilter, spaceGain, tailSeconds, type Space } from './space';

const RATE = 8000;
function run(space: Space, planes: Float32Array[], chunk = 1000): number[][] {
  const filter = spaceFilter(space, RATE, planes.length);
  const out: number[][] = planes.map(() => []);
  const keep = (pieces: Float32Array[]) => pieces.forEach((piece, channel) => { for (const value of piece) out[channel]!.push(value); });
  for (let at = 0; at < planes[0]!.length; at += chunk) keep(filter.push(planes.map((plane) => plane.subarray(at, at + chunk))));
  keep(filter.finish());
  return out;
}
const random = (seed: number) => () => { seed = (seed * 16_807) % 2_147_483_647; return seed / 2_147_483_647 - 0.5; };
const noise = (length: number, seed: number) => { const next = random(seed); return Float32Array.from({ length }, next); };

describe('echo and reverb', () => {
  it('repeats the sound at an even gap, quieter each time, until it cannot be heard', () => {
    const click = new Float32Array(100);
    click[10] = 1;
    const echo: Space = { ...DEFAULT_ECHO, amount: 50, gapSec: 0.25 };
    const [sound] = run(echo, [click]);
    expect(sound!.length).toBe(100 + tailSeconds(echo) * RATE);
    expect([0, 1, 2, 3].map((turn) => sound![10 + turn * 2000])).toEqual([1, 0.5, 0.25, 0.125]);
    expect(sound!.filter((value) => value !== 0)).toHaveLength(Math.ceil(sound!.length / 2000));
    expect(Math.min(...sound!.filter((value) => value !== 0))).toBeLessThan(0.002);
  });

  it('gives the same result as working out the room one sample at a time', () => {
    const planes = [noise(3000, 5), noise(3000, 91)];
    const [left, right] = run({ id: 'room', amount: 60, gapSec: 0 }, planes, 333);
    const response = roomResponse('room', RATE, 2);
    [left!, right!].forEach((sound, channel) => {
      expect(sound).toHaveLength(3000 + response[0]!.length);
      for (const at of [0, 1, 40, 2047, 2048, 2999, 3500, 6000]) {
        let expected = planes[channel]![at] ?? 0;
        response[channel]!.forEach((value, back) => { expected += 0.6 * value * (planes[channel]![at - back] ?? 0); });
        expect(sound[at]).toBeCloseTo(expected, 5);
      }
    });
    // 單聲道與環繞聲也能用。
    expect(run({ id: 'room', amount: 60, gapSec: 0 }, [planes[0]!])[0]![2500]).toBeCloseTo(left![2500]!, 5);
    expect(run({ id: 'room', amount: 60, gapSec: 0 }, [planes[0]!, planes[1]!, planes[0]!]).map((sound) => sound[2500]!.toFixed(4)))
      .toEqual([left![2500]!, right![2500]!, left![2500]!].map((value) => value.toFixed(4)));
  });

  it('builds rooms that fade away evenly, sound different on each side and last as long as they say', () => {
    for (const { id, amount } of SPACES) {
      if (id === 'echo') continue;
      const [left, right] = roomResponse(id, RATE, 2);
      expect(left!.length / RATE).toBeCloseTo(tailSeconds({ id, amount, gapSec: 0 }), 2);
      const power = (from: number, to: number) => 10 * Math.log10(left!.slice(left!.length * from, left!.length * to).reduce((sum, value) => sum + value ** 2, 0));
      expect(power(0, 1)).toBeCloseTo(0, 5);
      expect(power(0.5, 0.6) - power(0.2, 0.3)).toBeLessThan(-12);
      expect(power(0.5, 0.6) - power(0.2, 0.3)).toBeGreaterThan(-26);
      expect(Math.abs(left!.reduce((sum, value, at) => sum + value * right![at]!, 0))).toBeLessThan(0.15);
      expect(roomResponse(id, RATE, 1)[0]).toEqual(left);
    }
  });

  it('turns loud sound down just enough, and leaves quiet sound alone', () => {
    expect(spaceGain({ ...DEFAULT_ECHO, amount: 60 }, 0.2)).toBe(1);
    expect(spaceGain({ ...DEFAULT_ECHO, amount: 60 }, 0.97)).toBeCloseTo(0.8);
    expect(spaceGain({ id: 'hall', amount: 100, gapSec: 0 }, 1)).toBeCloseTo(Math.SQRT1_2);
    expect(spaceGain(DEFAULT_ECHO, 0)).toBe(1);
    expect(tailSeconds({ ...DEFAULT_ECHO, amount: 0 })).toBe(0);
  });
});
