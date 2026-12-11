export type FillRequest = { pixels: Uint8ClampedArray<ArrayBuffer>; mask: Uint8Array<ArrayBuffer>; width: number; height: number };
export type FillResponse = { pixels: Uint8ClampedArray<ArrayBuffer> } | { error: string };

function forEachNeighbor(at: number, width: number, count: number, visit: (i: number) => void) {
  const x = at % width;
  if (x > 0) visit(at - 1);
  if (x + 1 < width) visit(at + 1);
  if (at >= width) visit(at - width);
  if (at + width < count) visit(at + width);
}

/** Fill from the mask boundary inward; the existing pixels outside the mask are never changed. */
export function fillMaskedPixels({ pixels, mask, width, height }: FillRequest) {
  const total = width * height;
  const count = mask.reduce((sum, selected) => sum + Number(selected > 0), 0);
  if (!count) throw new Error('請先塗選要清除的區域');
  if (count === total) throw new Error('請保留周圍背景，才能補上塗選區域');

  const queue = new Int32Array(count);
  const pending = mask.map((v) => Number(v > 0));
  let queued = 0;
  function enqueue(at: number) {
    if (pending[at] !== 1) return;
    pending[at] = 2;
    queue[queued++] = at;
  }
  for (let at = 0; at < total; at++) {
    if (!pending[at]) continue;
    forEachNeighbor(at, width, total, (neighbor) => {
      if (!pending[neighbor]) enqueue(at);
    });
  }

  function average(at: number, source: Uint8ClampedArray, usable: (neighbor: number) => boolean) {
    let red = 0, green = 0, blue = 0, alpha = 0, samples = 0;
    forEachNeighbor(at, width, total, (neighbor) => {
      if (!usable(neighbor)) return;
      const offset = neighbor * 4;
      const weight = source[offset + 3];
      red += source[offset] * weight;
      green += source[offset + 1] * weight;
      blue += source[offset + 2] * weight;
      alpha += weight;
      samples++;
    });
    const offset = at * 4;
    pixels[offset] = alpha ? red / alpha : 0;
    pixels[offset + 1] = alpha ? green / alpha : 0;
    pixels[offset + 2] = alpha ? blue / alpha : 0;
    pixels[offset + 3] = alpha / samples;
  }

  const known = (index: number) => pending[index] === 0;
  for (let i = 0; i < queued; i++) {
    const at = queue[i];
    average(at, pixels, known);
    pending[at] = 0;
    forEachNeighbor(at, width, total, enqueue);
  }
  // A smoothing pass softens boundaries between fronts that arrived from different sides.
  const filled = pixels.slice();
  const allNeighbors = () => true;
  for (const at of queue) average(at, filled, allNeighbors);
  return pixels;
}
