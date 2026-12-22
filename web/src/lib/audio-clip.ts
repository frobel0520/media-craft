const MAX_PCM_BYTES = 96 * 1024 * 1024;

export interface AudioClip {
  pcm: ArrayBuffer;
  sampleRate: number;
  channels: number;
  frames: number;
}

export interface AudioEffects {
  fadeInSeconds: number;
  fadeOutSeconds: number;
  /** 把最大音量調到 -1 dB；整段等比例調整，不壓縮動態。 */
  normalize: boolean;
  reverse: boolean;
}

export const NO_AUDIO_EFFECTS: AudioEffects = { fadeInSeconds: 0, fadeOutSeconds: 0, normalize: false, reverse: false };

const NORMALIZED_PEAK = 10 ** (-1 / 20);

export function createAudioClip(
  source: AudioBuffer,
  startText: string,
  endText: string,
  effects: AudioEffects = NO_AUDIO_EFFECTS,
): AudioClip {
  const start = startText.trim() ? Number(startText) : Number.NaN;
  const end = endText.trim() ? Number(endText) : Number.NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > source.duration || start >= end) {
    throw new Error('請輸入有效的開始及結束秒數');
  }

  const first = Math.round(start * source.sampleRate);
  const last = Math.min(source.length, Math.round(end * source.sampleRate));
  const frames = last - first;
  const channels = source.numberOfChannels;
  if (frames < 1) throw new Error('選取的區間太短');
  if (channels < 1 || channels > 8) throw new Error('僅支援 1 至 8 聲道音訊');
  if (frames * channels * 2 > MAX_PCM_BYTES) throw new Error('輸出太大，請縮短選取區間');

  const fadeIn = Math.round(effects.fadeInSeconds * source.sampleRate);
  const fadeOut = Math.round(effects.fadeOutSeconds * source.sampleRate);
  if (!(fadeIn >= 0) || !(fadeOut >= 0)) throw new Error('淡入與淡出秒數不能是負數');
  if (fadeIn + fadeOut > frames) throw new Error('淡入加淡出的時間比選取區間長');

  const pcm = new ArrayBuffer(frames * channels * 2);
  const view = new DataView(pcm);
  const channelSamples = Array.from({ length: channels }, (_, channel) => source.getChannelData(channel));
  const sourceIndex = (frame: number) => (effects.reverse ? last - 1 - frame : first + frame);
  const fadeGain = (frame: number) =>
    (frame < fadeIn ? frame / fadeIn : 1) * (frame >= frames - fadeOut ? (frames - 1 - frame) / fadeOut : 1);

  let volume = 1;
  if (effects.normalize) {
    // 套用淡入淡出後才量最大音量，輸出的峰值才會剛好是 -1 dB。
    let peak = 0;
    for (let frame = 0; frame < frames; frame++) {
      const gain = fadeGain(frame);
      for (const samples of channelSamples) peak = Math.max(peak, Math.abs(samples[sourceIndex(frame)]) * gain);
    }
    if (peak > 0) volume = NORMALIZED_PEAK / peak;
  }
  for (let frame = 0; frame < frames; frame++) {
    const at = sourceIndex(frame);
    const gain = volume * fadeGain(frame);
    for (let channel = 0; channel < channels; channel++) {
      const value = Math.max(-1, Math.min(1, channelSamples[channel][at] * gain));
      const sample = Math.round(value < 0 ? value * 32768 : value * 32767);
      view.setInt16((frame * channels + channel) * 2, sample, true);
    }
  }
  return { pcm, sampleRate: source.sampleRate, channels, frames };
}
