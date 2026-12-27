import { pitchFraction, Resampler } from './audio-resample';
import { Biquads, passFilter } from './biquad';
import { Fft } from './fft';
import { chainFilters, SoundLimiter, type SoundFilter } from './sound-filter';
import { SpectrumFilter } from './spectra';
import { TimeStretcher } from './time-stretch';

/**
 * 變聲。
 *
 * 聽起來像誰，除了聲音高低，還要看喉嚨與嘴巴的大小：空間越大，共鳴的頻率越低，嗓音越粗。
 * 直接升高音高會連共鳴一起升高，像快轉的錄音；所以先升降音高，再把共鳴移到指定的位置。
 */
export type VoiceStyle = 'plain' | 'robot' | 'phone' | 'megaphone';
export interface Voice {
  style: VoiceStyle;
  /** 聲音高低，幾個半音。 */
  pitch: number;
  /** 嗓音粗細：共鳴移動幾個半音，負的比較粗。 */
  throat: number;
}
export const SAME_VOICE: Voice = { style: 'plain', pitch: 0, throat: 0 };
/** 高低與粗細最多移動幾個半音。 */
export const VOICE_LIMIT = 12;

export const VOICES: ReadonlyArray<{ id: string; label: string; voice: Voice }> = [
  { id: 'same', label: '維持原本', voice: SAME_VOICE },
  { id: 'lower', label: '女聲變男聲（低沉）', voice: { style: 'plain', pitch: -8, throat: -3 } },
  { id: 'higher', label: '男聲變女聲（高而細）', voice: { style: 'plain', pitch: 8, throat: 3 } },
  { id: 'child', label: '小朋友', voice: { style: 'plain', pitch: 10, throat: 5 } },
  { id: 'chipmunk', label: '花栗鼠', voice: { style: 'plain', pitch: 12, throat: 12 } },
  { id: 'monster', label: '怪獸', voice: { style: 'plain', pitch: -10, throat: -8 } },
  { id: 'robot', label: '機器人', voice: { style: 'robot', pitch: 0, throat: 0 } },
  { id: 'phone', label: '電話裡的聲音', voice: { style: 'phone', pitch: 0, throat: 0 } },
  { id: 'megaphone', label: '大聲公', voice: { style: 'megaphone', pitch: 0, throat: 0 } },
];

const same = (one: Voice, other: Voice) => one.style === other.style && one.pitch === other.pitch && one.throat === other.throat;
export const isSameVoice = (voice: Voice): boolean => same(voice, SAME_VOICE);
/** 剛好是哪一組；自己調過的是 `undefined`。 */
export const voiceName = (voice: Voice) => VOICES.find((each) => same(each.voice, voice));

/** 一次分析大約 0.043 秒，低沉的聲音也看得到兩三個週期。 */
const frameSize = (sampleRate: number) => 2 ** Math.max(6, Math.round(Math.log2(sampleRate * 0.043)));
/** 比這更細的起伏是音高，不是共鳴。 */
const SMOOTH_SEC = 0.0026;
const FLAT = 0.6;
/** 每次把低估的地方補高，共鳴的山峰才對得準。 */
const ROUNDS = 4;
/** 共鳴的起伏很平緩，每幾個頻率取最大聲的一個來算就夠，快很多。 */
const GROUP = 4;
/** 共鳴最多調整這麼多，安靜的頻率才不會放大成雜音。 */
const MOST = 10 ** (24 / 20);

/** 移動共鳴（`throat` 倍），或把聲音換成固定音高的機器人。 */
class ThroatShaper extends SpectrumFilter {
  private readonly cepstrum: Fft;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  /** 每一組頻率的共鳴，取對數。 */
  private readonly envelope: Float64Array;
  /** 太細的起伏去掉多少。 */
  private readonly keep: Float64Array;
  private readonly gains: Float64Array;

  constructor(sampleRate: number, channels: number, private readonly throat: number, private readonly robot: boolean) {
    super(frameSize(sampleRate), channels);
    const { size, bins } = this.spectra;
    const small = size / GROUP;
    this.cepstrum = new Fft(small);
    this.re = new Float64Array(small);
    this.im = new Float64Array(small);
    this.envelope = new Float64Array(small / 2 + 1);
    this.gains = new Float64Array(bins);
    const cut = Math.max(2, sampleRate * SMOOTH_SEC);
    this.keep = Float64Array.from({ length: small }, (_, at) => {
      const far = Math.min(at, small - at);
      // 前面一半多全部留下，後面慢慢變小；太早變小的話，窄的共鳴會看不清楚。
      const over = Math.max(0, far / cut - FLAT) / (1 - FLAT);
      return over >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * over);
    });
  }

  /** 找出共鳴：先平滑，再把比平滑後更高的地方補上，反覆幾次。 */
  private trace(): void {
    const { re, im, keep, envelope, spectra: { power } } = this;
    let loudest = 0;
    for (const value of power) loudest = Math.max(loudest, value);
    const floor = loudest * 1e-8 + 1e-20;
    const last = envelope.length - 1;
    const log = envelope.map((_, group) => {
      let most = 0;
      for (let bin = Math.max(0, group * GROUP - GROUP / 2); bin < Math.min(power.length, group * GROUP + GROUP / 2); bin++) most = Math.max(most, power[bin]!);
      return Math.log(most + floor) / 2;
    });
    envelope.set(log);
    for (let round = 0; round < ROUNDS; round++) {
      for (let group = 0; group <= last; group++) {
        re[group] = Math.max(log[group]!, envelope[group]!);
        if (group > 0 && group < last) re[re.length - group] = re[group]!;
      }
      im.fill(0);
      this.cepstrum.inverse(re, im);
      for (let at = 0; at < re.length; at++) re[at]! *= keep[at]!;
      im.fill(0);
      this.cepstrum.forward(re, im);
      for (let group = 0; group <= last; group++) envelope[group] = re[group]!;
    }
  }

  /** 第 `bin` 個頻率的共鳴。 */
  private shapeAt(bin: number): number {
    const { envelope } = this;
    const position = bin / GROUP;
    const low = Math.floor(position);
    if (low >= envelope.length - 1) return envelope[envelope.length - 1]!;
    return envelope[low]! + (envelope[low + 1]! - envelope[low]!) * (position - low);
  }

  protected change(): void {
    const { throat, robot, gains, spectra: { pairs, power, size, bins } } = this;
    let before = 0;
    for (const value of power) before += value;
    if (before < 1e-12) return;
    this.trace();
    let after = 0;
    for (let bin = 0; bin < bins; bin++) {
      // 原本沒有的高頻率不要變出來。
      const from = bin / throat;
      const wanted = from >= bins ? 0 : Math.exp(this.shapeAt(from));
      gains[bin] = robot ? wanted : Math.min(MOST, wanted / Math.exp(this.shapeAt(bin)));
      after += robot ? wanted ** 2 : power[bin]! * gains[bin]! ** 2;
    }
    // 音量和原本一樣。
    const level = Math.sqrt(before / Math.max(after, 1e-12));
    if (robot) return this.pulse(gains, level, before);
    for (const { re, im } of pairs) {
      for (let bin = 0; bin < bins; bin++) {
        const gain = gains[bin]! * level;
        re[bin]! *= gain;
        im[bin]! *= gain;
        if (bin === 0 || bin === size / 2) continue;
        re[size - bin]! *= gain;
        im[size - bin]! *= gain;
      }
    }
  }

  /** 每一格換成正中間的一個短聲響，間隔固定，聽起來就是平平的機器聲。 */
  private pulse(shape: Float64Array, level: number, total: number): void {
    const { spectra: { pairs, size, bins } } = this;
    for (const { re, im } of pairs) {
      // 左右各有多大聲。左聲道在實部、右聲道在虛部，要和對稱的頻率一起看。
      let [left, right] = [0, 0];
      for (let bin = 0; bin < bins; bin++) {
        const mirror = (size - bin) & (size - 1);
        left += ((re[bin]! + re[mirror]!) ** 2 + (im[bin]! - im[mirror]!) ** 2) / 4;
        right += ((im[bin]! + im[mirror]!) ** 2 + (re[mirror]! - re[bin]!) ** 2) / 4;
      }
      // 短聲響和前後幾格疊不在一起，要大聲一點才和原本一樣。
      const [toLeft, toRight] = [Math.sqrt((2 * left) / total) * level, Math.sqrt((2 * right) / total) * level];
      for (let bin = 0; bin < bins; bin++) {
        const value = shape[bin]! * (bin % 2 ? -1 : 1);
        const mirror = (size - bin) & (size - 1);
        re[bin] = re[mirror] = value * toLeft;
        im[bin] = im[mirror] = value * toRight;
      }
    }
  }
}

/** 電話與大聲公：只剩中間的頻率，而且有點破破的。 */
const SPEAKERS = {
  phone: { low: 320, high: 3300, drive: 2 },
  megaphone: { low: 500, high: 4200, drive: 7 },
} as const;
/** 記住最近有多大聲，慢慢放掉；破音的程度才不會隨錄音大小聲改變。 */
const FORGET_SEC = 0.15;

class SmallSpeaker implements SoundFilter {
  private readonly before: Biquads;
  private readonly after: Biquads;
  private readonly drive: number;
  private readonly forget: number;
  private loud = 0;

  constructor(kind: keyof typeof SPEAKERS, sampleRate: number, private readonly channels: number) {
    const { low, high, drive } = SPEAKERS[kind];
    const cut = passFilter('highpass', low, sampleRate);
    const top = passFilter('lowpass', high, sampleRate);
    this.before = new Biquads([cut, cut, top], channels);
    this.after = new Biquads([top], channels);
    this.drive = drive;
    this.forget = Math.exp(-1 / (sampleRate * FORGET_SEC));
  }

  push(planes: readonly Float32Array[]): Float32Array[] {
    const sound = this.before.run(planes);
    const { drive, forget } = this;
    const full = Math.tanh(drive);
    for (let at = 0; at < sound[0]!.length; at++) {
      let peak = this.loud * forget;
      for (const plane of sound) peak = Math.max(peak, Math.abs(plane[at]!));
      this.loud = peak;
      if (peak < 1e-6) continue;
      for (const plane of sound) plane[at] = (peak * Math.tanh((drive * plane[at]!) / peak)) / full;
    }
    return this.after.run(sound);
  }

  finish(): Float32Array[] {
    return Array.from({ length: this.channels }, () => new Float32Array(0));
  }
}

/** 速度、音高與嗓音分開調整。 */
export interface SoundChange {
  speed: number;
  /** 升降幾個半音，負的是降；嗓音跟著一起移動。 */
  semitones: number;
  voice?: Voice;
}

/**
 * 改變速度、音高與嗓音。升高音高的做法是先把聲音拉長，再用較快的速度播回原本的長度。
 * 速度是 1 時，輸出和輸入一樣長。
 */
export function soundChanger({ speed, semitones, voice = SAME_VOICE }: SoundChange, sampleRate: number, channels: number): SoundFilter {
  const { style, pitch, throat } = voice;
  const { from: faster, to: slower } = pitchFraction(semitones + pitch);
  const filters: SoundFilter[] = [];
  if (speed !== 1 || faster !== slower) filters.push(new TimeStretcher((speed * slower) / faster, sampleRate, channels), new Resampler(faster, slower, channels));
  // 共鳴已經跟著音高移動，這裡只補差的部分。
  if (throat !== pitch || style === 'robot') filters.push(new ThroatShaper(sampleRate, channels, 2 ** ((throat - pitch) / 12), style === 'robot'));
  if (style === 'phone' || style === 'megaphone') filters.push(new SmallSpeaker(style, sampleRate, channels));
  if (!isSameVoice(voice)) filters.push(new SoundLimiter(sampleRate, channels));
  return chainFilters(filters, channels);
}
