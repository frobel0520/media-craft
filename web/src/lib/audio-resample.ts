/** 每個輸出點往前後各看幾個取樣；越多越能擋掉原本沒有的高頻雜音。 */
const HALF_WIDTH = 16;
/** 留一點空間給濾波器過渡，最高的頻率會稍微變小。 */
const PASSBAND = 0.94;

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * 改變取樣率（加窗 sinc 內插）。可以一段一段放進去，段落之間不會有接縫。
 * 瀏覽器內建的做法是直線內插，會多出雜音，所以自己算。
 */
export class Resampler {
  /** 輸出第 n 點對應原始聲音的第 n × step ÷ phases 點。 */
  private readonly phases: number;
  private readonly step: number;
  private readonly half: number;
  /** 每個小數位置各一組權重。 */
  private readonly weights: Float32Array;
  /** 還會用到的原始聲音；開頭先補 half 個 0。 */
  private input: Float32Array[];
  /** input[0] 是原始聲音的第幾個取樣。 */
  private base: number;
  private received = 0;
  private emitted = 0;

  /** 取樣率相同時不用算，原樣交回。 */
  private readonly same: boolean;

  constructor(from: number, to: number, channels: number) {
    this.same = from === to;
    const shared = gcd(from, to);
    this.phases = to / shared;
    this.step = from / shared;
    const cutoff = Math.min(1, to / from) * PASSBAND;
    this.half = Math.ceil(HALF_WIDTH / Math.min(1, to / from));
    this.base = -this.half;
    this.input = Array.from({ length: channels }, () => new Float32Array(this.half));

    const width = this.half * 2;
    this.weights = new Float32Array(this.phases * width);
    for (let phase = 0; phase < this.phases; phase++) {
      let sum = 0;
      const row = this.weights.subarray(phase * width, (phase + 1) * width);
      for (let tap = 0; tap < width; tap++) {
        const distance = tap - this.half + 1 - phase / this.phases;
        const angle = Math.PI * cutoff * distance;
        const sinc = distance === 0 ? 1 : Math.sin(angle) / angle;
        const reach = distance / this.half;
        row[tap] = Math.abs(reach) >= 1 ? 0 : sinc * (0.42 + 0.5 * Math.cos(Math.PI * reach) + 0.08 * Math.cos(2 * Math.PI * reach));
        sum += row[tap]!;
      }
      for (let tap = 0; tap < width; tap++) row[tap]! /= sum;
    }
  }

  /** 放進一段聲音（每個聲道一份），取回目前算得出來的結果；可能是空的。 */
  push(planes: readonly Float32Array[]): Float32Array[] {
    if (this.same) return [...planes];
    this.received += planes[0]!.length;
    return this.run(planes, Infinity);
  }

  /** 沒有更多聲音了，取回剩下的部分。 */
  finish(): Float32Array[] {
    if (this.same) return this.input.map(() => new Float32Array(0));
    const silence = new Float32Array(this.half + 1);
    return this.run(this.input.map(() => silence), Math.round((this.received * this.phases) / this.step));
  }

  private run(planes: readonly Float32Array[], limit: number): Float32Array[] {
    this.input = this.input.map((kept, channel) => {
      const joined = new Float32Array(kept.length + planes[channel]!.length);
      joined.set(kept);
      joined.set(planes[channel]!, kept.length);
      return joined;
    });
    const width = this.half * 2;
    // 最後一個需要的取樣是 floor(位置) + half。
    const available = this.base + this.input[0]!.length - this.half;
    const end = Math.min(limit, Math.ceil((available * this.phases) / this.step));
    const count = Math.max(0, end - this.emitted);
    // 這裡每秒要算上百萬次，先把欄位取出來會快很多。
    const { weights, phases, step, emitted } = this;
    const offset = 1 - this.half - this.base;
    const output = this.input.map((source) => {
      const plane = new Float32Array(count);
      for (let index = 0; index < count; index++) {
        const position = (emitted + index) * step;
        const whole = Math.floor(position / phases);
        const row = (position - whole * phases) * width;
        const first = whole + offset;
        let value = 0;
        for (let tap = 0; tap < width; tap++) value += source[first + tap]! * weights[row + tap]!;
        plane[index] = value;
      }
      return plane;
    });
    this.emitted += count;
    const used = Math.floor((this.emitted * this.step) / this.phases) - this.half + 1 - this.base;
    if (used > 0) {
      this.input = this.input.map((plane) => plane.slice(used));
      this.base += used;
    }
    return output;
  }
}

/** 升降幾個半音等於頻率變成幾分之幾。分母越大越準，但要準備的權重也越多；這樣的誤差聽不出來。 */
export function pitchFraction(semitones: number): { from: number; to: number } {
  const ratio = 2 ** (semitones / 12);
  let best = { from: Math.round(ratio) || 1, to: 1 };
  for (let to = 1; to <= 400; to++) {
    const from = Math.round(ratio * to);
    if (from > 0 && Math.abs(from / to - ratio) < Math.abs(best.from / best.to - ratio) - 1e-12) best = { from, to };
  }
  return best;
}
