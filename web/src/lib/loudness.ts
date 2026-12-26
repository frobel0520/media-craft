import { FixedBlocks, toStereo, type Stereo } from './audio-join';
import { Limiter, limitStep, neededGain } from './music-mix';

/** 統一音量的目標，單位是 LUFS，越接近 0 越大聲。 */
export const LOUDNESS_TARGETS = [
  { value: -16, label: '語音', use: '錄音、訪談、Podcast' },
  { value: -14, label: '音樂', use: '音樂、影片配音' },
] as const;

/** 每秒量幾次。音量以 0.4 秒為單位計算，每次往後移 0.1 秒。 */
export const STEPS_PER_SEC = 50;
const WINDOW_STEPS = 20;
const HOP_STEPS = 5;
/** 比這安靜的地方不算；比平均安靜 10 dB 以上的也不算，停頓才不會把整段拉低。 */
const SILENCE_LUFS = -70;
const RELATIVE_GATE_DB = 10;
/** 很安靜的錄音最多放大這麼多，不然只會聽到雜音。 */
const MAX_GAIN_DB = 30;
/** 為了補回被壓低的瞬間，最多再多放大這麼多。 */
const MAX_EXTRA_DB = 4;

type Biquad = readonly [b0: number, b1: number, b2: number, a1: number, a2: number];

/** ITU-R BS.1770 的兩個濾波器，模擬人耳對高低音的感受。標準只給 48 kHz 的係數。 */
const STANDARD_RATE = 48_000;
const HEAD: Biquad = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585];
const LOW_CUT: Biquad = [1, -2, 1, -1.99004745483398, 0.99007225036621];

/** 換成其他取樣率：先還原成類比濾波器，再用新的取樣率轉換一次。 */
function atRate([b0, b1, b2, a1, a2]: Biquad, sampleRate: number): Biquad {
  const ratio = sampleRate / STANDARD_RATE;
  const convert = (x: number, y: number, z: number) => {
    const [flat, slope, curve] = [x + y + z, 2 * (x - z) * ratio, (x - y + z) * ratio ** 2];
    return [flat + slope + curve, 2 * (flat - curve), flat - slope + curve] as const;
  };
  const top = convert(b0, b1, b2);
  const bottom = convert(1, a1, a2);
  return [top[0] / bottom[0], top[1] / bottom[0], top[2] / bottom[0], bottom[1] / bottom[0], bottom[2] / bottom[0]];
}

/** 依序通過兩個濾波器，回傳能量的總和。 */
class Weighting {
  private readonly head: Biquad;
  private readonly lowCut: Biquad;
  /** 前面的聲音留下的狀態。 */
  private state = [0, 0, 0, 0] as [number, number, number, number];

  constructor(sampleRate: number) {
    this.head = atRate(HEAD, sampleRate);
    this.lowCut = atRate(LOW_CUT, sampleRate);
  }

  power(plane: Float32Array, from: number, to: number): number {
    const [b0, b1, b2, a1, a2] = this.head;
    const [d0, d1, d2, c1, c2] = this.lowCut;
    let [s1, s2, t1, t2] = this.state;
    let sum = 0;
    for (let index = from; index < to; index++) {
      const input = plane[index]!;
      const bright = b0 * input + s1;
      s1 = b1 * input - a1 * bright + s2;
      s2 = b2 * input - a2 * bright;
      const heard = d0 * bright + t1;
      t1 = d1 * bright - c1 * heard + t2;
      t2 = d2 * bright - c2 * heard;
      sum += heard * heard;
    }
    this.state = [s1, s2, t1, t2];
    return sum;
  }
}

export const toLufs = (energy: number) => 10 * Math.log10(energy) - 0.691;
const toGain = (decibels: number) => 10 ** (decibels / 20);

/** 整段的音量（LUFS），`powers` 是每 20 毫秒的能量。太短或全是靜音時是 null。 */
function integrate(powers: ArrayLike<number>): number | null {
  const windows: number[] = [];
  for (let from = 0; from + WINDOW_STEPS <= powers.length; from += HOP_STEPS) {
    let sum = 0;
    for (let step = from; step < from + WINDOW_STEPS; step++) sum += powers[step]!;
    windows.push(sum / WINDOW_STEPS);
  }
  const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const heard = windows.filter((energy) => energy > 0 && toLufs(energy) > SILENCE_LUFS);
  if (heard.length === 0) return null;
  const gate = toLufs(average(heard)) - RELATIVE_GATE_DB;
  return toLufs(average(heard.filter((energy) => toLufs(energy) > gate)));
}

/**
 * 量一段聲音有多大聲（ITU-R BS.1770），可以一小段一小段放進來。
 * 單聲道當作左右各放一份，和立體聲的檔案接在一起時才會一樣大聲。
 */
export class LoudnessMeter {
  /** 每 20 毫秒的能量與最大音量。 */
  readonly powers: number[] = [];
  readonly peaks: number[] = [];
  private readonly weightings: readonly Weighting[];
  private readonly stepFrames: number;
  private filled = 0;
  private power = 0;
  private peak = 0;

  constructor(sampleRate: number) {
    this.weightings = [new Weighting(sampleRate), new Weighting(sampleRate)];
    this.stepFrames = Math.round(sampleRate / STEPS_PER_SEC);
  }

  push(planes: readonly Float32Array[]): void {
    const mono = planes.length === 1;
    const heard = mono ? planes : toStereo(planes);
    const all = planes.length > 2 ? [...planes, ...heard] : planes;
    const { length } = planes[0]!;
    for (let from = 0; from < length;) {
      const to = Math.min(length, from + this.stepFrames - this.filled);
      for (const [side, plane] of heard.entries()) this.power += this.weightings[side]!.power(plane, from, to) * (mono ? 2 : 1);
      for (const plane of all) for (let index = from; index < to; index++) this.peak = Math.max(this.peak, Math.abs(plane[index]!));
      this.filled += to - from;
      if (this.filled === this.stepFrames) this.endStep();
      from = to;
    }
  }

  private endStep(): void {
    this.powers.push(this.power / this.filled);
    this.peaks.push(this.peak);
    this.power = this.peak = this.filled = 0;
  }

  /** 整段的音量（LUFS）；太短或全是靜音時是 null。 */
  get loudness(): number | null {
    return integrate(this.powers);
  }

  /** 要放大幾倍才會到 `target`。太大聲的瞬間會被壓低，所以先算壓低之後的音量再補回來。 */
  gainTo(target: number): number {
    const measured = this.loudness;
    if (measured === null) return 1;
    const wanted = Math.min(MAX_GAIN_DB, target - measured);
    let extra = 0;
    for (let round = 0; round < 3; round++) {
      const limits = this.limits(toGain(wanted + extra));
      const limited = integrate(this.powers.map((power, step) => power * limits[step]! ** 2)) ?? measured;
      extra = Math.max(0, Math.min(MAX_EXTRA_DB, measured - limited));
    }
    return toGain(wanted + extra);
  }

  /** 放大 `gain` 倍時，每 20 毫秒結束時要再乘上多少才不會破音；和 `Limiter` 的結果相同。 */
  limits(gain: number): Float32Array {
    // 最後不滿 20 毫秒的那一小段也要算。
    const needs = [...this.peaks, this.peak].map((peak) => neededGain(peak * gain));
    const limits = new Float32Array(needs.length);
    let level = needs[0]!;
    for (const [step, need] of needs.entries()) limits[step] = level = limitStep(level, need, needs[step + 1]);
    return limits;
  }
}

/** 放大之後壓低太大聲的瞬間。每 20 毫秒一塊，和 `LoudnessMeter` 估算時相同。 */
export class StepLimiter {
  private readonly blocks: FixedBlocks;
  private readonly limiter = new Limiter();

  constructor(sampleRate: number) {
    this.blocks = new FixedBlocks(Math.round(sampleRate / STEPS_PER_SEC));
  }

  *push(piece: Stereo): Generator<Stereo> {
    for (const block of this.blocks.push(piece)) yield* this.limiter.push(block);
  }

  *end(): Generator<Stereo> {
    for (const block of this.blocks.end()) yield* this.limiter.push(block);
    yield* this.limiter.end();
  }
}

export const scalePlanes = (planes: Float32Array[], gain: number): Float32Array[] =>
  (gain === 1 ? planes : planes.map((plane) => plane.map((value) => value * gain)));
