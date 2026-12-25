import { expect, it, vi } from 'vitest';
import { fitBitrate } from './clear-webm';

/** 瀏覽器實際用掉的位元率是要求的 `used` 倍。 */
const browser = (used: number) => vi.fn(async (bitrate: number) => new ArrayBuffer(Math.round((bitrate / 8) * used)));

it('leaves some room below the limit', async () => {
  const encode = browser(1);
  expect((await fitBitrate(256_000, 1, encode)).byteLength).toBe(204_800);
  expect(encode).toHaveBeenCalledTimes(1);
});

it('lowers the bitrate until the file fits', async () => {
  const { byteLength } = await fitBitrate(256_000, 2, browser(3));
  expect(byteLength).toBeLessThanOrEqual(256_000);
  expect(byteLength).toBeGreaterThan(100_000);
});

it('gives up when nothing fits', async () => {
  await expect(fitBitrate(1000, 1, async () => new ArrayBuffer(5000))).rejects.toThrow('檔案超過上限');
});
