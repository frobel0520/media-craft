export type Point = { x: number; y: number };
type Pixels = { data: Uint8ClampedArray; width: number; height: number };

function clamp(value: number, max: number): number {
  return Math.max(0, Math.min(max, value));
}

function sampleBilinear(image: Pixels, x: number, y: number, target: Uint8ClampedArray, offset: number) {
  x = clamp(x, image.width - 1);
  y = clamp(y, image.height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const x1 = Math.min(x0 + 1, image.width - 1);
  const y1 = Math.min(y0 + 1, image.height - 1);
  const a = (y0 * image.width + x0) * 4;
  const b = (y0 * image.width + x1) * 4;
  const c = (y1 * image.width + x0) * 4;
  const d = (y1 * image.width + x1) * 4;
  const wa = (1 - fx) * (1 - fy) * image.data[a + 3];
  const wb = fx * (1 - fy) * image.data[b + 3];
  const wc = (1 - fx) * fy * image.data[c + 3];
  const wd = fx * fy * image.data[d + 3];
  const alpha = wa + wb + wc + wd;
  target[offset + 3] = alpha;
  for (let ch = 0; ch < 3; ch++) {
    target[offset + ch] = alpha
      ? (image.data[a + ch] * wa + image.data[b + ch] * wb + image.data[c + ch] * wc + image.data[d + ch] * wd) / alpha
      : 0;
  }
}

export function pushPixels(patch: Pixels, center: Point, movement: Point, radius: number, strength: number) {
  const source = { ...patch, data: patch.data.slice() };
  for (let y = 0; y < patch.height; y++) {
    for (let x = 0; x < patch.width; x++) {
      const distance = Math.hypot(x - center.x, y - center.y);
      if (distance >= radius) continue;
      const weight = (1 - (distance / radius) ** 2) ** 2 * strength;
      sampleBilinear(source, x - movement.x * weight, y - movement.y * weight, patch.data, (y * patch.width + x) * 4);
    }
  }
}

export function clonePixels(patch: Pixels, origin: Point, source: Pixels, center: Point, delta: Point, radius: number) {
  for (let y = 0; y < patch.height; y++) {
    for (let x = 0; x < patch.width; x++) {
      const distance = Math.hypot(x - center.x, y - center.y);
      const sx = Math.round(origin.x + x + delta.x);
      const sy = Math.round(origin.y + y + delta.y);
      if (distance >= radius || sx < 0 || sy < 0 || sx >= source.width || sy >= source.height) continue;
      const from = (sy * source.width + sx) * 4;
      const to = (y * patch.width + x) * 4;
      const weight = Math.min(1, (1 - distance / radius) * 2);
      const inputAlpha = source.data[from + 3] * weight;
      const originalAlpha = patch.data[to + 3] * (1 - weight);
      const alpha = inputAlpha + originalAlpha;
      for (let ch = 0; ch < 3; ch++) {
        patch.data[to + ch] = alpha
          ? (source.data[from + ch] * inputAlpha + patch.data[to + ch] * originalAlpha) / alpha
          : 0;
      }
      patch.data[to + 3] = alpha;
    }
  }
}
