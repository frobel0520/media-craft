import { AudioSample } from 'mediabunny';
import { expect, it } from 'vitest';
import { splitIntoPackets } from './audio-packets';

const sample = (frames: number, startFrame: number) => new AudioSample({
  data: Int16Array.from({ length: frames * 2 }, (_, index) => startFrame + Math.floor(index / 2)),
  format: 's16', numberOfChannels: 2, sampleRate: 48_000, timestamp: startFrame / 48_000,
});
const describeAll = (pieces: AudioSample[]) =>
  pieces.map((piece) => [Math.round(piece.timestamp * piece.sampleRate), piece.numberOfFrames]);

it('gives every packet its own start time', () => {
  expect(describeAll(splitIntoPackets(sample(2500, 0), 'aac'))).toEqual([[0, 1024], [1024, 1024], [2048, 452]]);
});

it('stays on packet boundaries when a block starts in the middle of a packet', () => {
  expect(describeAll(splitIntoPackets(sample(2000, 1500), 'aac'))).toEqual([[1500, 548], [2048, 1024], [3072, 428]]);
});

it('uses 20 ms for Opus and accepts a start before zero', () => {
  expect(describeAll(splitIntoPackets(sample(2000, -100), 'opus'))).toEqual([[-100, 100], [0, 960], [960, 940]]);
});

it('keeps every audio frame in order', () => {
  const frames = splitIntoPackets(sample(2000, 1500), 'aac').flatMap((piece) => {
    const data = new Int16Array(piece.numberOfFrames * 2);
    piece.copyTo(data, { planeIndex: 0, format: 's16' });
    return Array.from(data).filter((_, index) => index % 2 === 0);
  });
  expect(frames).toEqual(Array.from({ length: 2000 }, (_, index) => 1500 + index));
});
