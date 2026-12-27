/** 速度中途會變時，輸出與原檔的位置怎麼對應；單位是取樣。 */
export interface Pace {
  toInput: (outputFrame: number) => number;
  toOutput: (inputFrame: number) => number;
}

/**
 * 改變聲音的長度、不改變音高（WSOLA）。
 *
 * 把聲音切成一半重疊的小段，依速度決定每段從原檔哪裡取，再交叉淡化接起來。
 * 直接接會有雜音，所以每段在目標位置前後找一下，挑波形最接得上前一段的地方。
 */
export class TimeStretcher {
  /** 每段輸出前進的取樣數（20 毫秒），也是兩段重疊的長度。 */
  private readonly hop: number;
  /** 前後各找多遠（12 毫秒，涵蓋低至約 42 Hz 的一個週期）。 */
  private readonly reach: number;
  /** 先粗略比對再細找；粗略比對的間隔約 1/12000 秒。 */
  private readonly stride: number;
  private readonly fadeIn: Float32Array;
  /** 還會用到的原始聲音，每個聲道一份；第一個取樣在整段聲音的 base。 */
  private input: Float32Array[];
  private base = 0;
  private received = 0;
  private emitted = 0;
  private step = 0;
  /** 上一段取自哪裡；下一段要接得上的是它的後半。 */
  private previous = 0;

  private readonly pace: Pace;

  constructor(speed: number | Pace, sampleRate: number, channels: number) {
    this.pace = typeof speed === 'number' ? { toInput: (frame) => frame * speed, toOutput: (frame) => frame / speed } : speed;
    this.hop = Math.round(sampleRate * 0.02);
    this.reach = Math.round(sampleRate * 0.012);
    this.stride = Math.max(1, Math.round(sampleRate / 12_000));
    this.fadeIn = Float32Array.from({ length: this.hop }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / this.hop));
    this.input = Array.from({ length: channels }, () => new Float32Array(0));
  }

  /** 放進一段聲音（每個聲道一份），取回目前算得出來的結果；可能是空的。 */
  push(planes: readonly Float32Array[]): Float32Array[] {
    this.append(planes);
    return this.run(Infinity);
  }

  /** 沒有更多聲音了：補完最後一段，總長度剛好是原長除以速度。 */
  finish(): Float32Array[] {
    const { received } = this;
    const total = Math.round(this.pace.toOutput(received));
    const lastStep = this.pace.toInput(total + this.hop) - received;
    const silence = new Float32Array(this.reach + 3 * this.hop + Math.max(0, Math.ceil(lastStep)));
    this.append(this.input.map(() => silence));
    this.received = received;
    return this.run(total);
  }

  private append(planes: readonly Float32Array[]): void {
    this.input = this.input.map((kept, channel) => {
      const added = planes[channel]!;
      const joined = new Float32Array(kept.length + added.length);
      joined.set(kept);
      joined.set(added, kept.length);
      return joined;
    });
    this.received += planes[0]!.length;
  }

  private run(total: number): Float32Array[] {
    const { hop, reach } = this;
    const available = this.base + this.input[0]!.length;
    const pieces: Float32Array[][] = this.input.map(() => []);
    while (this.emitted < total) {
      const target = Math.round(this.pace.toInput(this.step * hop));
      if (target + reach + 2 * hop > available) break;
      const start = this.step === 0 ? 0 : this.align(target);
      const length = Math.min(hop, total - this.emitted);
      this.input.forEach((samples, channel) => {
        const from = start - this.base;
        const piece = samples.slice(from, from + length);
        if (this.step > 0) {
          const tail = this.previous + hop - this.base;
          for (let i = 0; i < length; i++) {
            const weight = this.fadeIn[i]!;
            piece[i] = piece[i]! * weight + samples[tail + i]! * (1 - weight);
          }
        }
        pieces[channel]!.push(piece);
      });
      this.emitted += length;
      this.previous = start;
      this.step += 1;
    }

    // 前一段的後半與下一段的搜尋範圍都還要用，其餘可以丟掉。
    const next = Math.round(this.pace.toInput(this.step * hop)) - reach;
    const drop = Math.min(Math.max(0, Math.min(next, this.previous + hop) - this.base), this.input[0]!.length);
    this.input = this.input.map((samples) => samples.slice(drop));
    this.base += drop;
    return pieces.map(concat);
  }

  /** 在 target 前後找出最接得上前一段的位置。 */
  private align(target: number): number {
    const { reach, stride } = this;
    const lowest = Math.max(this.base, target - reach);
    const coarse = this.best(target, lowest, target + reach, stride, stride);
    if (stride === 1) return coarse;
    return this.best(coarse, Math.max(lowest, coarse - stride + 1), coarse + stride - 1, 1, 1);
  }

  private best(initial: number, from: number, to: number, move: number, skip: number): number {
    let winner = initial;
    let highest = this.similarity(initial, skip);
    for (let candidate = from; candidate <= to; candidate += move) {
      const score = this.similarity(candidate, skip);
      if (score > highest) {
        highest = score;
        winner = candidate;
      }
    }
    return winner;
  }

  /** 波形越像、音量越接近，分數越高（最高 1）。只看波形的話，安靜的地方可能接到大聲的地方，聽起來像多響一次。 */
  private similarity(candidate: number, skip: number): number {
    const tail = this.previous + this.hop - this.base;
    const from = candidate - this.base;
    let dot = 0;
    let energy = 1e-9;
    for (const samples of this.input) {
      for (let i = 0; i < this.hop; i += skip) {
        const value = samples[from + i]!;
        dot += value * samples[tail + i]!;
        energy += value * value + samples[tail + i]! * samples[tail + i]!;
      }
    }
    return (2 * dot) / energy;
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
