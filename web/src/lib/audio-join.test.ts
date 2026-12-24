import { describe, expect, it } from 'vitest';
import { AudioJoiner, FixedBlocks, toStereo, type Stereo } from './audio-join';

const RATE = 1000;
const flat = (length: number, value = 1) => new Float32Array(length).fill(value);

function join(...steps: Array<Iterable<Stereo>>): number[] {
  return steps.flatMap((step) => [...step].flatMap(([left]) => [...left]));
}

/** 哪幾格有聲音，例如「100-499」。 */
function heard(samples: number[]): string {
  const ranges: string[] = [];
  for (let at = 0, from = -1; at <= samples.length; at++) {
    const loud = Math.abs(samples[at] ?? 0) > 0.5;
    if (loud && from < 0) from = at;
    if (!loud && from >= 0) {
      ranges.push(`${from}-${at - 1}`);
      from = -1;
    }
  }
  return ranges.join(' ');
}

describe('AudioJoiner', () => {
  it('fills silent clips and missing parts so every clip keeps its length', () => {
    const joiner = new AudioJoiner(RATE);
    joiner.begin(0.5);
    const first = join(joiner.push([flat(200)], RATE, 0.1), joiner.end());
    joiner.begin(1.5);
    const silent = join(joiner.end());
    joiner.begin(0.3);
    const last = join(joiner.push([flat(300)], RATE, 0), joiner.end());
    expect([first.length, silent.length, last.length]).toEqual([500, 1500, 300]);
    expect(heard(first)).toBe('100-299');
    expect(heard(silent)).toBe('');
    expect(heard(last)).toBe('3-297');
  });

  it('cuts sound outside the clip', () => {
    const joiner = new AudioJoiner(RATE);
    joiner.begin(0.2);
    // 有些影片的聲音從負的時間開始，也可能比畫面長。
    const samples = join(joiner.push([flat(400)], RATE, -0.05), joiner.end());
    expect(samples).toHaveLength(200);
    expect(heard(samples)).toBe('3-197');
  });

  it('keeps every sample when the sound turns from mono to stereo halfway', () => {
    const joiner = new AudioJoiner(RATE);
    joiner.begin(0.4);
    const pieces = [...joiner.push([flat(200)], RATE, 0), ...joiner.push([flat(200), flat(200, 0)], RATE, 0.2), ...joiner.end()];
    expect(heard(join(pieces))).toBe('3-397');
    const right = pieces.flatMap(([, plane]) => [...plane]);
    expect(right).toHaveLength(400);
    expect(heard(right)).toBe('3-199');
  });

  it('realigns after a gap instead of pulling later sound forward', () => {
    const joiner = new AudioJoiner(RATE);
    joiner.begin(1);
    const samples = join(joiner.push([flat(200)], RATE, 0.1), joiner.push([flat(200)], RATE, 0.6), joiner.end());
    expect(samples).toHaveLength(1000);
    expect(heard(samples)).toBe('100-299 600-799');
  });

  it('does not drift over many clips whose length is not a whole number of samples', () => {
    const joiner = new AudioJoiner(RATE);
    let total = 0;
    for (let i = 0; i < 100; i++) {
      joiner.begin(0.1234);
      total += join(joiner.end()).length;
    }
    expect(total).toBe(12_340);
  });

  it('fades the edges so joins do not click', () => {
    const joiner = new AudioJoiner(48_000);
    joiner.begin(0.1);
    const samples = join(joiner.push([flat(4800)], 48_000, 0), joiner.end());
    expect(samples[0]).toBe(0);
    expect(samples.at(-1)!).toBeLessThan(0.01);
    expect(samples[2400]).toBeCloseTo(1);
  });
});

describe('FixedBlocks', () => {
  it('cuts sound of any length into equal blocks without losing or reordering samples', () => {
    const blocks = new FixedBlocks(4);
    const input = Float32Array.from({ length: 23 }, (_, i) => i);
    const output: Stereo[] = [];
    for (const [from, to] of [[0, 1], [1, 10], [10, 14], [14, 23]] as const) {
      const part = input.slice(from, to);
      output.push(...blocks.push([part, part.map((value) => value + 100)]));
    }
    output.push(...blocks.end(), ...blocks.end());
    expect(output.map(([left]) => left.length)).toEqual([4, 4, 4, 4, 4, 3]);
    expect(output.flatMap(([left]) => [...left])).toEqual([...input]);
    expect(output.flatMap(([, right]) => [...right])).toEqual([...input].map((value) => value + 100));
  });
});

describe('toStereo', () => {
  it('plays mono on both sides and keeps stereo as it is', () => {
    expect(toStereo([flat(2, 0.3)]).map(([value]) => value)).toEqual([flat(1, 0.3)[0], flat(1, 0.3)[0]]);
    expect(toStereo([flat(2, 0.25), flat(2, 0.5)]).map(([value]) => value)).toEqual([0.25, 0.5]);
  });

  it('mixes the centre and rear channels of surround sound into both sides', () => {
    const [left, right] = toStereo([0.1, 0.2, 0.5, 1, 0.1, 0].map((value) => flat(1, value)));
    expect(left[0]).toBeCloseTo(0.1 + Math.SQRT1_2 * 0.6);
    expect(right[0]).toBeCloseTo(0.2 + Math.SQRT1_2 * 0.5);
  });
});
