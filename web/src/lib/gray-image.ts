/** 讀取 QR Code 與條碼共用的灰階圖片。 */

export type Point = { x: number; y: number };

/** 每個點一個位元組，0 是黑色。 */
export interface GrayImage {
  data: Uint8Array;
  width: number;
  height: number;
}

/** 圖片裡的位置，從讀的時候的左上角開始順時針。 */
export type CodeCorners = readonly [Point, Point, Point, Point];

export function toGray({ data, width, height }: { data: Uint8ClampedArray; width: number; height: number }): GrayImage {
  const gray = new Uint8Array(width * height);
  for (let at = 0, from = 0; at < gray.length; at++, from += 4) gray[at] = (data[from]! * 77 + data[from + 1]! * 150 + data[from + 2]! * 29) >> 8;
  return { data: gray, width, height };
}

/** 縮小到最長邊不超過 `side`；每個點是原本涵蓋範圍的平均，細條紋才不會消失。 */
export function shrink(image: GrayImage, side: number): GrayImage {
  const scale = side / Math.max(image.width, image.height);
  if (scale >= 1) return image;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const [stepX, stepY] = [image.width / width, image.height / height];
  // 先橫後直。
  const rows = new Float32Array(width * image.height);
  for (let x = 0; x < width; x++) {
    const [from, to] = [x * stepX, (x + 1) * stepX];
    for (let each = Math.floor(from); each < Math.min(image.width, Math.ceil(to)); each++) {
      const share = (Math.min(to, each + 1) - Math.max(from, each)) / stepX;
      for (let y = 0; y < image.height; y++) rows[y * width + x]! += image.data[y * image.width + each]! * share;
    }
  }
  const data = new Uint8Array(width * height);
  const line = new Float32Array(width);
  for (let y = 0; y < height; y++) {
    const [from, to] = [y * stepY, (y + 1) * stepY];
    line.fill(0.5);
    for (let each = Math.floor(from); each < Math.min(image.height, Math.ceil(to)); each++) {
      const share = (Math.min(to, each + 1) - Math.max(from, each)) / stepY;
      for (let x = 0; x < width; x++) line[x]! += rows[each * width + x]! * share;
    }
    data.set(line, y * width);
  }
  return { data, width, height };
}

/** 放大兩倍；一格只有一兩個點的小圖，放大後才量得出寬度。 */
export function enlarge({ data, width, height }: GrayImage): GrayImage {
  const big = new Uint8Array(width * height * 4);
  for (let y = 0; y < height * 2; y++) {
    const fromY = Math.min(height - 1, Math.max(0, (y - 0.5) / 2));
    const top = Math.floor(fromY);
    const below = Math.min(height - 1, top + 1);
    const down = fromY - top;
    for (let x = 0; x < width * 2; x++) {
      const fromX = Math.min(width - 1, Math.max(0, (x - 0.5) / 2));
      const left = Math.floor(fromX);
      const right = Math.min(width - 1, left + 1);
      const across = fromX - left;
      const upper = data[top * width + left]! * (1 - across) + data[top * width + right]! * across;
      const lower = data[below * width + left]! * (1 - across) + data[below * width + right]! * across;
      big[y * width * 2 + x] = Math.round(upper * (1 - down) + lower * down);
    }
  }
  return { data: big, width: width * 2, height: height * 2 };
}

export const invert = ({ data, width, height }: GrayImage): GrayImage => ({ data: data.map((value) => 255 - value), width, height });

/** 每個點附近（一邊 `radius * 2 + 1`）的平均亮度；比平均暗的算深色，光線不均勻也分得出來。 */
export function localLevels({ data, width, height }: GrayImage, radius: number): Uint8Array {
  const stride = width + 1;
  const sums = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += data[y * width + x]!;
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1]! + row;
    }
  }
  const levels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const [top, bottom] = [Math.max(0, y - radius), Math.min(height, y + radius + 1)];
    for (let x = 0; x < width; x++) {
      const [left, right] = [Math.max(0, x - radius), Math.min(width, x + radius + 1)];
      const total = sums[bottom * stride + right]! - sums[top * stride + right]! - sums[bottom * stride + left]! + sums[top * stride + left]!;
      levels[y * width + x] = total / ((bottom - top) * (right - left));
    }
  }
  return levels;
}
