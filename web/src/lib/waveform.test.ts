import { expect, it } from 'vitest';
import { computePeaks, formatTime, waveformPath } from './waveform';

const buffer = (...channels: number[][]) => ({
  length: channels[0].length,
  numberOfChannels: channels.length,
  getChannelData: (index: number) => Float32Array.from(channels[index]) as Float32Array<ArrayBuffer>,
});

it('keeps the loudest sample of every bucket across channels', () => {
  const left = [0, 0.1, 0, 0, -0.75, 0, 0, 0, 0, 0];
  const right = [0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0.25];
  expect([...computePeaks(buffer(left, right), 5)]).toEqual([Math.fround(0.1), 0.5, 0.75, 0, 0.25]);
});

it('covers every sample when the length does not divide evenly', () => {
  for (let at = 0; at < 10; at++) {
    const samples = Array.from({ length: 10 }, (_, index) => (index === at ? 1 : 0));
    expect(Math.max(...computePeaks(buffer(samples), 3))).toBe(1);
  }
  expect(computePeaks(buffer([1, 1]), 600)).toHaveLength(2);
});

it('draws a closed outline and clamps overdriven audio', () => {
  expect(waveformPath(Float32Array.of(0.5, 2))).toBe('M0 0L0.5 -0.500L1.5 -1.000L2 0L1.5 1.000L0.5 0.500Z');
});

it.each([[0, '0:00.0'], [59.96, '1:00.0'], [61.25, '1:01.3'], [600, '10:00.0']])('formats %s seconds as %s', (seconds, text) => {
  expect(formatTime(seconds)).toBe(text);
});
