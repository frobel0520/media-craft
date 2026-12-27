/** 二階濾波器的係數。 */
export type Biquad = readonly [b0: number, b1: number, b2: number, a1: number, a2: number];

/** 只留下 `hz` 以上（highpass）或以下（lowpass）的聲音。公式和瀏覽器的 `BiquadFilterNode` 相同。 */
export function passFilter(type: 'highpass' | 'lowpass', hz: number, sampleRate: number, width = Math.SQRT1_2): Biquad {
  const turn = Math.PI * Math.min(0.98, (hz * 2) / sampleRate);
  const [cos, alpha] = [Math.cos(turn), Math.sin(turn) / (2 * width)];
  const side = type === 'lowpass' ? 1 : -1;
  const edge = (1 - side * cos) / (2 * (1 + alpha));
  return [edge, 2 * side * edge, edge, (-2 * cos) / (1 + alpha), (1 - alpha) / (1 + alpha)];
}

/** 前後串在一起的濾波器；一段一段放進去，中間不會有接縫。 */
export class Biquads {
  /** 每個聲道、每個濾波器記住前面的兩個值。 */
  private readonly memory: Float64Array[];

  constructor(private readonly filters: readonly Biquad[], channels: number) {
    this.memory = Array.from({ length: channels }, () => new Float64Array(filters.length * 2));
  }

  run(planes: readonly Float32Array[], gain = 1): Float32Array<ArrayBuffer>[] {
    return planes.map((plane, channel) => {
      const memory = this.memory[channel]!;
      const result = Float64Array.from(plane);
      this.filters.forEach(([b0, b1, b2, a1, a2], index) => {
        let [one, two] = [memory[index * 2]!, memory[index * 2 + 1]!];
        for (let at = 0; at < result.length; at++) {
          const value = result[at]!;
          const next = b0 * value + one;
          one = b1 * value - a1 * next + two;
          two = b2 * value - a2 * next;
          result[at] = next;
        }
        memory[index * 2] = one;
        memory[index * 2 + 1] = two;
      });
      return Float32Array.from(result, (value) => value * gain);
    });
  }
}
