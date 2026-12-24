import { joinGain, toSampleSpans, type Span } from './cuts';
import { LoudnessMeter, STEPS_PER_SEC } from './loudness';

const MAX_WAV_BYTES = 96 * 1024 * 1024;

/** 剪輯後的音訊。需要時才算出 PCM，長錄音不必一次放進記憶體。 */
export interface AudioClip {
  sampleRate: number;
  channels: number;
  frames: number;
  /** 16-bit 交錯 PCM。 */
  read: (from: number, count: number) => Int16Array<ArrayBuffer>;
}

export interface AudioEffects {
  fadeInSeconds: number;
  fadeOutSeconds: number;
  /** `peak` 把最大音量調到 -1 dB，整段等比例調整；數字是調成這個音量（LUFS），太大聲的瞬間會壓低。 */
  volume: 'original' | 'peak' | number;
  reverse: boolean;
}

export const NO_AUDIO_EFFECTS: AudioEffects = { fadeInSeconds: 0, fadeOutSeconds: 0, volume: 'original', reverse: false };

const NORMALIZED_PEAK = 10 ** (-1 / 20);

/** 讀取輸入框裡的開始與結束秒數，不合理時丟出錯誤。 */
export function readRange(duration: number, startText: string, endText: string): Span {
  const startSec = startText.trim() ? Number(startText) : Number.NaN;
  const endSec = endText.trim() ? Number(endText) : Number.NaN;
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec > duration || startSec >= endSec) {
    throw new Error('請確認開始與結束秒數，結束要比開始晚');
  }
  return { startSec, endSec };
}

/** 把留下的各段接成一段新的聲音。 */
export function joinSpans(source: AudioBuffer, spans: readonly Span[]): AudioBuffer {
  const { sampleRate, numberOfChannels } = source;
  const pieces = toSampleSpans(spans, sampleRate, source.length);
  const length = pieces.reduce((sum, { first, last }) => sum + last - first, 0);
  if (length < 1) throw new Error('選取的區間太短');
  let joined: AudioBuffer;
  try {
    joined = new AudioBuffer({ length, numberOfChannels, sampleRate });
  } catch {
    throw new Error('這段太長，裝置的記憶體不夠。請縮短選取區間');
  }
  for (let channel = 0; channel < numberOfChannels; channel++) {
    const from = source.getChannelData(channel);
    const to = joined.getChannelData(channel);
    for (const piece of pieces) {
      for (let at = piece.first; at < piece.last; at++) to[piece.at + at - piece.first] = from[at]! * joinGain(piece, at, sampleRate);
    }
  }
  return joined;
}

export function createAudioClip(
  source: AudioBuffer,
  startText: string,
  endText: string,
  effects: AudioEffects = NO_AUDIO_EFFECTS,
): AudioClip {
  const { startSec, endSec } = readRange(source.duration, startText, endText);
  const first = Math.round(startSec * source.sampleRate);
  const last = Math.min(source.length, Math.round(endSec * source.sampleRate));
  const frames = last - first;
  const channels = source.numberOfChannels;
  if (frames < 1) throw new Error('選取的區間太短');
  if (channels < 1 || channels > 8) throw new Error('最多支援 8 聲道的音訊');

  const fadeIn = Math.round(effects.fadeInSeconds * source.sampleRate);
  const fadeOut = Math.round(effects.fadeOutSeconds * source.sampleRate);
  if (!(fadeIn >= 0) || !(fadeOut >= 0)) throw new Error('淡入與淡出秒數不能是負數');
  if (fadeIn + fadeOut > frames) throw new Error('淡入加淡出的時間比輸出的片段長');

  const channelSamples = Array.from({ length: channels }, (_, channel) => source.getChannelData(channel));
  const sourceIndex = (frame: number) => (effects.reverse ? last - 1 - frame : first + frame);
  const fadeGain = (frame: number) =>
    (frame < fadeIn ? frame / fadeIn : 1) * (frame >= frames - fadeOut ? (frames - 1 - frame) / fadeOut : 1);

  let volume = 1;
  let limits: Float32Array | null = null;
  if (effects.volume === 'peak') {
    // 套用淡入淡出後才量最大音量，輸出的峰值才會剛好是 -1 dB。
    let peak = 0;
    for (let frame = 0; frame < frames; frame++) {
      const gain = fadeGain(frame);
      for (const samples of channelSamples) peak = Math.max(peak, Math.abs(samples[sourceIndex(frame)]) * gain);
    }
    if (peak > 0) volume = NORMALIZED_PEAK / peak;
  } else if (effects.volume !== 'original') {
    const meter = new LoudnessMeter(source.sampleRate);
    for (let from = 0; from < frames; from += source.sampleRate) {
      const length = Math.min(source.sampleRate, frames - from);
      meter.push(channelSamples.map((samples) => Float32Array.from({ length }, (_, index) => samples[sourceIndex(from + index)]! * fadeGain(from + index))));
    }
    volume = meter.gainTo(effects.volume);
    limits = meter.limits(volume);
  }
  const stepFrames = Math.round(source.sampleRate / STEPS_PER_SEC);
  /** 太大聲的瞬間要壓低多少；每一小段之間平順地變化。 */
  const limitAt = (frame: number) => {
    if (!limits) return 1;
    const step = Math.floor(frame / stepFrames);
    const to = limits[step]!;
    const before = limits[step - 1] ?? to;
    return before + ((to - before) * (frame - step * stepFrames + 1)) / stepFrames;
  };
  const read = (from: number, count: number) => {
    const end = Math.min(frames, from + count);
    const pcm = new Int16Array((end - from) * channels);
    let next = 0;
    for (let frame = from; frame < end; frame++) {
      const at = sourceIndex(frame);
      const gain = volume * fadeGain(frame) * limitAt(frame);
      for (const samples of channelSamples) {
        const value = Math.max(-1, Math.min(1, samples[at] * gain));
        pcm[next++] = Math.round(value < 0 ? value * 32768 : value * 32767);
      }
    }
    return pcm;
  };
  return { sampleRate: source.sampleRate, channels, frames, read };
}

/** WAV 沒有壓縮，整段要一次放進記憶體，所以限制大小。 */
export function readWavPcm(clip: AudioClip): ArrayBuffer {
  if (clip.frames * clip.channels * 2 > MAX_WAV_BYTES) {
    throw new Error('WAV 沒有壓縮，這段太長了。請縮短選取區間，或改用 M4A、Opus');
  }
  return clip.read(0, clip.frames).buffer;
}
