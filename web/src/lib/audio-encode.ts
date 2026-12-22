import {
  type AudioCodec, AudioSample, AudioSampleSource, BufferTarget, canEncodeAudio, Mp4OutputFormat, OggOutputFormat, Output, Quality,
} from 'mediabunny';
import type { AudioClip } from './audio-clip';
import type { CompressedFormatId } from './audio-format';

const CODECS: Record<CompressedFormatId, AudioCodec> = { m4a: 'aac', opus: 'opus' };
/** AAC 與 Opus 編碼器都支援的取樣率。 */
const COMMON_SAMPLE_RATE = 48_000;

/** 把剪輯好的音訊分段壓縮，不需要一次放進記憶體。 */
export async function encodeCompressedAudio(
  clip: AudioClip,
  format: CompressedFormatId,
  bitrate: number,
  onProgress: (percent: number) => void,
): Promise<ArrayBuffer> {
  const codec = CODECS[format];
  const quality = new Quality({ bitrate });
  // 超過雙聲道時混成立體聲：手機與瀏覽器的編碼器通常只收單聲道或立體聲。
  const numberOfChannels = Math.min(2, clip.channels);
  const keepsRate = await canEncodeAudio(codec, { numberOfChannels, sampleRate: clip.sampleRate, quality });
  const source = new AudioSampleSource({
    codec,
    quality,
    transform: { numberOfChannels, sampleRate: keepsRate ? clip.sampleRate : COMMON_SAMPLE_RATE },
  });
  const target = new BufferTarget();
  const output = new Output({
    format: format === 'm4a' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new OggOutputFormat(),
    target,
  });
  output.addAudioTrack(source);
  try {
    await output.start();
    for (let frame = 0; frame < clip.frames; frame += clip.sampleRate) {
      const sample = new AudioSample({
        data: clip.read(frame, clip.sampleRate),
        format: 's16',
        numberOfChannels: clip.channels,
        sampleRate: clip.sampleRate,
        timestamp: frame / clip.sampleRate,
      });
      await source.add(sample);
      sample.close();
      onProgress(Math.min(99, Math.floor((frame / clip.frames) * 100)));
    }
    await output.finalize();
  } catch (error) {
    if (output.state !== 'finalized') await output.cancel().catch(() => undefined);
    throw error;
  }
  return target.buffer!;
}
