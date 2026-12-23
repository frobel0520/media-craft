/**
 * 去背模型只有 320 × 320，直接放大會有兩個問題：邊緣模糊，而且混到舊背景的顏色。
 * 1. 用照片本身的明暗修準邊緣（He 等人的 guided filter，在縮小的格子上計算係數）。
 * 2. 估計主體與背景各自的顏色，把邊緣混到的背景色換掉（Forte 的 blur fusion）。
 */

/** 計算係數用的格子，長邊的格數。 */
const GRID_SIDE = 512;
const RADIUS = 5;
/** 明暗變化小於這個程度時不當成邊緣。 */
const EPSILON = 0.0004;

interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** 每一格換成周圍 (2r + 1)² 的平均，邊界外不計。 */
export function boxMean(values: Float32Array, width: number, height: number, radius: number): Float32Array {
  const across = new Float32Array(values.length);
  const output = new Float32Array(values.length);
  const pass = (from: Float32Array, to: Float32Array, lines: number, length: number, step: number, stride: number) => {
    for (let line = 0; line < lines; line++) {
      const start = line * stride;
      let sum = 0;
      let count = 0;
      for (let at = 0; at < Math.min(radius, length); at++, count++) sum += from[start + at * step];
      for (let at = 0; at < length; at++) {
        if (at + radius < length) { sum += from[start + (at + radius) * step]; count++; }
        if (at - radius > 0) { sum -= from[start + (at - radius - 1) * step]; count--; }
        to[start + at * step] = sum / count;
      }
    }
  };
  pass(values, across, height, width, 1, width);
  pass(across, output, width, height, width, 1);
  return output;
}

/** 放大時取相鄰四格的加權平均。 */
class Sampler {
  private readonly scaleX: number;
  private readonly scaleY: number;
  private at = [0, 0, 0, 0];
  private weight = [0, 0, 0, 0];

  constructor(private readonly gridWidth: number, private readonly gridHeight: number, width: number, height: number) {
    this.scaleX = gridWidth / width;
    this.scaleY = gridHeight / height;
  }

  move(x: number, y: number) {
    const gx = Math.max(0, Math.min(this.gridWidth - 1, (x + 0.5) * this.scaleX - 0.5));
    const gy = Math.max(0, Math.min(this.gridHeight - 1, (y + 0.5) * this.scaleY - 0.5));
    const left = Math.floor(gx);
    const top = Math.floor(gy);
    const right = Math.min(left + 1, this.gridWidth - 1);
    const bottom = Math.min(top + 1, this.gridHeight - 1);
    const fx = gx - left;
    const fy = gy - top;
    this.at = [top * this.gridWidth + left, top * this.gridWidth + right, bottom * this.gridWidth + left, bottom * this.gridWidth + right];
    this.weight = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
  }

  read(values: ArrayLike<number>): number {
    const { at, weight } = this;
    return values[at[0]] * weight[0] + values[at[1]] * weight[1] + values[at[2]] * weight[2] + values[at[3]] * weight[3];
  }
}

const luminance = (data: Uint8ClampedArray, at: number) => (0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2]) / 255;

/**
 * `coarse` 是模型輸出的遮罩（0–255）。回傳照片大小的遮罩，並直接修改 `photo` 邊緣的顏色；
 * 完全是背景的地方保留原色，使用者用筆刷補回時才會是照片原本的樣子。
 */
export function refineCutout(photo: Pixels, coarse: Uint8ClampedArray, coarseSide: number): Uint8ClampedArray<ArrayBuffer> {
  const { data, width, height } = photo;
  const shrink = Math.min(1, GRID_SIDE / Math.max(width, height));
  const gridWidth = Math.max(1, Math.round(width * shrink));
  const gridHeight = Math.max(1, Math.round(height * shrink));
  const size = gridWidth * gridHeight;
  const mean = (values: Float32Array) => boxMean(values, gridWidth, gridHeight, RADIUS);
  const product = (a: Float32Array, b: Float32Array) => a.map((value, index) => value * b[index]);

  /** 照片縮到格子大小，每格取平均。 */
  const channels = [0, 1, 2].map(() => new Float32Array(size));
  const counts = new Float32Array(size);
  for (let y = 0; y < height; y++) {
    const row = Math.min(gridHeight - 1, Math.floor((y * gridHeight) / height)) * gridWidth;
    for (let x = 0; x < width; x++) {
      const cell = row + Math.min(gridWidth - 1, Math.floor((x * gridWidth) / width));
      const at = (y * width + x) * 4;
      counts[cell]++;
      for (let channel = 0; channel < 3; channel++) channels[channel][cell] += data[at + channel] / 255;
    }
  }
  for (const channel of channels) for (let cell = 0; cell < size; cell++) channel[cell] /= counts[cell];

  const guide = channels[0].map((red, cell) => 0.299 * red + 0.587 * channels[1][cell] + 0.114 * channels[2][cell]);
  const mask = new Float32Array(size);
  const fromCoarse = new Sampler(coarseSide, coarseSide, gridWidth, gridHeight);
  for (let y = 0, cell = 0; y < gridHeight; y++) {
    for (let x = 0; x < gridWidth; x++, cell++) {
      fromCoarse.move(x, y);
      mask[cell] = fromCoarse.read(coarse) / 255;
    }
  }

  const meanGuide = mean(guide);
  const meanMask = mean(mask);
  const meanBoth = mean(product(guide, mask));
  const meanSquare = mean(product(guide, guide));
  const slope = meanBoth.map((both, cell) => (both - meanGuide[cell] * meanMask[cell]) / (meanSquare[cell] - meanGuide[cell] ** 2 + EPSILON));
  const offset = meanMask.map((value, cell) => value - slope[cell] * meanGuide[cell]);
  const smoothSlope = mean(slope);
  const smoothOffset = mean(offset);

  const alpha = new Uint8ClampedArray(width * height);
  const grid = new Sampler(gridWidth, gridHeight, width, height);
  for (let y = 0, pixel = 0; y < height; y++) {
    for (let x = 0; x < width; x++, pixel++) {
      grid.move(x, y);
      const value = grid.read(smoothSlope) * luminance(data, pixel * 4) + grid.read(smoothOffset);
      // 拉開兩端：背景的紋理不留淡淡的痕跡，主體裡面完全不透明。
      alpha[pixel] = 255 * (value - 0.22) / 0.62;
    }
  }

  // 邊緣附近主體與背景各自的平均顏色。
  const inside = new Float32Array(size);
  for (let y = 0, cell = 0; y < gridHeight; y++) {
    const row = Math.min(height - 1, Math.floor(((y + 0.5) * height) / gridHeight)) * width;
    for (let x = 0; x < gridWidth; x++, cell++) inside[cell] = alpha[row + Math.min(width - 1, Math.floor(((x + 0.5) * width) / gridWidth))] / 255;
  }
  const outside = inside.map((value) => 1 - value);
  const near = (weight: Float32Array) => {
    const total = mean(weight);
    return channels.map((channel) => mean(product(channel, weight)).map((sum, cell) => (total[cell] > 0.001 ? sum / total[cell] : channel[cell])));
  };
  const subject = near(inside);
  const backdrop = near(outside);
  for (let y = 0, pixel = 0; y < height; y++) {
    for (let x = 0; x < width; x++, pixel++) {
      const share = alpha[pixel] / 255;
      if (share === 0 || share === 1) continue;
      grid.move(x, y);
      for (let channel = 0; channel < 3; channel++) {
        const at = pixel * 4 + channel;
        const own = grid.read(subject[channel]);
        const mixed = share * own + (1 - share) * grid.read(backdrop[channel]);
        data[at] = 255 * (own + share * (data[at] / 255 - mixed));
      }
    }
  }
  return alpha;
}
