import type { Pixels } from './scan-detect';

const COLUMNS = 12;
const ROWS = 8;
/** 調亮之後，卡片的底色大約多亮。 */
const TARGET = 242;
/** 深色的卡片本來就暗，不能硬調成白的。 */
const MOST = 1.9;

type Cell = { x: number; y: number; level: number };

/** 光線是斜斜地照過來的：用一個平面近似每個地方有多亮。照片、色塊與字比附近暗很多，不算在內。 */
export function lightPlane(cells: readonly Cell[]): (x: number, y: number) => number {
  const middle = cells.map(({ level }) => level).sort((a, b) => a - b)[cells.length >> 1]!;
  let kept = cells.filter(({ level }) => Math.abs(level - middle) < middle * 0.35);
  let [slopeX, slopeY, base] = [0, 0, middle];
  for (let round = 0; round < 3; round++) {
    // 不到一半的地方亮度相近，就不猜光從哪裡來。
    if (kept.length < cells.length / 2) return () => middle;
    const mean = (pick: (cell: Cell) => number) => kept.reduce((sum, cell) => sum + pick(cell), 0) / kept.length;
    const [centreX, centreY, level] = [mean(({ x }) => x), mean(({ y }) => y), mean((cell) => cell.level)];
    const [xx, yy, xy] = [mean(({ x }) => (x - centreX) ** 2), mean(({ y }) => (y - centreY) ** 2), mean(({ x, y }) => (x - centreX) * (y - centreY))];
    const [xl, yl] = [mean((cell) => (cell.x - centreX) * (cell.level - level)), mean((cell) => (cell.y - centreY) * (cell.level - level))];
    const spread = xx * yy - xy * xy;
    if (spread < 1e-6) return () => middle;
    [slopeX, slopeY] = [(xl * yy - yl * xy) / spread, (yl * xx - xl * xy) / spread];
    base = level - slopeX * centreX - slopeY * centreY;
    kept = kept.filter((cell) => Math.abs(cell.level - base - slopeX * cell.x - slopeY * cell.y) < level * 0.12);
  }
  return (x, y) => Math.max(middle * 0.5, base + slopeX * x + slopeY * y);
}

/** 把證件調亮，左右或上下的明暗也拉平，直接修改 `page`。三個顏色一起放大，照片與底色不會變色。 */
export function brightenCard(page: Pixels, gray: boolean): Pixels {
  const { data, width, height } = page;
  const cells: Cell[] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let column = 0; column < COLUMNS; column++) {
      const counts = new Uint32Array(256);
      let total = 0;
      const [left, right] = [Math.floor((column * width) / COLUMNS), Math.floor(((column + 1) * width) / COLUMNS)];
      const [top, bottom] = [Math.floor((row * height) / ROWS), Math.floor(((row + 1) * height) / ROWS)];
      const step = Math.max(1, Math.floor((right - left) / 24));
      for (let y = top; y < bottom; y += step) {
        for (let x = left; x < right; x += step, total++) counts[light(data, (y * width + x) * 4) | 0]!++;
      }
      if (!total) continue;
      let level = 255;
      for (let above = 0; level > 0; level--) if ((above += counts[level]!) > total * 0.25) break;
      cells.push({ x: (column + 0.5) / COLUMNS, y: (row + 0.5) / ROWS, level: Math.max(1, level) });
    }
  }
  if (!cells.length) return page;
  const plane = lightPlane(cells);
  for (let y = 0, at = 0; y < height; y++) {
    for (let x = 0; x < width; x++, at += 4) {
      const gain = Math.min(MOST, Math.max(1, TARGET / plane((x + 0.5) / width, (y + 0.5) / height)));
      if (gray) data[at] = data[at + 1] = data[at + 2] = light(data, at) * gain;
      else {
        data[at] = data[at]! * gain;
        data[at + 1] = data[at + 1]! * gain;
        data[at + 2] = data[at + 2]! * gain;
      }
    }
  }
  return page;
}

const light = (data: Uint8ClampedArray, at: number) => data[at]! * 0.299 + data[at + 1]! * 0.587 + data[at + 2]! * 0.114;
