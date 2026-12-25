/** 長度是 2 的次方的快速傅立葉轉換，直接改寫傳進來的實部與虛部。 */
export class Fft {
  private readonly order: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(readonly size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) throw new Error('FFT size must be a power of two');
    const bits = Math.log2(size);
    this.order = Uint32Array.from({ length: size }, (_, index) => {
      let reversed = 0;
      for (let bit = 0; bit < bits; bit++) reversed |= ((index >> bit) & 1) << (bits - 1 - bit);
      return reversed;
    });
    this.cos = Float64Array.from({ length: size / 2 }, (_, index) => Math.cos((2 * Math.PI * index) / size));
    this.sin = Float64Array.from({ length: size / 2 }, (_, index) => Math.sin((2 * Math.PI * index) / size));
  }

  forward(re: Float64Array, im: Float64Array): void {
    this.run(re, im);
  }

  /** 還原，結果已經除以長度。 */
  inverse(re: Float64Array, im: Float64Array): void {
    // 實部與虛部對調就是反向轉換。
    this.run(im, re);
    for (let index = 0; index < this.size; index++) {
      re[index]! /= this.size;
      im[index]! /= this.size;
    }
  }

  private run(re: Float64Array, im: Float64Array): void {
    const { size, order, cos, sin } = this;
    for (let index = 0; index < size; index++) {
      const other = order[index]!;
      if (other <= index) continue;
      const [a, b] = [re[index]!, im[index]!];
      re[index] = re[other]!;
      im[index] = im[other]!;
      re[other] = a;
      im[other] = b;
    }
    for (let half = 1; half < size; half *= 2) {
      const stride = size / (half * 2);
      for (let start = 0; start < size; start += half * 2) {
        for (let index = 0; index < half; index++) {
          const c = cos[index * stride]!;
          const s = sin[index * stride]!;
          const low = start + index;
          const high = low + half;
          const x = re[high]! * c + im[high]! * s;
          const y = im[high]! * c - re[high]! * s;
          re[high] = re[low]! - x;
          im[high] = im[low]! - y;
          re[low]! += x;
          im[low]! += y;
        }
      }
    }
  }
}
