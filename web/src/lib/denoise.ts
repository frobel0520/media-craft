import { Fft } from './fft';

/**
 * 壓低一直都在的雜音，例如風扇、冷氣與錄音的底噪。
 *
 * 先量出每個頻率最安靜的時候有多大聲，當作雜音；再逐格比較，聲音越接近雜音就壓得越低
 * （Ephraim 與 Malah 1984、1985 發表的作法，壓低後比較不會留下水聲般的雜音）。
 */

export type DenoiseLevel = 'light' | 'normal' | 'strong';
export const DENOISE_LEVELS: ReadonlyArray<{ id: DenoiseLevel; label: string }> = [
  { id: 'light', label: '輕微' },
  { id: 'normal', label: '一般' },
  { id: 'strong', label: '強' },
];

/** `floor` 是雜音最多壓到幾分之幾；`excess` 是把雜音當成幾倍大，越大去得越乾淨，聲音也越悶。 */
const STRENGTH: Record<DenoiseLevel, { floor: number; excess: number }> = {
  light: { floor: 10 ** (-10 / 20), excess: 1 },
  normal: { floor: 10 ** (-18 / 20), excess: 1.3 },
  strong: { floor: 10 ** (-28 / 20), excess: 2.2 },
};

/** 一次分析大約 0.04 秒，每次往後移四分之一。 */
const frameSize = (sampleRate: number) => 2 ** Math.max(6, Math.round(Math.log2(sampleRate * 0.04)));
/** 分析與還原各乘一次，重疊四次相加剛好是 2。 */
const makeWindow = (size: number) => Float64Array.from({ length: size }, (_, index) => Math.sin((Math.PI * (index + 0.5)) / size));

/** 把聲音切成一格一格重疊的頻譜。兩個聲道合成一個複數一起算，省一半時間。 */
class Spectra {
  readonly size: number;
  readonly bins: number;
  readonly pairs: Array<{ re: Float64Array; im: Float64Array }>;
  /** 每個頻率的能量，所有聲道加總。 */
  readonly power: Float64Array;
  readonly window: Float64Array;
  readonly fft: Fft;
  private input: Float32Array[];

  constructor(sampleRate: number, readonly channels: number, private readonly hop: number, padding = 0) {
    this.size = frameSize(sampleRate);
    this.bins = this.size / 2 + 1;
    this.fft = new Fft(this.size);
    this.window = makeWindow(this.size);
    this.power = new Float64Array(this.bins);
    this.pairs = Array.from({ length: Math.ceil(channels / 2) }, () => ({ re: new Float64Array(this.size), im: new Float64Array(this.size) }));
    this.input = Array.from({ length: channels }, () => new Float32Array(padding));
  }

  /** 每湊滿一格就算出頻譜，呼叫 `onFrame`。 */
  push(planes: readonly Float32Array[], onFrame: () => void): void {
    const { size, hop } = this;
    this.input = this.input.map((kept, channel) => {
      const joined = new Float32Array(kept.length + planes[channel]!.length);
      joined.set(kept);
      joined.set(planes[channel]!, kept.length);
      return joined;
    });
    let from = 0;
    for (; from + size <= this.input[0]!.length; from += hop) {
      this.transform(from);
      onFrame();
    }
    this.input = this.input.map((samples) => samples.slice(from));
  }

  private transform(from: number): void {
    const { size, window, power } = this;
    power.fill(0);
    this.pairs.forEach(({ re, im }, pair) => {
      const left = this.input[pair * 2]!;
      const right = this.input[pair * 2 + 1];
      for (let index = 0; index < size; index++) {
        re[index] = left[from + index]! * window[index]!;
        im[index] = right ? right[from + index]! * window[index]! : 0;
      }
      this.fft.forward(re, im);
      for (let bin = 0; bin < power.length; bin++) {
        const mirror = (size - bin) & (size - 1);
        power[bin]! += (re[bin]! ** 2 + im[bin]! ** 2 + re[mirror]! ** 2 + im[mirror]! ** 2) / 2;
      }
    });
  }
}

/** 每個頻率的雜音能量。 */
export type NoiseProfile = Float64Array;

/** 幾格取一次平均，約 0.17 秒。 */
const GROUP = 8;
/** 以 0.5 dB 為一格統計出現的次數。比 -110 dB 還小的是完全靜音，不算。 */
const LOWEST_DB = -110;
const LEVELS = 380;
const levelOf = (power: number) => Math.floor((10 * Math.log10(power) - LOWEST_DB) * 2);
/** 說話時每個頻率都有不少空檔，取最安靜的兩成當作雜音。 */
const QUIET_SHARE = 0.2;
/** 純雜音取最安靜的兩成，會比平均低這麼多，要補回來。 */
const QUIET_BIAS = 1.45;
/** 整體最安靜的片刻：至少這麼多組，也至少占全部的這個比例。 */
const PAUSE_GROUPS = 3;
const PAUSE_SHARE = 0.05;

/**
 * 量出整段聲音裡一直都在的雜音，可以一小段一小段放進來。
 * 用兩種方法估計，取比較小的：每個頻率各自最安靜的時候，以及整體最安靜的片刻（通常是說話的停頓）。
 * 只用前者，一直在說話的頻率會被當成雜音；只用後者，沒有停頓的錄音會量到人聲。
 */
export class NoiseMeter {
  private readonly spectra: Spectra;
  private readonly counts: Uint32Array;
  private readonly sum: Float64Array;
  private grouped = 0;
  /** 依整體的能量分級，各級的頻譜總和與次數。 */
  private readonly moments = new Map<number, { count: number; sum: Float64Array }>();

  constructor(sampleRate: number, channels: number) {
    this.spectra = new Spectra(sampleRate, channels, frameSize(sampleRate) / 2);
    this.counts = new Uint32Array(this.spectra.bins * LEVELS);
    this.sum = new Float64Array(this.spectra.bins);
  }

  push(planes: readonly Float32Array[]): void {
    this.spectra.push(planes, () => {
      const { sum, spectra: { power } } = this;
      for (let bin = 0; bin < sum.length; bin++) sum[bin]! += power[bin]!;
      if (++this.grouped < GROUP) return;
      let total = 0;
      for (let bin = 0; bin < sum.length; bin++) {
        total += sum[bin]!;
        const level = levelOf(sum[bin]! / GROUP);
        if (level >= 0) this.counts[bin * LEVELS + Math.min(LEVELS - 1, level)]!++;
      }
      const loudness = levelOf(total / GROUP / sum.length);
      if (loudness >= 0) {
        const moment = this.moments.get(loudness) ?? { count: 0, sum: new Float64Array(sum.length) };
        moment.count++;
        for (let bin = 0; bin < sum.length; bin++) moment.sum[bin]! += sum[bin]! / GROUP;
        this.moments.set(loudness, moment);
      }
      sum.fill(0);
      this.grouped = 0;
    });
  }

  /** 整體最安靜的片刻的平均頻譜；全是靜音時是 null。 */
  private pause(): Float64Array | null {
    const moments = [...this.moments].sort(([a], [b]) => a - b).map(([, moment]) => moment);
    const wanted = Math.max(PAUSE_GROUPS, moments.reduce((sum, { count }) => sum + count, 0) * PAUSE_SHARE);
    const average = new Float64Array(this.sum.length);
    let taken = 0;
    for (const { count, sum } of moments) {
      if (taken >= wanted) break;
      for (let bin = 0; bin < average.length; bin++) average[bin]! += sum[bin]!;
      taken += count;
    }
    return taken ? average.map((power) => power / taken) : null;
  }

  profile(): NoiseProfile {
    const pause = this.pause();
    return this.sum.map((_, bin) => {
      const counts = this.counts.subarray(bin * LEVELS, (bin + 1) * LEVELS);
      const quiet = counts.reduce((sum, count) => sum + count, 0) * QUIET_SHARE;
      if (!quiet) return 0;
      let seen = 0;
      let level = 0;
      while ((seen += counts[level]!) < quiet) level++;
      return Math.min(10 ** (((level + 0.5) / 2 + LOWEST_DB) / 10) * QUIET_BIAS, pause?.[bin] ?? Infinity);
    });
  }
}

/** 指數積分 E1（Abramowitz 與 Stegun 5.1.53、5.1.56）。 */
export function expIntegral(x: number): number {
  if (x < 1) return -Math.log(x) - 0.57721566 + x * (0.99999193 + x * (-0.24991055 + x * (0.05519968 + x * (-0.00976004 + x * 0.00107857))));
  const top = ((x + 8.5733287401) * x + 18.059016973) * x + 8.6347608925;
  const bottom = ((x + 9.5733223454) * x + 25.6329561486) * x + 21.0996530827;
  return ((top * x + 0.2677737343) / (bottom * x + 3.9584969228)) * (Math.exp(-x) / x);
}

/** exp(E1(v) / 2) 的查表，v 從 -40 到 20 dB，每 0.1 dB 一格。 */
const BOOST = Float64Array.from({ length: 601 }, (_, index) => Math.exp(expIntegral(10 ** ((index - 400) / 100)) / 2));
const boost = (v: number) => {
  const at = Math.round(100 * Math.log10(v) + 400);
  return at >= 600 ? 1 : BOOST[Math.max(0, at)]!;
};

/** 估計聲音大小時，前一格占多少；越大越平順，剩下的雜音越不會忽大忽小。 */
const MEMORY = 0.94;
const LOWEST_RATIO = 10 ** (-25 / 10);

/** 依 `NoiseMeter` 量到的雜音壓低聲音。輸出的總長度和輸入一樣，會晚幾格才拿得到。 */
export class Denoiser {
  private readonly spectra: Spectra;
  private readonly hop: number;
  private readonly noise: Float64Array;
  private readonly floor: number;
  /** 前一格估計的聲音是雜音的幾倍。 */
  private readonly before: Float64Array;
  private readonly gains: Float64Array;
  private readonly overlap: Float64Array[];
  private skip: number;
  private received = 0;
  private emitted = 0;

  constructor(profile: NoiseProfile, sampleRate: number, channels: number, level: DenoiseLevel) {
    const size = frameSize(sampleRate);
    this.hop = size / 4;
    // 開頭補空白，第一個取樣才會和其他的一樣重疊四次。
    this.skip = size - this.hop;
    this.spectra = new Spectra(sampleRate, channels, this.hop, this.skip);
    const { floor, excess } = STRENGTH[level];
    this.floor = floor;
    this.noise = profile.map((power) => power * excess);
    this.before = new Float64Array(this.spectra.bins).fill(1);
    this.gains = new Float64Array(this.spectra.bins);
    this.overlap = Array.from({ length: channels }, () => new Float64Array(size));
  }

  push(planes: readonly Float32Array[]): Float32Array[] {
    this.received += planes[0]!.length;
    return this.run(planes);
  }

  /** 沒有更多聲音了，取回剩下的。 */
  finish(): Float32Array[] {
    return this.run(this.overlap.map(() => new Float32Array(this.spectra.size + this.hop)));
  }

  private run(planes: readonly Float32Array[]): Float32Array[] {
    const pieces: Float32Array[][] = this.overlap.map(() => []);
    this.spectra.push(planes, () => {
      this.chooseGains();
      this.rebuild();
      const from = Math.min(this.hop, this.skip);
      this.skip -= from;
      const to = Math.min(this.hop, from + this.received - this.emitted);
      this.overlap.forEach((samples, channel) => {
        if (to > from) pieces[channel]!.push(Float32Array.from(samples.subarray(from, to)));
        samples.copyWithin(0, this.hop);
        samples.fill(0, samples.length - this.hop);
      });
      this.emitted += Math.max(0, to - from);
    });
    return pieces.map(concat);
  }

  private chooseGains(): void {
    const { noise, before, gains, floor, spectra: { power } } = this;
    for (let bin = 0; bin < gains.length; bin++) {
      if (!noise[bin]) {
        gains[bin] = 1;
        continue;
      }
      const seen = Math.max(1e-6, power[bin]! / noise[bin]!);
      const ratio = Math.max(LOWEST_RATIO, MEMORY * before[bin]! + (1 - MEMORY) * Math.max(0, seen - 1));
      const share = ratio / (1 + ratio);
      const gain = Math.min(1, share * boost(seen * share));
      before[bin] = gain * gain * seen;
      gains[bin] = Math.max(floor, gain);
    }
  }

  private rebuild(): void {
    const { gains, overlap, spectra: { size, pairs, fft, window } } = this;
    pairs.forEach(({ re, im }, pair) => {
      for (let index = 0; index < size; index++) {
        const gain = gains[index < gains.length ? index : size - index]!;
        re[index]! *= gain;
        im[index]! *= gain;
      }
      fft.inverse(re, im);
      [re, im].forEach((samples, side) => {
        const target = overlap[pair * 2 + side];
        if (target) for (let index = 0; index < size; index++) target[index]! += (samples[index]! * window[index]!) / 2;
      });
    });
  }
}

function concat(pieces: Float32Array[]): Float32Array {
  const joined = new Float32Array(pieces.reduce((sum, { length }) => sum + length, 0));
  let offset = 0;
  for (const piece of pieces) {
    joined.set(piece, offset);
    offset += piece.length;
  }
  return joined;
}
