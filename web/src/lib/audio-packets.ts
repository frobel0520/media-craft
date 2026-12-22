import type { AudioCodec, AudioSample } from 'mediabunny';

/** 超過雙聲道時混成立體聲：瀏覽器的編碼器通常只收單聲道或立體聲。 */
export const MAX_CHANNELS = 2;

/** 編碼器一次壓縮的長度：Opus 是 20 毫秒，AAC 固定 1024 個取樣。 */
export const packetFrames = (codec: AudioCodec, sampleRate: number) => (codec === 'opus' ? Math.round(sampleRate / 50) : 1024);

/**
 * 切成編碼器一次壓縮的長度。WebKit 把每段壓縮結果的時間記成送進去那一塊的開頭，
 * 一次送太長會讓許多段落時間相同，播放器就不能拖曳進度。
 */
export function splitIntoPackets(sample: AudioSample, codec: AudioCodec): AudioSample[] {
  const frames = packetFrames(codec, sample.sampleRate);
  const start = Math.round(sample.timestamp * sample.sampleRate);
  // 開頭可能落在一段的中間；時間也可能是負的。
  const offset = ((start % frames) + frames) % frames;
  const pieces: AudioSample[] = [];
  for (let from = 0, to = frames - offset; from < sample.numberOfFrames; from = to, to += frames) {
    pieces.push(sample.trim(from, Math.min(to, sample.numberOfFrames)));
  }
  return pieces;
}
