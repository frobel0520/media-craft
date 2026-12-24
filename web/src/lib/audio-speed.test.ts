import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeAudioSpeed, playPieces, stretchPieces } from './audio-speed';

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

describe('changeAudioSpeed', () => {
  it.each([0.5, 1.5, 3])('changes the length at %sx but keeps the pitch of each channel', async (speed) => {
    const percents: number[] = [];
    const out = await changeAudioSpeed(tone(4), 1, 3, speed, (percent) => percents.push(percent));
    expect(out.length).toBe(Math.round((2 * RATE) / speed));
    expect(crossings(out.getChannelData(0)) / out.duration).toBeCloseTo(200, -1);
    expect(crossings(out.getChannelData(1)) / out.duration).toBeCloseTo(400, -1);
    expect(percents.at(-1)).toBe(100);
  });

  it('stops as soon as the caller objects', async () => {
    const report = vi.fn(() => { throw new Error('已取消'); });
    await expect(changeAudioSpeed(tone(4), 0, 4, 2, report)).rejects.toThrow('已取消');
    expect(report).toHaveBeenCalledOnce();
  });

  it('explains when the result does not fit in memory', async () => {
    const long = { ...tone(1), length: 9e7, sampleRate: RATE, numberOfChannels: 2 } as AudioBuffer;
    await expect(changeAudioSpeed(long, 0, 9e7 / RATE, 0.5, () => undefined)).rejects.toThrow('這段太長');
  });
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
  playPieces(context, stretchPieces(tone(4), 0, 4 * RATE, 2), RATE, onEnd);
  expect(nodes).toHaveLength(3);
  for (let index = 0; index < nodes.length; index++) {
    expect(onEnd).not.toHaveBeenCalled();
    nodes[index]!.onended();
  }
  expect(onEnd).toHaveBeenCalledOnce();
  expect(nodes.reduce((sum, { buffer }) => sum + buffer.length, 0)).toBe(2 * RATE);
  nodes.slice(1).forEach((node, index) => expect(node.at).toBeCloseTo(nodes[index]!.at + nodes[index]!.buffer.length / RATE, 9));
});
