import {
  type AudioCodec, AudioSample, AudioSampleSource, BufferTarget, canEncodeAudio, Mp3OutputFormat, Mp4OutputFormat, OggOutputFormat, Output, Quality,
} from 'mediabunny';
import type { AudioClip } from './audio-clip';
import type { CompressedFormatId } from './audio-format';
import { MAX_CHANNELS, packetFrames, splitIntoPackets } from './audio-packets';
import './mp3-sound';

const CODECS: Record<CompressedFormatId, AudioCodec> = { m4a: 'aac', m4r: 'aac', opus: 'opus', mp3: 'mp3' };
/** 每種編碼器都支援的取樣率。 */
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
  const numberOfChannels = Math.min(MAX_CHANNELS, clip.channels);
  const keepsRate = await canEncodeAudio(codec, { numberOfChannels, sampleRate: clip.sampleRate, quality });
  const sampleRate = keepsRate ? clip.sampleRate : COMMON_SAMPLE_RATE;
  // 不需要轉換時不指定聲道與取樣率，函式庫就不會重新分塊。
  const converts = !keepsRate || numberOfChannels !== clip.channels;
  const source = new AudioSampleSource({
    codec,
    quality,
    transform: { ...(converts && { numberOfChannels, sampleRate }), ...(codec !== 'mp3' && { process: (sample: AudioSample) => splitIntoPackets(sample, codec) }) },
  });
  const target = new BufferTarget();
  const output = new Output({
    format: format === 'mp3' ? new Mp3OutputFormat() : format === 'opus' ? new OggOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target,
  });
  output.addAudioTrack(source);
  try {
    await output.start();
    // 每次約 1 秒，而且是壓縮長度的整數倍。
    const frames = packetFrames(codec, clip.sampleRate);
    const step = frames * Math.ceil(clip.sampleRate / frames);
    for (let frame = 0; frame < clip.frames; frame += step) {
      const sample = new AudioSample({
        data: clip.read(frame, step),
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
  // 開頭的 `ftyp` 註明是 Apple 的音訊檔，Finder 與 iTunes 才不會當成影片。
  if (format === 'm4r') new Uint8Array(target.buffer!, 8, 4).set([0x4d, 0x34, 0x41, 0x20]);
  return target.buffer!;
}
