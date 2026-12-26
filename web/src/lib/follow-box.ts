import type { Box, Size } from './crop-box';

/** 把畫面的一塊縮放成指定的大小，RGBA；超出畫面的地方是透明的。 */
export type PatchReader = (area: Box, width: number, height: number) => Uint8ClampedArray;

/** 方框分成大約幾格來描述，每格 2 × 2 個像素。 */
const CELLS = 14 * 14;
const MIN_CELLS = 6;
/** 每格記八個邊緣方向、亮度與兩個色差。 */
const DIRECTIONS = 8;
const CHANNELS = DIRECTIONS + 3;
/** 方框再切成 3 × 3 塊分開比，只看最像的六塊：被東西遮住一部分時還認得出來。 */
const SPLIT = 3;
const BLOCKS = SPLIT * SPLIT;
const BEST_BLOCKS = 6;
/** 往四周找多遠，單位是方框的大小；跟丟時找遠一點，而且越久找越遠，因為東西可能從另一頭出來。 */
const NEAR = 0.8;
const FAR = 1.5;
const FARTHER = 0.06;
const FARTHEST = 3;
/** 離預測的位置越遠越不可信，旁邊有很像的東西時才不會跳過去。這是找到最邊邊時扣的分數。 */
const FAR_COST = 0.064;
const MISSING_FAR_COST = 0.12;
/** 像不像：1 是一模一樣，0 是無關。低於 `LOST` 當作跟丟；跟丟之後要更像才算找回來，才不會認錯。 */
const LOST = 0.25;
const BACK = 0.35;
/** 還要比旁邊最像的地方好這麼多。東西不見了的時候，到處都差不多像；背景的花紋很規律時，光看分數分不出來。 */
const LEAD = 0.06;
const BACK_LEAD = 0.12;
/** 這麼像的那幾塊才拿來更新樣本，擋在前面的東西才不會被學進去。 */
const SURE = 0.55;
const LEARN = 0.05;
/** 上一格的樣子占多少；其他是一開始與最近的樣子各半。 */
const PREVIOUS = 0.4;
const SCALE_STEP = 1.04;
/** 看不到的期間可能靠近或走遠了，所以輪流用這幾種大小找。 */
const SIZES = [1, 1.15, 1 / 1.15, 1.32];
/** 讀進來的畫面比描述用的細幾倍，之後放大縮小才不必再讀一次。 */
const DETAIL = 2;

interface Picture { data: Uint8ClampedArray; width: number; height: number; area: Box }
/** 一塊畫面的描述，每格連著放 `CHANNELS` 個數字。 */
interface Field { columns: number; rows: number; values: Float32Array }
/** 要找的樣子：每一塊去掉平均、長度是 1。 */
type Pattern = Float32Array;

/** 中心不變，放大或縮小。 */
function scaled({ x, y, width, height }: Box, scale: number): Box {
  return { x: x + width * (1 - scale) / 2, y: y + height * (1 - scale) / 2, width: width * scale, height: height * scale };
}

/** 從讀好的畫面取出一塊，縮小時取平均。 */
function resample({ data, width, height, area }: Picture, wanted: Box, columns: number, rows: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(columns * rows * 4);
  const [scaleX, scaleY] = [width / area.width, height / area.height];
  const [stepX, stepY] = [wanted.width / columns * scaleX, wanted.height / rows * scaleY];
  const [left, top] = [(wanted.x - area.x) * scaleX, (wanted.y - area.y) * scaleY];
  const times = Math.max(1, Math.min(4, Math.round(Math.max(stepX, stepY))));
  for (let y = 0, to = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++, to += 4) {
      let [r, g, b, count] = [0, 0, 0, 0];
      for (let j = 0; j < times; j++) {
        const fromY = top + (y + (j + 0.5) / times) * stepY - 0.5;
        const y0 = Math.max(0, Math.min(height - 1, Math.floor(fromY)));
        const y1 = Math.min(height - 1, y0 + 1);
        const partY = Math.max(0, Math.min(1, fromY - y0));
        for (let i = 0; i < times; i++) {
          const fromX = left + (x + (i + 0.5) / times) * stepX - 0.5;
          const x0 = Math.max(0, Math.min(width - 1, Math.floor(fromX)));
          const x1 = Math.min(width - 1, x0 + 1);
          const partX = Math.max(0, Math.min(1, fromX - x0));
          const [p, q, s, t] = [(y0 * width + x0) * 4, (y0 * width + x1) * 4, (y1 * width + x0) * 4, (y1 * width + x1) * 4];
          if (data[p + 3]! < 128 || data[t + 3]! < 128) continue;
          const [a, c, d, e] = [(1 - partX) * (1 - partY), partX * (1 - partY), (1 - partX) * partY, partX * partY];
          r += data[p]! * a + data[q]! * c + data[s]! * d + data[t]! * e;
          g += data[p + 1]! * a + data[q + 1]! * c + data[s + 1]! * d + data[t + 1]! * e;
          b += data[p + 2]! * a + data[q + 2]! * c + data[s + 2]! * d + data[t + 2]! * e;
          count++;
        }
      }
      if (!count) continue;
      pixels[to] = r / count;
      pixels[to + 1] = g / count;
      pixels[to + 2] = b / count;
      pixels[to + 3] = 255;
    }
  }
  return pixels;
}

/**
 * 每格有哪些方向的邊緣、多強，再除以周圍的平均強度，所以整體變亮變暗時描述幾乎不變。
 * 四周多讀兩個像素，邊上的格子才和中間的一樣準。
 */
function describe(picture: Picture, area: Box, columns: number, rows: number): Field {
  const [width, height] = [columns * 2 + 4, rows * 2 + 4];
  const [unitX, unitY] = [area.width / (columns * 2), area.height / (rows * 2)];
  const rgba = resample(picture, { x: area.x - 2 * unitX, y: area.y - 2 * unitY, width: width * unitX, height: height * unitY }, width, height);
  const luma = new Float32Array(width * height);
  for (let at = 0, from = 0; at < luma.length; at++, from += 4) {
    luma[at] = rgba[from + 3] ? 0.299 * rgba[from]! + 0.587 * rgba[from + 1]! + 0.114 * rgba[from + 2]! : 128;
  }
  const values = new Float32Array(columns * rows * CHANNELS);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = y * width + x;
      const [acrossX, acrossY] = [luma[at + 1]! - luma[at - 1]!, luma[at + width]! - luma[at - width]!];
      if (!acrossX && !acrossY) continue;
      const strength = Math.sqrt(acrossX * acrossX + acrossY * acrossY);
      let turn = Math.atan2(acrossY, acrossX) / Math.PI * DIRECTIONS;
      if (turn < 0) turn += DIRECTIONS;
      const whole = Math.floor(turn);
      const part = turn - whole;
      const [one, two] = [whole % DIRECTIONS, (whole + 1) % DIRECTIONS];
      // 分給最近的四格，移動不到一格時描述才會慢慢變。
      const [cellX, cellY] = [(x - 1.5) / 2 - 0.5, (y - 1.5) / 2 - 0.5];
      const [firstX, firstY] = [Math.floor(cellX), Math.floor(cellY)];
      for (let j = 0; j < 2; j++) {
        const row = firstY + j;
        if (row < 0 || row >= rows) continue;
        for (let i = 0; i < 2; i++) {
          const column = firstX + i;
          if (column < 0 || column >= columns) continue;
          const share = (i ? cellX - firstX : 1 - cellX + firstX) * (j ? cellY - firstY : 1 - cellY + firstY) * strength;
          const to = (row * columns + column) * CHANNELS;
          values[to + one]! += share * (1 - part);
          values[to + two]! += share * part;
        }
      }
    }
  }
  const energy = new Float32Array(columns * rows);
  for (let cell = 0; cell < energy.length; cell++) {
    for (let at = cell * CHANNELS, end = at + DIRECTIONS; at < end; at++) energy[cell]! += values[at]! * values[at]!;
  }
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      let [around, count] = [0, 0];
      for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y++) {
        for (let x = Math.max(0, column - 1); x <= Math.min(columns - 1, column + 1); x++, count++) around += energy[y * columns + x]!;
      }
      const scale = 1 / Math.sqrt(around / count + 60);
      const to = (row * columns + column) * CHANNELS;
      for (let at = to; at < to + DIRECTIONS; at++) values[at] = Math.min(0.6, values[at]! * scale);
      const pixel = ((row * 2 + 2) * width + column * 2 + 2) * 4;
      let [r, g, b] = [0, 0, 0];
      for (const from of [pixel, pixel + 4, pixel + width * 4, pixel + width * 4 + 4]) {
        r += rgba[from]! / 4;
        g += rgba[from + 1]! / 4;
        b += rgba[from + 2]! / 4;
      }
      const light = 0.299 * r + 0.587 * g + 0.114 * b;
      values[to + DIRECTIONS] = (light - 128) * 0.00375;
      values[to + DIRECTIONS + 1] = (b - light) * 0.0125;
      values[to + DIRECTIONS + 2] = (r - light) * 0.0125;
    }
  }
  return { columns, rows, values };
}

/** 兩邊與中間的分數連成拋物線，頂點離中間多遠。 */
function peakOffset(before: number, top: number, after: number): number {
  const bend = before - 2 * top + after;
  return bend < 0 ? Math.max(-0.5, Math.min(0.5, (before - after) / (2 * bend))) : 0;
}

/** 記住方框裡的樣子，在下一格的附近找最像的地方。只比對畫面，不辨識是誰或是什麼。 */
export class BoxFollower {
  private box: Box;
  private readonly columns: number;
  private readonly rows: number;
  /** 每一塊的範圍：從哪一欄到哪一欄、哪一列到哪一列。 */
  private readonly blocks: ReadonlyArray<readonly [number, number, number, number]>;
  /** 一開始的樣子不會變，才不會越跟越偏；`recent` 慢慢跟著改，轉頭時才跟得上。 */
  private readonly first: Pattern;
  private readonly memory: Float32Array;
  private recent: Pattern;
  private previous: Pattern;
  private speed = { x: 0, y: 0 };
  /** 連續幾格沒有看到。 */
  private missing = 0;
  /** 找回來之後還沒看清楚：位置可能偏了，不能拿上一格當依據，不然會一直偏下去。 */
  private unsettled = false;
  /** 比對時每一塊的分數，重複使用。 */
  private readonly scores = new Float64Array(BLOCKS);
  private readonly sums = new Float64Array(CHANNELS);

  constructor(read: PatchReader, box: Box, private readonly frame: Size) {
    this.box = box;
    const unit = Math.sqrt(CELLS / (box.width * box.height));
    this.columns = Math.max(MIN_CELLS, Math.round(box.width * unit));
    this.rows = Math.max(MIN_CELLS, Math.round(box.height * unit));
    const edges = (length: number) => Array.from({ length: SPLIT + 1 }, (_, index) => Math.round(index * length / SPLIT));
    const [across, down] = [edges(this.columns), edges(this.rows)];
    this.blocks = Array.from({ length: BLOCKS }, (_, index) => {
      const [column, row] = [index % SPLIT, Math.floor(index / SPLIT)];
      return [across[column]!, across[column + 1]!, down[row]!, down[row + 1]!] as const;
    });
    this.memory = describe(this.look(read, box, 0.2), box, this.columns, this.rows).values;
    this.first = this.recent = this.previous = this.patternOf(this.memory);
  }

  /** 看下一格。`found` 是 false 時沒有看到，方框停在原地附近。 */
  step(read: PatchReader): { box: Box; score: number; found: boolean } {
    const { columns, rows } = this;
    const box = scaled(this.box, this.missing ? SIZES[this.missing % SIZES.length]! : 1);
    const reach = this.missing ? Math.min(FARTHEST, FAR + FARTHER * this.missing) : NEAR;
    const [padX, padY] = [Math.round(columns * reach), Math.round(rows * reach)];
    const [unitX, unitY] = [box.width / columns, box.height / rows];
    const guess = { ...box, x: box.x + this.speed.x, y: box.y + this.speed.y };
    const picture = this.look(read, guess, reach + 0.1);
    const area = { x: guess.x - padX * unitX, y: guess.y - padY * unitY, width: (columns + 2 * padX) * unitX, height: (rows + 2 * padY) * unitY };
    const best = this.search(describe(picture, area, columns + 2 * padX, rows + 2 * padY), padX, padY);

    if (best.familiar < (this.missing ? BACK : LOST) || best.familiar - best.elsewhere < (this.missing ? BACK_LEAD : LEAD)) {
      this.missing++;
      this.unsettled = true;
      this.speed = { x: this.speed.x * 0.8, y: this.speed.y * 0.8 };
      this.box = this.inside({ ...this.box, x: this.box.x + guess.x - box.x, y: this.box.y + guess.y - box.y });
      return { box: this.box, score: best.familiar, found: false };
    }
    const at = { ...box, x: area.x + best.x * unitX, y: area.y + best.y * unitY };
    const { box: next, score } = this.resize(picture, at);
    const moved = { x: next.x + next.width / 2 - box.x - box.width / 2, y: next.y + next.height / 2 - box.y - box.height / 2 };
    this.speed = this.missing ? { x: 0, y: 0 } : { x: (this.speed.x + moved.x) / 2, y: (this.speed.y + moved.y) / 2 };
    this.missing = 0;
    if (score > SURE) this.unsettled = false;
    this.box = next;
    this.previous = this.patternOf(describe(picture, next, columns, rows).values);
    return { box: next, score, found: true };
  }

  /** 讀方框與四周 `reach` 倍的畫面。 */
  private look(read: PatchReader, { x, y, width, height }: Box, reach: number): Picture {
    const area = { x: x - width * reach, y: y - height * reach, width: width * (1 + 2 * reach), height: height * (1 + 2 * reach) };
    // 方框本來就很小時不必放大。
    const size = (cells: number, length: number) => Math.max(8, Math.round(Math.min(cells * 2 * DETAIL * (1 + 2 * reach), length)));
    const [across, down] = [size(this.columns, area.width), size(this.rows, area.height)];
    return { data: read(area, across, down), width: across, height: down, area };
  }

  private patternOf(values: Float32Array): Pattern {
    const pattern = new Float32Array(values.length);
    for (const [left, right, top, bottom] of this.blocks) {
      const cells = (right - left) * (bottom - top);
      let energy = 1e-4;
      for (let channel = 0; channel < CHANNELS; channel++) {
        let sum = 0;
        for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) sum += values[(y * this.columns + x) * CHANNELS + channel]!;
        for (let y = top; y < bottom; y++) {
          for (let x = left; x < right; x++) {
            const at = (y * this.columns + x) * CHANNELS + channel;
            pattern[at] = values[at]! - sum / cells;
            energy += pattern[at]! ** 2;
          }
        }
      }
      const scale = 1 / Math.sqrt(energy);
      for (let y = top; y < bottom; y++) {
        for (let at = (y * this.columns + left) * CHANNELS, end = (y * this.columns + right) * CHANNELS; at < end; at++) pattern[at]! *= scale;
      }
    }
    return pattern;
  }

  /** `pattern` 放在 `(x, y)` 時每一塊有多像，寫進 `scores`。回傳最像的幾塊的平均。 */
  private compare({ columns: across, values }: Field, x: number, y: number, pattern: Pattern): number {
    const { blocks, columns, scores, sums } = this;
    for (let index = 0; index < BLOCKS; index++) {
      const [left, right, top, bottom] = blocks[index]!;
      let [match, square] = [0, 0];
      sums.fill(0);
      for (let row = top; row < bottom; row++) {
        let from = ((y + row) * across + x + left) * CHANNELS;
        let at = (row * columns + left) * CHANNELS;
        for (let column = left; column < right; column++) {
          for (let channel = 0; channel < CHANNELS; channel++, from++, at++) {
            const value = values[from]!;
            match += value * pattern[at]!;
            square += value * value;
            sums[channel]! += value;
          }
        }
      }
      const cells = (right - left) * (bottom - top);
      for (let channel = 0; channel < CHANNELS; channel++) square -= sums[channel]! * sums[channel]! / cells;
      scores[index] = match / Math.sqrt(Math.max(square, 1e-3));
    }
    const sorted = Float64Array.from(scores).sort();
    let total = 0;
    for (let index = BLOCKS - BEST_BLOCKS; index < BLOCKS; index++) total += Math.max(0, sorted[index]!);
    return total / BEST_BLOCKS;
  }

  /** 和一開始、最近的樣子有多像；這個分數決定有沒有跟丟。 */
  private familiar(field: Field, x: number, y: number): number {
    return (this.compare(field, x, y, this.first) + this.compare(field, x, y, this.recent)) / 2;
  }

  /** 先每隔一格找，再細看最像的三個地方。`elsewhere` 是離那裡半個方框以外，最像的地方有多像。 */
  private search(field: Field, padX: number, padY: number): { x: number; y: number; familiar: number; elsewhere: number } {
    const known = new Map<number, { score: number; familiar: number }>();
    const nowhere = { score: -1, familiar: -1 };
    const look = (x: number, y: number) => {
      if (x < 0 || y < 0 || x > 2 * padX || y > 2 * padY) return nowhere;
      const key = y * field.columns + x;
      let seen = known.get(key);
      if (!seen) {
        const familiar = this.familiar(field, x, y);
        const like = this.unsettled ? familiar : familiar * (1 - PREVIOUS) + this.compare(field, x, y, this.previous) * PREVIOUS;
        const away = ((x - padX) / padX) ** 2 + ((y - padY) / padY) ** 2;
        known.set(key, seen = { score: like - (this.missing ? MISSING_FAR_COST : FAR_COST) * away, familiar });
      }
      return seen;
    };
    const rough: Array<{ x: number; y: number; score: number }> = [];
    for (let y = padY % 2; y <= 2 * padY; y += 2) for (let x = padX % 2; x <= 2 * padX; x += 2) rough.push({ x, y, score: look(x, y).score });
    let best = { x: padX, y: padY, score: -1 };
    for (const { x, y } of rough.sort((one, two) => two.score - one.score).slice(0, 3)) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const { score } = look(x + dx, y + dy);
          if (score > best.score) best = { x: x + dx, y: y + dy, score };
        }
      }
    }
    const { x, y, score } = best;
    let elsewhere = 0;
    for (const other of rough) {
      const apart = Math.max(Math.abs(other.x - x) / this.columns, Math.abs(other.y - y) / this.rows);
      if (apart > 0.5) elsewhere = Math.max(elsewhere, look(other.x, other.y).familiar);
    }
    return {
      x: x + peakOffset(look(x - 1, y).score, score, look(x + 1, y).score),
      y: y + peakOffset(look(x, y - 1).score, score, look(x, y + 1).score), familiar: look(x, y).familiar, elsewhere,
    };
  }

  /** 東西靠近或走遠時跟著變大變小，並更新最近的樣子。 */
  private resize(picture: Picture, at: Box): { box: Box; score: number } {
    const { columns, rows } = this;
    const sized = (scale: number) => scaled(at, scale);
    const see = (scale: number) => describe(picture, sized(scale), columns, rows);
    const [smaller, larger] = [this.familiar(see(1 / SCALE_STEP), 0, 0), this.familiar(see(SCALE_STEP), 0, 0)];
    const seen = see(1);
    const score = (this.compare(seen, 0, 0, this.first) + this.compare(seen, 0, 0, this.recent)) / 2;
    // `scores` 現在是和 `recent` 比的結果。
    if (score > SURE) this.learn(seen);
    // 只往比較像的那邊走一半，才不會忽大忽小。
    const turn = score >= smaller && score >= larger ? peakOffset(smaller, score, larger) : larger > smaller ? 1 : -1;
    return { box: this.inside(sized(SCALE_STEP ** (turn / 2))), score };
  }

  private learn({ values }: Field): void {
    for (const [index, [left, right, top, bottom]] of this.blocks.entries()) {
      if (this.scores[index]! < SURE) continue;
      for (let y = top; y < bottom; y++) {
        for (let at = (y * this.columns + left) * CHANNELS, end = (y * this.columns + right) * CHANNELS; at < end; at++) {
          this.memory[at]! += (values[at]! - this.memory[at]!) * LEARN;
        }
      }
    }
    this.recent = this.patternOf(this.memory);
  }

  /** 中心不離開畫面；短邊不小於 8 像素，也不比畫面大。 */
  private inside(box: Box): Box {
    const { frame } = this;
    const scale = Math.max(8 / Math.min(box.width, box.height), Math.min(1, frame.width / box.width, frame.height / box.height));
    const [width, height] = [box.width * scale, box.height * scale];
    const [centerX, centerY] = [box.x + box.width / 2, box.y + box.height / 2];
    return {
      x: Math.max(0, Math.min(frame.width, centerX)) - width / 2, y: Math.max(0, Math.min(frame.height, centerY)) - height / 2, width, height,
    };
  }
}
