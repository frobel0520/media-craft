/** MP3 一格的長度，每個聲道的取樣數。 */
export const MP3_FRAME_SAMPLES = 1152;
export const MP3_SAMPLE_RATES: readonly number[] = [44_100, 48_000, 32_000];
export const MP3_KBPS: readonly number[] = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];

/** 把連在一起的好幾格分開；長度寫在每一格的開頭。 */
export function splitMp3Frames(bytes: Uint8Array): Uint8Array[] {
  const frames: Uint8Array[] = [];
  for (let from = 0; from + 4 <= bytes.length;) {
    const settings = bytes[from + 2]!;
    const kbps = MP3_KBPS[(settings >> 4) - 1];
    const sampleRate = MP3_SAMPLE_RATES[(settings >> 2) & 3];
    if (bytes[from] !== 0xff || !kbps || !sampleRate) throw new Error('MP3 的內容不完整');
    const to = from + Math.floor((144_000 * kbps) / sampleRate) + ((settings >> 1) & 1);
    frames.push(bytes.subarray(from, to));
    from = to;
  }
  return frames;
}
