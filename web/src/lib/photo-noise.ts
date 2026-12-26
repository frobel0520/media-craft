import type { Context2D } from './adjust-color';

/**
 * 照片去雜訊。切成互相重疊的 8×8 小塊，換成頻率（DCT）之後，和雜訊差不多大的頻率拿掉，再疊回來平均。
 * 雜訊有多大是從照片裡平坦的地方量出來的，亮暗、顏色、粗細都分開量。
 */
const SIZE = 8;
const STEP = 4;
const FREQUENCIES = SIZE * SIZE;
const CHANNELS = 3;
/** 亮度分成幾段，各有各的雜訊大小；暗的地方通常比較大。 */
const SHADES = 32;
const TABLE = CHANNELS * FREQUENCIES;
/** 原尺寸、一半、四分之一各做一次，成片的色斑才清得掉。 */
const LEVELS = 3;
/** 補在四周的寬度；最小的那一層也要湊得滿一塊。 */
const PAD = 32;
/** 分段處理時，上下要多看幾列結果才會和整張一起算相同。 */
export const DENOISE_MARGIN = 48;
/** 色斑比顆粒礙眼，而且顏色本來就比較平滑，可以清得多一點。 */
const COLOR_STRENGTH = 1.4;

const [C1, C2, C3, C5, C6, C7] = [1, 2, 3, 5, 6, 7].map((k) => Math.cos((k * Math.PI) / 16) / 2) as [number, number, number, number, number, number];
const C4 = Math.SQRT1_2 / 2;
const [THIRD, HALF, SIXTH] = [Math.sqrt(1 / 3), Math.SQRT1_2, Math.sqrt(1 / 6)];

/** 每一塊靠中間的地方比較準，疊起來時份量多一點，才看不出格子。 */
const WINDOW = Float32Array.from({ length: SIZE }, (_, i) => Math.sin(((i + 1) * Math.PI) / (SIZE + 1)));

/** 亮度和兩個色差；三個互相垂直，雜訊的大小不會變。 */
interface Planes { channels: Float32Array[]; width: number; height: number }

/** 雜訊的變異數，依亮度、顏色、頻率排列。 */
export type Noise = Float32Array;

/** `count` 組各 8 個值換成頻率。同一組的值相隔 `apart`，下一組在 `next` 之後。 */
function toFrequencies(from: Float32Array, start: number, apart: number, next: number, to: Float32Array, put: number, putApart: number, putNext: number, count: number): void {
  for (let i = 0; i < count; i++, start += next, put += putNext) {
    const [a, b] = [start, start + 7 * apart];
    const v0 = from[a]!, v1 = from[a + apart]!, v2 = from[a + 2 * apart]!, v3 = from[a + 3 * apart]!;
    const v7 = from[b]!, v6 = from[b - apart]!, v5 = from[b - 2 * apart]!, v4 = from[b - 3 * apart]!;
    const s0 = v0 + v7, s1 = v1 + v6, s2 = v2 + v5, s3 = v3 + v4;
    const d0 = v0 - v7, d1 = v1 - v6, d2 = v2 - v5, d3 = v3 - v4;
    const e0 = s0 + s3, e1 = s1 + s2, e2 = s0 - s3, e3 = s1 - s2;
    to[put] = (e0 + e1) * C4;
    to[put + putApart] = d0 * C1 + d1 * C3 + d2 * C5 + d3 * C7;
    to[put + 2 * putApart] = e2 * C2 + e3 * C6;
    to[put + 3 * putApart] = d0 * C3 - d1 * C7 - d2 * C1 - d3 * C5;
    to[put + 4 * putApart] = (e0 - e1) * C4;
    to[put + 5 * putApart] = d0 * C5 - d1 * C1 + d2 * C7 + d3 * C3;
    to[put + 6 * putApart] = e2 * C6 - e3 * C2;
    to[put + 7 * putApart] = d0 * C7 - d1 * C5 + d2 * C3 - d3 * C1;
  }
}

/** 換回來，乘上份量之後加到 `to`。 */
function addValues(from: Float32Array, start: number, apart: number, next: number, to: Float32Array, put: number, putApart: number, putNext: number, count: number, share: number): void {
  const [w0, w1, w2, w3] = [WINDOW[0]! * share, WINDOW[1]! * share, WINDOW[2]! * share, WINDOW[3]! * share];
  for (let i = 0; i < count; i++, start += next, put += putNext) {
    const x0 = from[start]! * C4, x1 = from[start + apart]!, x2 = from[start + 2 * apart]!, x3 = from[start + 3 * apart]!;
    const x4 = from[start + 4 * apart]! * C4, x5 = from[start + 5 * apart]!, x6 = from[start + 6 * apart]!, x7 = from[start + 7 * apart]!;
    const p = x0 + x4, q = x0 - x4, r = x2 * C2 + x6 * C6, s = x2 * C6 - x6 * C2;
    const o0 = x1 * C1 + x3 * C3 + x5 * C5 + x7 * C7, o1 = x1 * C3 - x3 * C7 - x5 * C1 - x7 * C5;
    const o2 = x1 * C5 - x3 * C1 + x5 * C7 + x7 * C3, o3 = x1 * C7 - x3 * C5 + x5 * C3 - x7 * C1;
    const end = put + 7 * putApart;
    to[put]! += (p + r + o0) * w0;
    to[put + putApart]! += (q + s + o1) * w1;
    to[put + 2 * putApart]! += (q - s + o2) * w2;
    to[put + 3 * putApart]! += (p - r + o3) * w3;
    to[end - 3 * putApart]! += (p - r - o3) * w3;
    to[end - 2 * putApart]! += (q - s - o2) * w2;
    to[end - putApart]! += (q + s - o1) * w1;
    to[end]! += (p + r - o0) * w0;
  }
}

/** 超出邊緣的地方像照鏡子一樣翻回來。 */
const mirror = (at: number, size: number) => Math.min(size - 1, Math.max(0, at < 0 ? -at : at >= size ? 2 * size - 2 - at : at));

function toPlanes({ data, width, height }: Pick<ImageData, 'data' | 'width' | 'height'>, left: number, top: number, right: number, bottom: number): Planes {
  const [wide, tall] = [left + width + right, top + height + bottom];
  const [light, warm, tint] = [0, 1, 2].map(() => new Float32Array(wide * tall)) as [Float32Array, Float32Array, Float32Array];
  const columns = Int32Array.from({ length: wide }, (_, x) => mirror(x - left, width) * 4);
  for (let y = 0, put = 0; y < tall; y++) {
    const row = mirror(y - top, height) * width * 4;
    for (let x = 0; x < wide; x++, put++) {
      const at = row + columns[x]!;
      const red = data[at]!, green = data[at + 1]!, blue = data[at + 2]!;
      light[put] = (red + green + blue) * THIRD;
      warm[put] = (red - blue) * HALF;
      tint[put] = (red - 2 * green + blue) * SIXTH;
    }
  }
  return { channels: [light, warm, tint], width: wide, height: tall };
}

/** 四點平均成一點。 */
function halve(channel: Float32Array, width: number, height: number): Float32Array {
  const [wide, tall] = [width >> 1, height >> 1];
  const small = new Float32Array(wide * tall);
  for (let y = 0, put = 0; y < tall; y++) {
    for (let x = 0, at = y * 2 * width; x < wide; x++, at += 2, put++) {
      small[put] = (channel[at]! + channel[at + 1]! + channel[at + width]! + channel[at + width + 1]!) / 4;
    }
  }
  return small;
}

/** 平順地放大一倍，再加上去。 */
function addDoubled(channel: Float32Array, width: number, height: number, small: Float32Array): void {
  const [wide, tall] = [width >> 1, height >> 1];
  const nearby = (at: number, size: number) => Math.min(size - 1, Math.max(0, (at >> 1) + (at & 1 ? 1 : -1)));
  for (let y = 0, put = 0; y < height; y++) {
    const [near, far] = [(y >> 1) * wide, nearby(y, tall) * wide];
    for (let x = 0; x < width; x++, put++) {
      const [close, away] = [x >> 1, nearby(x, wide)];
      channel[put]! += (9 * small[near + close]! + 3 * (small[near + away]! + small[far + close]!) + small[far + away]!) / 16;
    }
  }
}

const shadeOf = (first: number) => Math.min(SHADES - 1, Math.max(0, Math.floor(((first * THIRD) / SIZE) * (SHADES / 256))));

function cleanLevel({ channels, width, height }: Planes, noise: Noise, strength: number): Float32Array[] {
  const limits = noise.map((power, i) => power * (strength * (i % TABLE < FREQUENCIES ? 1 : COLOR_STRENGTH)) ** 2);
  const rows = channels.map(() => new Float32Array(SIZE * width));
  const sums = channels.map(() => new Float32Array(SIZE * width));
  const shares = channels.map(() => new Float32Array(width));
  /** 正在疊的 8 列；前面 `STEP` 列疊完就寫出去，整體往上移。 */
  const [piles, weights] = [channels.map(() => new Float32Array(SIZE * width)), channels.map(() => new Float32Array(SIZE * width))];
  const block = new Float32Array(FREQUENCIES);
  const result = channels.map((channel) => channel.slice());
  for (let y = 0; y + SIZE <= height; y += STEP) {
    channels.forEach((channel, c) => {
      toFrequencies(channel, y * width, width, 1, rows[c]!, 0, width, 1, width);
      sums[c]!.fill(0);
      shares[c]!.fill(0);
    });
    for (let x = 0; x + SIZE <= width; x += STEP) {
      let table = 0;
      for (let c = 0; c < CHANNELS; c++) {
        toFrequencies(rows[c]!, x, 1, width, block, 0, 1, SIZE, SIZE);
        if (!c) table = shadeOf(block[0]!) * TABLE;
        const base = table + c * FREQUENCIES;
        let kept = 1;
        for (let f = 1; f < FREQUENCIES; f++) {
          const value = block[f]!;
          const power = value * value;
          const keep = Math.max(0, 1 - limits[base + f]! / (power + 1e-9));
          block[f] = value * keep;
          kept += keep * keep;
        }
        // 留下的頻率越少，這一塊越平，也就越可信。
        addValues(block, 0, 1, SIZE, sums[c]!, x, 1, width, SIZE, 1 / kept);
        const share = shares[c]!;
        for (let i = 0; i < SIZE; i++) share[x + i]! += WINDOW[i]! / kept;
      }
    }
    for (let c = 0; c < CHANNELS; c++) {
      const [pile, weight, share, out] = [piles[c]!, weights[c]!, shares[c]!, result[c]!];
      addValues(sums[c]!, 0, width, 1, pile, 0, width, 1, width, 1);
      for (let r = 0, at = 0; r < SIZE; r++) for (let x = 0; x < width; x++, at++) weight[at]! += share[x]! * WINDOW[r]!;
      const done = (y + STEP + SIZE <= height ? STEP : SIZE) * width;
      for (let at = 0, put = y * width; at < done; at++, put++) if (weight[at]) out[put] = pile[at]! / weight[at]!;
      for (const list of [pile, weight]) { list.copyWithin(0, STEP * width); list.fill(0, (SIZE - STEP) * width); }
    }
  }
  return result;
}

/** 縮小一半之後的雜訊：頻率減半，四點平均後變異數剩四分之一。 */
function halfNoise(noise: Noise): Noise {
  const small = new Float32Array(noise.length);
  for (let base = 0; base < noise.length; base += FREQUENCIES) {
    // 整塊的平均量不到雜訊，用最低的頻率代替。
    const at = (v: number, u: number) => noise[base + (v || u ? v * SIZE + u : 1)]!;
    for (let v = 0; v < SIZE; v++) for (let u = 0; u < SIZE; u++) {
      const [top, bottom, left, right] = [v >> 1, (v + 1) >> 1, u >> 1, (u + 1) >> 1];
      const nearby = (at(top, left) + at(top, right) + at(bottom, left) + at(bottom, right)) / 4;
      small[base + v * SIZE + u] = (nearby / 4) * (Math.cos((u * Math.PI) / 32) * Math.cos((v * Math.PI) / 32)) ** 2;
    }
  }
  return small;
}

function cleanPlanes(planes: Planes, noise: Noise, strength: number, levels = LEVELS): Float32Array[] {
  const { channels, width, height } = planes;
  const fine = cleanLevel(planes, noise, strength);
  if (levels === 1) return fine;
  // 比 8 px 還大的色斑，縮小之後再清一次，把差補回來。
  const small = { channels: channels.map((channel) => halve(channel, width, height)), width: width >> 1, height: height >> 1 };
  cleanPlanes(small, halfNoise(noise), strength, levels - 1).forEach((coarse, c) => {
    const now = halve(fine[c]!, width, height);
    for (let at = 0; at < now.length; at++) now[at] = coarse[at]! - now[at]!;
    addDoubled(fine[c]!, width, height, now);
  });
  return fine;
}

/** 清掉雜訊。`strength` 是雜訊的幾倍以下要拿掉；`top` 是這段像素在整張圖片的第幾列。 */
export function denoisePixels(image: ImageData, noise: Noise, strength: number, top: number): void {
  const { data, width, height } = image;
  // 小塊的位置要對齊整張圖片，分段的接縫才看不出來。
  const above = PAD + (top % PAD);
  const fill = (size: number) => PAD + ((PAD - (size % PAD)) % PAD);
  const [light, warm, tint] = cleanPlanes(toPlanes(image, PAD, above, fill(width), fill(above + height)), noise, strength) as [Float32Array, Float32Array, Float32Array];
  const wide = PAD + width + fill(width);
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0, from = (above + y) * wide + PAD; x < width; x++, from++, at += 4) {
      const [shade, orange, purple] = [light[from]! * THIRD, warm[from]! * HALF, tint[from]! * SIXTH];
      data[at] = shade + orange + purple;
      data[at + 1] = shade - 2 * purple;
      data[at + 2] = shade - orange + purple;
    }
  }
}

/** 取樣的大小與數量。 */
const [TILE, TILES] = [64, 240];
/** JPEG 也是 8×8 一格，要錯開才量得到，不然很多頻率剛好是 0。 */
const [SHIFT_X, SHIFT_Y] = [3, 5];
/** 依亮度分成幾組來量，每組取最平的這個比例。 */
const [GROUPS, FLAT] = [6, 0.12];
/** 常態分布的平方，中位數是變異數的這個倍數。 */
const MEDIAN = 0.4549;

interface Block { first: number; around: number; powers: Float32Array }

/** 一塊樣本裡每個小格的頻率，以及周圍有多平。 */
function sampleBlocks(tile: Planes): Block[] {
  const [columns, rows] = [Math.floor((tile.width - SHIFT_X) / SIZE), Math.floor((tile.height - SHIFT_Y) / SIZE)];
  const temp = new Float32Array(FREQUENCIES);
  const blocks = Array.from({ length: columns * rows }, (_, i) => {
    const powers = new Float32Array(TABLE);
    const start = (Math.floor(i / columns) * SIZE + SHIFT_Y) * tile.width + (i % columns) * SIZE + SHIFT_X;
    tile.channels.forEach((channel, c) => {
      toFrequencies(channel, start, tile.width, 1, temp, 0, SIZE, 1, SIZE);
      toFrequencies(temp, 0, 1, SIZE, powers, c * FREQUENCIES, 1, SIZE, SIZE);
    });
    const first = powers[0]!;
    let detail = 0;
    for (let f = 0; f < TABLE; f++) {
      powers[f] = powers[f]! ** 2;
      if (f && f < FREQUENCIES) detail += powers[f]!;
    }
    return { first, detail, powers };
  });
  // 旁邊的格子和這一格的雜訊沒有關係，用它們來挑，才不會只挑到雜訊剛好小的。
  const around = [-columns - 1, -columns, -columns + 1, -1, 1, columns - 1, columns, columns + 1];
  return blocks.flatMap(({ first, powers }, i) => {
    const [x, y] = [i % columns, Math.floor(i / columns)];
    const bright = (first * THIRD) / SIZE;
    // 全黑或全白的地方雜訊被切掉了，量不準。
    if (!x || !y || x === columns - 1 || y === rows - 1 || bright < 2 || bright > 253) return [];
    return [{ first, powers, around: Math.max(...around.map((step) => blocks[i + step]!.detail)) }];
  });
}

/** 量一張圖片的雜訊。太小的圖片量不到，當成沒有雜訊。 */
export function measureNoise(ctx: Context2D): Noise {
  const noise = new Float32Array(SHADES * TABLE);
  const { width, height } = ctx.canvas;
  const across = Math.min(Math.floor(width / TILE), Math.max(1, Math.round(Math.sqrt((TILES * width) / height))));
  const down = Math.min(Math.floor(height / TILE), Math.max(1, Math.round(TILES / Math.max(1, across))));
  const blocks: Block[] = [];
  const place = (i: number, count: number, size: number) => (Math.floor(((i + 0.5) * size) / count / SIZE) * SIZE) - TILE / 2;
  for (let row = 0; row < down; row++) {
    const y = Math.max(0, place(row, down, height));
    const strip = ctx.getImageData(0, y, width, TILE);
    for (let column = 0; column < across; column++) {
      const x = Math.max(0, place(column, across, width));
      const tile = { data: new Uint8ClampedArray(TILE * TILE * 4), width: TILE, height: TILE };
      for (let line = 0; line < TILE; line++) tile.data.set(strip.data.subarray((line * width + x) * 4, (line * width + x + TILE) * 4), line * TILE * 4);
      blocks.push(...sampleBlocks(toPlanes(tile, 0, 0, 0, 0)));
    }
  }
  const size = Math.floor(blocks.length / GROUPS);
  if (size < 20) return noise;
  blocks.sort((a, b) => a.first - b.first);
  const groups = Array.from({ length: GROUPS }, (_, g) => {
    const flat = blocks.slice(g * size, (g + 1) * size).sort((a, b) => a.around - b.around).slice(0, Math.max(20, Math.floor(size * FLAT)));
    const powers = new Float32Array(TABLE);
    const values = new Float32Array(flat.length * 2);
    for (let f = 0; f < TABLE; f++) {
      // 橫的和直的頻率雜訊差不多，合起來量比較穩。
      const [v, u] = [(f >> 3) & 7, f & 7];
      const turned = f - v * SIZE - u + u * SIZE + v;
      flat.forEach((block, i) => { values[i * 2] = block.powers[f]!; values[i * 2 + 1] = block.powers[turned]!; });
      values.sort();
      powers[f] = values[flat.length]! / MEDIAN;
    }
    return { middle: (flat.reduce((sum, { first }) => sum + first, 0) / flat.length) * (THIRD / SIZE), powers };
  });
  for (let shade = 0; shade < SHADES; shade++) {
    const bright = ((shade + 0.5) * 256) / SHADES;
    const after = groups.findIndex(({ middle }) => middle >= bright);
    const [low, high] = after < 0 ? [groups.at(-1)!, groups.at(-1)!] : [groups[Math.max(0, after - 1)]!, groups[after]!];
    const mix = high.middle > low.middle ? (bright - low.middle) / (high.middle - low.middle) : 0;
    for (let f = 0; f < TABLE; f++) noise[shade * TABLE + f] = low.powers[f]! * (1 - mix) + high.powers[f]! * mix;
  }
  return noise;
}

/** 設定的 0 到 100 換成雜訊的倍數；50 和乾淨的原圖最接近。 */
export const strengthOf = (denoise: number): number => denoise * 0.03;

/** 看得出來的雜訊有多大：中間亮度、最細的頻率的標準差。 */
export function noiseLevel(noise: Noise): number {
  const start = (SHADES / 4) * TABLE;
  let sum = 0;
  for (let shade = 0; shade < SHADES / 2; shade++) for (let f = FREQUENCIES / 2; f < FREQUENCIES; f++) sum += noise[start + shade * TABLE + f]!;
  return Math.sqrt(sum / ((SHADES / 2) * (FREQUENCIES / 2)));
}

/** 只算其中一塊，結果和整張一起算相同。 */
export function denoiseArea(ctx: Context2D, noise: Noise, denoise: number, { x, y, width, height }: { x: number; y: number; width: number; height: number }): ImageData {
  // 左邊也要對齊整張圖片的小塊。
  const [left, top] = [Math.floor(Math.max(0, x - DENOISE_MARGIN) / PAD) * PAD, Math.max(0, y - DENOISE_MARGIN)];
  const [right, bottom] = [Math.min(ctx.canvas.width, x + width + DENOISE_MARGIN), Math.min(ctx.canvas.height, y + height + DENOISE_MARGIN)];
  const area = ctx.getImageData(left, top, right - left, bottom - top);
  if (denoise) denoisePixels(area, noise, strengthOf(denoise), top);
  const part = new ImageData(width, height);
  for (let row = 0; row < height; row++) {
    const from = ((y - top + row) * area.width + x - left) * 4;
    part.data.set(area.data.subarray(from, from + width * 4), row * width * 4);
  }
  return part;
}
