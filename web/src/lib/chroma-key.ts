export type Rgb = readonly [number, number, number];

export interface KeySettings {
  /** 布幕的顏色，每個 0–255。 */
  color: Rgb;
  /** 0–100；布幕有陰影或顏色不均勻時調高。 */
  strength: number;
  /** 0–100；邊緣有多柔和。 */
  softness: number;
  /** 0–100；消除布幕照在人身上的顏色。 */
  spill: number;
}

/** 算每個像素時要用的數字，先算好才快。顏色都是 0–1。 */
export interface KeyMath {
  key: Rgb;
  /** 布幕的顏色扣掉亮度，剩下色彩的方向與鮮豔程度。 */
  chroma: Rgb;
  /** 1 除以色彩長度的平方。 */
  scale: number;
  luma: number;
  /** 像布幕的程度不到 `low` 就完全保留，超過 `high` 就完全透明。 */
  low: number;
  high: number;
  spill: number;
}

/** BT.709 的亮度比例。 */
export const LUMA: Rgb = [0.2126, 0.7152, 0.0722];
/** 色彩方向和布幕不同時扣多少；膚色與黃色的衣服因此不會變透明。 */
export const ACROSS = 1.6;
/** 附近的像素裡有兩個是布幕，就當作緊貼著布幕。 */
export const NEAR_GAIN = 0.5;
/** 強度 100 時，只要有一成像布幕就去掉。 */
const STRENGTH_RANGE = 0.9;
const [WEAKEST, STRONGEST] = [10, 80];

export function keyMath({ color, strength, softness, spill }: KeySettings): KeyMath {
  const key: Rgb = [color[0] / 255, color[1] / 255, color[2] / 255];
  const luma = key[0] * LUMA[0] + key[1] * LUMA[1] + key[2] * LUMA[2];
  const chroma: Rgb = [key[0] - luma, key[1] - luma, key[2] - luma];
  const high = 1 - (STRENGTH_RANGE * strength) / 100;
  return {
    key, chroma, luma: Math.max(0.01, luma), scale: 1 / Math.max(1e-4, chroma[0] ** 2 + chroma[1] ** 2 + chroma[2] ** 2),
    low: high * (1 - (0.95 * softness) / 100), high, spill: spill / 100,
  };
}

/** 顏色往布幕的方向偏多少；和布幕一樣鮮豔是 1，灰色是 0。 */
export function keyTint(red: number, green: number, blue: number, { chroma, scale }: KeyMath): number {
  const luma = red * LUMA[0] + green * LUMA[1] + blue * LUMA[2];
  return Math.max(0, ((red - luma) * chroma[0] + (green - luma) * chroma[1] + (blue - luma) * chroma[2]) * scale);
}

/** 有多像布幕：灰色與相反的顏色是 0，和布幕一樣是 1。 */
export function keyAmount(red: number, green: number, blue: number, math: KeyMath): number {
  const along = keyTint(red, green, blue, math);
  if (along <= 0) return 0;
  const { chroma, scale, luma: keyLuma } = math;
  const luma = red * LUMA[0] + green * LUMA[1] + blue * LUMA[2];
  const x = red - luma - along * chroma[0];
  const y = green - luma - along * chroma[1];
  const z = blue - luma - along * chroma[2];
  // 影片的色彩解析度只有亮度的一半，深色頭髮旁邊會染上布幕的顏色，所以亮度也要像才算。
  return Math.max(0, Math.min(along - ACROSS * Math.sqrt((x * x + y * y + z * z) * scale), luma / keyLuma));
}

/** 每次都重新配置的話，一秒幾十格會占用大量記憶體。 */
let amounts = new Float32Array(0);
let shares = new Float32Array(0);

/** 去掉布幕，直接改 `pixels`；和 `chroma-shader.ts` 的算法一樣。迴圈裡不建立陣列，速度差兩倍以上。 */
export function keyPixels(pixels: Uint8ClampedArray, width: number, math: KeyMath): void {
  const { low, high, spill } = math;
  const [keyRed, keyGreen, keyBlue] = math.key;
  const [tintRed, tintGreen, tintBlue] = math.chroma;
  const count = pixels.length / 4;
  const height = count / width;
  const span = Math.max(1e-4, high - low);
  if (amounts.length < count) {
    amounts = new Float32Array(count);
    shares = new Float32Array(count);
  }
  for (let index = 0, at = 0; index < count; index++, at += 4) {
    const amount = keyAmount(pixels[at]! / 255, pixels[at + 1]! / 255, pixels[at + 2]! / 255, math);
    amounts[index] = amount;
    shares[index] = Math.min(1, Math.max(0, (amount - low) / span));
  }
  for (let y = 0, here = 0; y < height; y++) {
    const up = y > 0 ? -width : 0;
    const down = y < height - 1 ? width : 0;
    const farUp = y > 1 ? -2 * width : up;
    const farDown = y < height - 2 ? 2 * width : down;
    for (let x = 0; x < width; x++, here++) {
      const left = x > 0 ? -1 : 0;
      const right = x < width - 1 ? 1 : 0;
      const above = here + up;
      const below = here + down;
      // 和旁邊的像素平均，邊緣才不會有鋸齒。
      const mean = (4 * amounts[here]! + 2 * (amounts[above]! + amounts[below]! + amounts[here + left]! + amounts[here + right]!)
        + amounts[above + left]! + amounts[above + right]! + amounts[below + left]! + amounts[below + right]!) / 16;
      const share = Math.min(1, Math.max(0, (mean - low) / span));
      const at = here * 4;
      if (share >= 1) {
        pixels[at + 3] = 0;
        continue;
      }
      // 色彩會滲到兩個像素外。
      const near = Math.min(1, NEAR_GAIN * (shares[here]! + shares[above]! + shares[below]! + shares[here + left]! + shares[here + right]!
        + shares[above + left]! + shares[above + right]! + shares[below + left]! + shares[below + right]!
        + shares[here + farUp]! + shares[here + farDown]! + shares[here + (x > 1 ? -2 : left)]! + shares[here + (x < width - 2 ? 2 : right)]!));
      if (near === 0 && amounts[here] === 0) continue;
      // 半透明的邊緣混了布幕的顏色，扣掉才不會有綠邊。
      const kept = 1 - share;
      const red = Math.min(1, Math.max(0, (pixels[at]! / 255 - share * keyRed) / kept));
      const green = Math.min(1, Math.max(0, (pixels[at + 1]! / 255 - share * keyGreen) / kept));
      const blue = Math.min(1, Math.max(0, (pixels[at + 2]! / 255 - share * keyBlue) / kept));
      // 緊貼布幕的地方，只要偏向布幕的顏色就去掉；其他地方要夠像才去，黃色的衣服才不會變灰。
      const rest = Math.max(keyAmount(red, green, blue, math), near * keyTint(red, green, blue, math)) * spill;
      pixels[at] = (red - rest * tintRed) * 255;
      pixels[at + 1] = (green - rest * tintGreen) * 255;
      pixels[at + 2] = (blue - rest * tintBlue) * 255;
      pixels[at + 3] = pixels[at + 3]! * kept;
    }
  }
}

const HUES = 36;
/** 鮮豔到這個程度才可能是布幕。 */
const VIVID = 0.15;
/** 四周至少有這麼多是同一種顏色才當成布幕。 */
const LEAST_SHARE = 0.2;

function hueOf(red: number, green: number, blue: number): number | null {
  const [most, least] = [Math.max(red, green, blue), Math.min(red, green, blue)];
  const span = most - least;
  if (span < VIVID) return null;
  const sixth = most === red ? (green - blue) / span : most === green ? 2 + (blue - red) / span : 4 + (red - green) / span;
  return Math.floor((((sixth + 6) % 6) / 6) * HUES);
}
/** 綠色與藍色，也就是布幕常用的顏色。 */
const isScreen = (hue: number) => (hue >= 7 && hue <= 17) || (hue >= 19 && hue <= 26);

const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** 從畫面的上緣與左右兩邊找出布幕的顏色，並依均勻程度決定強度；找不到綠色或藍色的布幕時是 null。 */
export function guessKey(pixels: Uint8ClampedArray, width: number, height: number): { color: Rgb; strength: number } | null {
  const [side, top] = [Math.max(1, Math.round(width * 0.1)), Math.max(1, Math.round(height * 0.1))];
  const border: Array<[number, number, number]> = [];
  for (let y = 0; y < height * 0.85; y++) {
    for (let x = 0; x < width; x++) {
      if (y >= top && x >= side && x < width - side) x = width - side;
      const at = (y * width + x) * 4;
      border.push([pixels[at]!, pixels[at + 1]!, pixels[at + 2]!]);
    }
  }
  const bins = Array.from({ length: HUES }, () => [] as typeof border);
  for (const color of border) {
    const hue = hueOf(color[0] / 255, color[1] / 255, color[2] / 255);
    if (hue !== null && isScreen(hue)) bins[hue]!.push(color);
  }
  const near = bins.map((_, hue) => [-1, 0, 1].flatMap((step) => bins[(hue + step + HUES) % HUES]!));
  const found = near.reduce((best, each) => (each.length > best.length ? each : best));
  if (found.length < border.length * LEAST_SHARE) return null;
  const color: Rgb = [middle(found.map(([red]) => red)), middle(found.map(([, green]) => green)), middle(found.map(([, , blue]) => blue))];
  // 最暗的角落也要去得掉。
  const math = keyMath({ color, strength: 0, softness: 0, spill: 0 });
  const amounts = found.map(([red, green, blue]) => keyAmount(red / 255, green / 255, blue / 255, math)).filter((amount) => amount > 0.3).sort((a, b) => a - b);
  const weakest = amounts[Math.floor(amounts.length * 0.02)] ?? 1;
  return { color, strength: Math.round(Math.min(STRONGEST, Math.max(WEAKEST, ((1 - weakest * 0.95) / STRENGTH_RANGE) * 100))) };
}

export const toHex = (color: Rgb) => `#${color.map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
export const fromHex = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;
