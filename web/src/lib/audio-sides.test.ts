import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { arrangePlanes, arrangeSides, onlySide } from './audio-sides';

class FakeBuffer {
  readonly channels: Float32Array[];
  readonly length: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  constructor({ length, numberOfChannels, sampleRate }: AudioBufferOptions) {
    this.length = length;
    this.sampleRate = sampleRate;
    this.numberOfChannels = numberOfChannels ?? 1;
    this.channels = Array.from({ length: this.numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(channel: number) { return this.channels[channel]!; }
}
const buffer = (...planes: number[][]) => {
  const made = new FakeBuffer({ length: planes[0]!.length, numberOfChannels: planes.length, sampleRate: 8000 });
  planes.forEach((plane, channel) => made.channels[channel]!.set(plane));
  return made as unknown as AudioBuffer;
};
const values = (sound: AudioBuffer) => Array.from({ length: sound.numberOfChannels }, (_, channel) => [...sound.getChannelData(channel)]);

beforeEach(() => vi.stubGlobal('AudioBuffer', FakeBuffer));
afterEach(() => vi.unstubAllGlobals());

it('arranges the two sides', () => {
  const stereo = buffer([1, 0.5], [0, -0.5]);
  expect(values(arrangeSides(stereo, 'mono'))).toEqual([[0.5, 0]]);
  expect(values(arrangeSides(stereo, 'left'))).toEqual([[1, 0.5]]);
  expect(values(arrangeSides(stereo, 'right'))).toEqual([[0, -0.5]]);
  expect(values(arrangeSides(stereo, 'swap'))).toEqual([[0, -0.5], [1, 0.5]]);
  expect(values(stereo)).toEqual([[1, 0.5], [0, -0.5]]);
});

it('leaves everything else as it is', () => {
  const [stereo, mono] = [buffer([1], [0]), buffer([1])];
  expect(arrangeSides(stereo, 'keep')).toBe(stereo);
  expect(arrangeSides(mono, 'mono')).toBe(mono);
  const surround = Array.from({ length: 6 }, () => new Float32Array(1));
  expect(arrangePlanes(surround, 'mono')).toBe(surround);
});

it('explains when there is no room for another copy', () => {
  vi.stubGlobal('AudioBuffer', class { constructor() { throw new RangeError('too large'); } });
  expect(() => arrangeSides(buffer([1], [0]), 'mono')).toThrow('這段太長');
});

it('notices when only one side has sound', () => {
  const loud = Array.from({ length: 70 }, (_, index) => Math.sin(index));
  const faint = loud.map((value) => value * 0.001);
  expect(onlySide(buffer(loud, faint))).toBe('left');
  expect(onlySide(buffer(faint, loud))).toBe('right');
  expect(onlySide(buffer(loud, loud.map((value) => value * 0.1)))).toBeNull();
  expect(onlySide(buffer(faint.map(() => 0), faint.map(() => 0)))).toBeNull();
  expect(onlySide(buffer(loud))).toBeNull();
});
