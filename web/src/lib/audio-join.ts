import { Resampler } from './audio-resample';

export type Stereo = [left: Float32Array, right: Float32Array];

/** 前後兩部影片的聲音直接相接會有「啪」一聲，所以頭尾各用 5 毫秒淡入淡出。 */
const EDGE_SEC = 0.005;
/** 聲音中間斷掉超過這個長度就重新對齊時間，不把前後接在一起。 */
const GAP_SEC = 0.05;

const HALF_POWER = Math.SQRT1_2;

/** 單聲道兩邊都放；環繞聲照常見的做法混成立體聲（順序是左、右、中、重低音、左後、右後）。 */
export function toStereo(planes: readonly Float32Array[]): Stereo {
  const [left, right, center, , backLeft, backRight] = planes;
  if (!right) return [left!, left!];
  if (planes.length !== 6) return [left!, right];
  const mix = (front: Float32Array, back: Float32Array) => front.map((value, at) => value + HALF_POWER * (center![at]! + back[at]!));
  return [mix(left!, backLeft!), mix(right, backRight!)];
}

/**
 * 把幾部影片的聲音接成一條沒有中斷的雙聲道聲音，取樣率可以不同。
 * 沒有聲音的地方補靜音，每部的長度固定，畫面與聲音才不會越差越多。
 */
export class AudioJoiner {
  private elapsedSec = 0;
  private clipStart = 0;
  private clipEnd = 0;
  /** 已經輸出到第幾格。 */
  private written = 0;
  /** 下一段要放在第幾格。 */
  private cursor = 0;
  private resampler: Resampler | null = null;
  /** 單聲道左右相同，只算一次。 */
  private mono = false;
  /** 目前這段連續的聲音到幾秒為止。 */
  private heardUntil = 0;

  constructor(private readonly sampleRate: number) {}

  /** 開始下一部，回傳這部總共有幾格聲音。 */
  begin(lengthSec: number): number {
    this.elapsedSec += lengthSec;
    this.clipStart = this.clipEnd;
    this.clipEnd = Math.round(this.elapsedSec * this.sampleRate);
    this.resampler = null;
    return this.clipEnd - this.clipStart;
  }

  /** 放進一段聲音；`atSec` 從這部影片的開頭算起。 */
  *push(planes: readonly Float32Array[], sourceRate: number, atSec: number): Generator<Stereo> {
    const mono = planes.length === 1;
    if (this.resampler && (atSec - this.heardUntil > GAP_SEC || mono !== this.mono)) yield* this.flush();
    if (!this.resampler) {
      this.resampler = new Resampler(sourceRate, this.sampleRate, mono ? 1 : 2);
      this.mono = mono;
      this.heardUntil = atSec;
      this.cursor = this.clipStart + Math.round(atSec * this.sampleRate);
      yield* this.fillSilence(Math.min(this.cursor, this.clipEnd));
    }
    this.heardUntil += planes[0]!.length / sourceRate;
    yield* this.place(this.resampler.push(mono ? planes : toStereo(planes)));
  }

  /** 這部影片結束：補滿到約定的長度。 */
  *end(): Generator<Stereo> {
    yield* this.flush();
    yield* this.fillSilence(this.clipEnd);
  }

  private *flush(): Generator<Stereo> {
    if (this.resampler) yield* this.place(this.resampler.finish());
    this.resampler = null;
  }

  /** 超出這部影片範圍的部分不要。 */
  private *place(planes: readonly Float32Array[]): Generator<Stereo> {
    const from = this.cursor;
    const { length } = planes[0]!;
    this.cursor += length;
    const first = Math.max(0, this.written - from);
    const last = Math.min(length, this.clipEnd - from);
    if (last <= first) return;
    const edge = EDGE_SEC * this.sampleRate;
    const faded = planes.map((plane) => plane.slice(first, last).map((value, index) => {
      const frame = from + first + index;
      return value * Math.min(1, (frame - this.clipStart) / edge, (this.clipEnd - frame) / edge);
    }));
    this.written = from + last;
    yield [faded[0]!, faded[1] ?? faded[0]!];
  }

  /** 一次最多一秒，很長的靜音才不會一口氣占滿記憶體。 */
  private *fillSilence(until: number): Generator<Stereo> {
    while (this.written < until) {
      const length = Math.min(this.sampleRate, until - this.written);
      this.written += length;
      yield [new Float32Array(length), new Float32Array(length)];
    }
  }
}

/** 把長短不一的聲音重新切成固定長度，只有最後一塊可以比較短。 */
export class FixedBlocks {
  private block: Stereo;
  private filled = 0;

  constructor(private readonly size: number) {
    this.block = [new Float32Array(size), new Float32Array(size)];
  }

  *push([left, right]: Stereo): Generator<Stereo> {
    for (let from = 0; from < left.length;) {
      const count = Math.min(this.size - this.filled, left.length - from);
      this.block[0].set(left.subarray(from, from + count), this.filled);
      this.block[1].set(right.subarray(from, from + count), this.filled);
      this.filled += count;
      from += count;
      if (this.filled < this.size) return;
      yield this.block;
      this.block = [new Float32Array(this.size), new Float32Array(this.size)];
      this.filled = 0;
    }
  }

  *end(): Generator<Stereo> {
    if (this.filled > 0) yield [this.block[0].slice(0, this.filled), this.block[1].slice(0, this.filled)];
    this.filled = 0;
  }
}
