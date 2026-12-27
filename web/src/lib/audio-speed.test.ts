import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pitchFraction } from './audio-resample';
import { changePieces, changeSound, playPieces } from './audio-speed';

const RATE = 8000;
class FakeBuffer {
  readonly channels: Float32Array[];
  readonly length: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  constructor({ length, numberOfChannels, sampleRate }: AudioBufferOptions) {
    if (length > 1e8) throw new RangeError('too large');
    this.length = length;
    this.sampleRate = sampleRate;
    this.numberOfChannels = numberOfChannels ?? 1;
    this.channels = Array.from({ length: this.numberOfChannels }, () => new Float32Array(length));
  }
  get duration() { return this.length / this.sampleRate; }
  getChannelData(channel: number) { return this.channels[channel]!; }
}

/** 左聲道 200 Hz、右聲道 400 Hz。 */
function tone(seconds: number): AudioBuffer {
  const buffer = new FakeBuffer({ length: seconds * RATE, numberOfChannels: 2, sampleRate: RATE });
  [200, 400].forEach((hz, channel) => buffer.channels[channel]!.forEach((_, at, samples) => { samples[at] = 0.5 * Math.sin((2 * Math.PI * hz * at) / RATE); }));
  return buffer as unknown as AudioBuffer;
}
const crossings = (samples: Float32Array) => samples.reduce((count, value, at) => count + (at > 0 && samples[at - 1]! < 0 && value >= 0 ? 1 : 0), 0);

beforeEach(() => vi.stubGlobal('AudioBuffer', FakeBuffer));
afterEach(() => vi.unstubAllGlobals());

describe('changeSound', () => {
  it.each([0.5, 1.5, 3])('changes the length at %sx but keeps the pitch of each channel', async (speed) => {
    const percents: number[] = [];
    const out = await changeSound(tone(4), 1, 3, { speed, semitones: 0 }, (percent) => percents.push(percent));
    expect(out.length).toBe(Math.round((2 * RATE) / speed));
    expect(crossings(out.getChannelData(0)) / out.duration).toBeCloseTo(200, -1);
    expect(crossings(out.getChannelData(1)) / out.duration).toBeCloseTo(400, -1);
    expect(percents.at(-1)).toBe(100);
  });

  it.each([[12, 1], [-12, 1], [3, 1], [-5, 1.5], [7, 0.75]])('moves the pitch by %i semitones at %sx', async (semitones, speed) => {
    const out = await changeSound(tone(4), 1, 3, { speed, semitones }, () => undefined);
    expect(out.length).toBe(Math.round((2 * RATE) / speed));
    [200, 400].forEach((hz, channel) => {
      const heard = crossings(out.getChannelData(channel)) / out.duration;
      expect(Math.abs(heard / (hz * 2 ** (semitones / 12)) - 1)).toBeLessThan(0.025);
    });
  });

  it('stops as soon as the caller objects', async () => {
    const report = vi.fn(() => { throw new Error('已取消'); });
    await expect(changeSound(tone(4), 0, 4, { speed: 2, semitones: 0 }, report)).rejects.toThrow('已取消');
    expect(report).toHaveBeenCalledOnce();
  });

  it('explains when the result does not fit in memory', async () => {
    const long = { ...tone(1), length: 9e7, sampleRate: RATE, numberOfChannels: 2 } as AudioBuffer;
    await expect(changeSound(long, 0, 9e7 / RATE, { speed: 0.5, semitones: 0 }, () => undefined)).rejects.toThrow('這段太長');
  });
});

it('finds a fraction close enough to be inaudible for every semitone', () => {
  expect([pitchFraction(0), pitchFraction(12), pitchFraction(-12)]).toEqual([{ from: 1, to: 1 }, { from: 2, to: 1 }, { from: 1, to: 2 }]);
  for (let semitones = -12; semitones <= 12; semitones++) {
    const { from, to } = pitchFraction(semitones);
    // 5 音分以下大多數人聽不出來。
    expect(Math.abs(1200 * Math.log2(from / to) - semitones * 100)).toBeLessThan(0.5);
  }
});

it('plays the pieces back to back, a few ahead, and reports the end once', () => {
  const nodes: { buffer: AudioBuffer; onended: () => void; at: number }[] = [];
  const context = {
    currentTime: 0, state: 'running', destination: null,
    createBufferSource: () => {
      const node = { buffer: null as unknown as AudioBuffer, onended: () => undefined, at: 0, connect: () => undefined, start: (at: number) => { node.at = at; } };
      nodes.push(node);
      return node;
    },
  } as unknown as AudioContext;
  const onEnd = vi.fn();
  playPieces(context, changePieces(tone(4), 0, 4 * RATE, { speed: 2, semitones: 0 }), RATE, onEnd);
  expect(nodes).toHaveLength(3);
  for (let index = 0; index < nodes.length; index++) {
    expect(onEnd).not.toHaveBeenCalled();
    nodes[index]!.onended();
  }
  expect(onEnd).toHaveBeenCalledOnce();
  expect(nodes.reduce((sum, { buffer }) => sum + buffer.length, 0)).toBe(2 * RATE);
  nodes.slice(1).forEach((node, index) => expect(node.at).toBeCloseTo(nodes[index]!.at + nodes[index]!.buffer.length / RATE, 9));
});
