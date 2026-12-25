import { afterEach, expect, it, vi } from 'vitest';
import { estimateAudioBytes, findSupportedFormats } from './audio-format';

afterEach(() => vi.unstubAllGlobals());

it('offers only WAV without WebCodecs', async () => {
  vi.stubGlobal('AudioEncoder', undefined);
  expect([...await findSupportedFormats()]).toEqual(['wav']);
});

it('asks the browser about each format and treats an error as unsupported', async () => {
  vi.stubGlobal('AudioEncoder', {
    isConfigSupported: async ({ codec }: { codec: string }) => {
      if (codec === 'opus') throw new TypeError('unknown codec');
      return { supported: codec === 'mp4a.40.2' };
    },
  });
  expect([...await findSupportedFormats()].sort()).toEqual(['m4a', 'm4r', 'wav']);
});

it('estimates the size from the length and the bitrate', () => {
  const source = { sampleRate: 44_100, channels: 2 };
  expect(estimateAudioBytes('wav', 10, 128_000, source)).toBe(44 + 1_764_000);
  expect(estimateAudioBytes('opus', 10, 128_000, source)).toBe(160_000);
});
