/**
 * 用色彩描述檔把印刷用的 CMYK 與灰階換成 sRGB。格式依 ICC.1 規格；只讀 CMYK 常用的對照表與灰階的曲線。
 */
type Bytes = Uint8Array<ArrayBuffer>;

const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);
/** 描述檔是哪一種色彩，例如 `RGB `、`CMYK`、`GRAY`。 */
export const profileKind = (profile: Uint8Array) => (profile.length > 132 && text(profile.subarray(36, 40)) === 'acsp' ? text(profile.subarray(16, 20)) : '');

const viewOf = ({ buffer, byteOffset, byteLength }: Bytes) => new DataView(buffer, byteOffset, byteLength);

function findTag(profile: Bytes, name: string): DataView<ArrayBuffer> | null {
  const view = viewOf(profile);
  const count = view.getUint32(128);
  for (let at = 132; at < 132 + count * 12 && at + 12 <= profile.length; at += 12) {
    if (text(profile.subarray(at, at + 4)) !== name) continue;
    const [start, length] = [view.getUint32(at + 4), view.getUint32(at + 8)];
    return length >= 12 && start + length <= profile.length ? new DataView(profile.buffer, profile.byteOffset + start, length) : null;
  }
  return null;
}

/** sRGB 的明暗曲線。 */
export const toShown = (light: number) => (light <= 0 ? 0 : light >= 1 ? 255 : (light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055) * 255);

type Triple = [number, number, number];
/** 白點是 D50 的 XYZ。 */
const WHITE: Triple = [0.96422, 1, 0.82521];

export function labToXyz(lightness: number, a: number, b: number): Triple {
  const cube = (value: number) => (value > 6 / 29 ? value ** 3 : (value - 4 / 29) * 3 * (6 / 29) ** 2);
  const middle = (lightness + 16) / 116;
  return [WHITE[0] * cube(middle + a / 500), cube(middle), WHITE[2] * cube(middle - b / 200)];
}

export const xyzToRgb = (x: number, y: number, z: number): Triple => [
  toShown(3.1338561 * x - 1.6168667 * y - 0.4906146 * z),
  toShown(-0.9787684 * x + 1.9161415 * y + 0.033454 * z),
  toShown(0.0719453 * x - 0.2289914 * y + 1.4052427 * z),
];

/** 對照表：每種墨水先過曲線，在格子之間內插，再過輸出的曲線。輸入與輸出都是 0 到 1。 */
type Lookup = (inputs: ArrayLike<number>) => number[];

function readLookup(view: DataView<ArrayBuffer>, inputs: number): Lookup | null {
  const wide = view.getUint32(0) === 0x6d667432; // mft2
  if (!wide && view.getUint32(0) !== 0x6d667431) return null; // mft1
  const [outputs, grid] = [view.getUint8(9), view.getUint8(10)];
  if (view.getUint8(8) !== inputs || outputs < 3 || grid < 2) return null;
  const [before, after] = wide ? [view.getUint16(48), view.getUint16(50)] : [256, 256];
  const [start, size, most] = wide ? [52, 2, 65535] : [48, 1, 255];
  const cells = grid ** inputs * outputs;
  const total = inputs * before + cells + outputs * after;
  if (before < 2 || after < 2 || start + total * size > view.byteLength) return null;
  const values = Float32Array.from({ length: total }, (_, at) => (wide ? view.getUint16(start + at * 2) : view.getUint8(start + at)) / most);
  const bend = (from: number, count: number, value: number) => {
    const place = Math.min(1, Math.max(0, value)) * (count - 1);
    const low = Math.min(count - 2, Math.floor(place));
    return values[from + low]! + (values[from + low + 1]! - values[from + low]!) * (place - low);
  };
  const table = inputs * before;
  return (given) => {
    const result = new Array<number>(outputs).fill(0);
    const [corner, share]: [number[], number[]] = [[], []];
    for (let input = 0; input < inputs; input++) {
      const place = bend(input * before, before, given[input]!) * (grid - 1);
      corner[input] = Math.min(grid - 2, Math.floor(place));
      share[input] = place - corner[input]!;
    }
    for (let which = 0; which < 1 << inputs; which++) {
      let [weight, at] = [1, 0];
      for (let input = 0; input < inputs; input++) {
        const up = (which >> input) & 1;
        weight *= up ? share[input]! : 1 - share[input]!;
        at = at * grid + corner[input]! + up;
      }
      if (weight) for (let output = 0; output < outputs; output++) result[output]! += weight * values[table + at * outputs + output]!;
    }
    return result.map((value, output) => bend(table + cells + output * after, after, value));
  };
}

/** 墨水換成 Lab；數字的寫法 8 位元與 16 位元不同。 */
function inksToLab(profile: Bytes): ((inks: ArrayLike<number>) => Triple) | null {
  const view = findTag(profile, 'A2B1') ?? findTag(profile, 'A2B0');
  const lookup = view && text(profile.subarray(20, 24)) === 'Lab ' ? readLookup(view, 4) : null;
  if (!view || !lookup) return null;
  const wide = view.getUint32(0) === 0x6d667432;
  return (inks) => {
    const [lightness, a, b] = lookup(inks) as Triple;
    return wide ? [(lightness * 6553500) / 65280, (a * 65535) / 256 - 128, (b * 65535) / 256 - 128] : [lightness * 100, a * 255 - 128, b * 255 - 128];
  };
}

/** 最濃的墨水也不是全黑，照比例拉到全黑，暗處才不會灰灰的。 */
function darkest(profile: Bytes, toLab: (inks: ArrayLike<number>) => Triple): number {
  const view = findTag(profile, 'B2A0');
  const lookup = view && readLookup(view, 3);
  const inks = lookup?.([0, 128 / 255, 128 / 255]);
  const [lightness] = toLab(inks?.length === 4 ? inks : [1, 1, 1, 1]);
  return labToXyz(Math.min(50, Math.max(0, lightness)), 0, 0)[1];
}

const GRID = 17;
/** 一格的四種墨水各走一步，在表裡差多少。 */
const STEPS = [GRID ** 3 * 3, GRID ** 2 * 3, GRID * 3, 3] as const;

/** 先算好 17 × 17 × 17 × 17 種墨水的顏色；描述檔用不上時回傳 null。 */
export function inkColours(profile: Bytes): Float32Array | null {
  const toLab = profileKind(profile) === 'CMYK' ? inksToLab(profile) : null;
  if (!toLab) return null;
  const black = darkest(profile, toLab);
  const colours = new Float32Array(GRID ** 4 * 3);
  const inks = [0, 0, 0, 0];
  for (let at = 0; at < GRID ** 4; at++) {
    for (let ink = 0, rest = at; ink < 4; ink++) {
      inks[3 - ink] = (rest % GRID) / (GRID - 1);
      rest = Math.floor(rest / GRID);
    }
    const [x, y, z] = labToXyz(...toLab(inks)).map((value, part) => WHITE[part]! + ((value - WHITE[part]!) / (1 - black))) as Triple;
    colours.set(xyzToRgb(x, y, z), at * 3);
  }
  return colours;
}

/** 每個像素的 C、M、Y、K（255 是最濃）換成 R、G、B 與不透明。從空白的角落往最濃的那一格走，先走比例大的墨水。 */
export function inksToRgb(pixels: Uint8ClampedArray<ArrayBuffer>, colours: Float32Array): void {
  const words = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length >> 2);
  const places = Uint8Array.from({ length: 256 }, (_, value) => Math.min(GRID - 2, Math.floor((value * (GRID - 1)) / 255)));
  const shares = Float32Array.from({ length: 256 }, (_, value) => (value * (GRID - 1)) / 255 - places[value]!);
  let last = -1;
  let shown = 0;
  const order = [0, 1, 2, 3];
  const share = [0, 0, 0, 0];
  for (let pixel = 0; pixel < words.length; pixel++) {
    if (words[pixel] === last) {
      words[pixel] = shown;
      continue;
    }
    last = words[pixel]!;
    let at = 0;
    for (let ink = 0; ink < 4; ink++) {
      const value = pixels[pixel * 4 + ink]!;
      at += places[value]! * STEPS[ink]!;
      share[ink] = shares[value]!;
      let spot = ink;
      while (spot > 0 && share[order[spot - 1]!]! < share[ink]!) order[spot] = order[--spot]!;
      order[spot] = ink;
    }
    let [red, green, blue, before] = [0, 0, 0, 1];
    for (let step = 0; step < 5; step++) {
      const next = step < 4 ? share[order[step]!]! : 0;
      const weight = before - next;
      red += weight * colours[at]!;
      green += weight * colours[at + 1]!;
      blue += weight * colours[at + 2]!;
      if (step < 4) at += STEPS[order[step]!]!;
      before = next;
    }
    pixels[pixel * 4] = red;
    pixels[pixel * 4 + 1] = green;
    pixels[pixel * 4 + 2] = blue;
    pixels[pixel * 4 + 3] = 255;
    shown = words[pixel]!;
  }
}

/** 灰階的描述檔：每個深淺在 sRGB 是多少。 */
export function grayShades(profile: Bytes): Uint8Array | null {
  const view = profileKind(profile) === 'GRAY' ? findTag(profile, 'kTRC') : null;
  if (!view) return null;
  let light: (value: number) => number;
  if (view.getUint32(0) === 0x63757276) { // curv
    const count = view.getUint32(8);
    if (12 + count * 2 > view.byteLength) return null;
    light = (value) => {
      if (count === 0) return value;
      if (count === 1) return value ** (view.getUint16(12) / 256);
      const place = value * (count - 1);
      const low = Math.min(count - 2, Math.floor(place));
      const [from, to] = [view.getUint16(12 + low * 2), view.getUint16(14 + low * 2)];
      return (from + (to - from) * (place - low)) / 65535;
    };
  } else if (view.getUint32(0) === 0x70617261) { // para
    const kind = view.getUint16(8);
    const size = [1, 3, 4, 5, 7][kind];
    if (!size || 12 + size * 4 > view.byteLength) return null;
    const [gamma, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = Array.from({ length: size }, (_, at) => view.getInt32(12 + at * 4) / 65536);
    const power = (value: number) => Math.max(0, a * value + b) ** gamma!;
    light = [
      power,
      (value: number) => (value >= -b / a ? power(value) : 0),
      (value: number) => (value >= -b / a ? power(value) + c : c),
      (value: number) => (value >= d ? power(value) : c * value),
      (value: number) => (value >= d ? power(value) + e : c * value + f),
    ][kind]!;
  } else return null;
  return Uint8Array.from({ length: 256 }, (_, value) => Math.round(toShown(light(value / 255))));
}
