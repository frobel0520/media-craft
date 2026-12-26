import { describe, expect, it } from 'vitest';
import { comparePdfs, type CompareResult } from './pdf-compare-run';
import type { TextPiece } from './pdf-text';

const SIZE = { width: 60, height: 80 };
/** 一頁：上面的文字，以及一塊黑色的位置。 */
interface Page { text?: string; block?: number }
const piece = (text: string): TextPiece => ({ text, x: 4, y: 30, width: text.length * 4, size: 4, angle: 0 });
function source(pages: Page[], onPixels?: () => void) {
  return {
    pageCount: pages.length,
    size: async () => SIZE,
    pieces: async (page: number) => (pages[page]!.text ? [piece(pages[page]!.text!)] : []),
    pixels: async (page: number, dpi: number) => {
      onPixels?.();
      const scale = dpi / 72;
      const [width, height] = [Math.round(SIZE.width * scale), Math.round(SIZE.height * scale)];
      const data = new Uint8ClampedArray(width * height * 4).fill(255);
      const { block } = pages[page]!;
      if (block !== undefined) {
        for (let y = Math.round(block * scale); y < (block + 12) * scale; y++) for (let x = Math.round(10 * scale); x < 40 * scale; x++) data.set([0, 0, 0], (y * width + x) * 4);
      }
      return { data, width, height, scale };
    },
  };
}
async function run(old: Page[], fresh: Page[]) {
  const early: CompareResult[] = [];
  const progress: number[] = [];
  const result = await comparePdfs(source(old), source(fresh), { signal: new AbortController().signal, onProgress: (percent) => progress.push(percent), onText: (found) => early.push(found) });
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(progress.at(-1)).toBe(100);
  return { result, early: early[0]!, kinds: result.differences.map(({ kind, whole }) => (whole ? `${kind} page` : kind)) };
}

describe('comparing two files', () => {
  it('hands over the text first, then adds what only looks different', async () => {
    const { early, result, kinds } = await run([{ text: '甲乙丙丁戊己' }, { text: '庚辛壬癸子丑', block: 50 }], [{ text: '甲乙丙改戊己' }, { text: '庚辛壬癸子丑' }]);
    expect(early.differences.map(({ kind }) => kind)).toEqual(['changed']);
    expect(kinds).toEqual(['changed', 'look']);
    expect(result.places).toEqual([0, 1]);
    expect(result.scanned).toBeNull();
    const { box } = result.differences[1]!.old[0]!;
    expect(Math.abs(box.y - 49)).toBeLessThan(1.5);
    expect(Math.abs(box.height - 14)).toBeLessThan(2);
  });

  it('compares only the pictures when one of the files is scanned', async () => {
    expect(await run([{ block: 20 }], [{ text: '甲乙丙丁戊己', block: 20 }])).toMatchObject({ kinds: [], result: { scanned: 'old' } });
    expect(await run([{ block: 20 }], [{ block: 50 }])).toMatchObject({ kinds: ['look'], result: { scanned: 'both' } });
  });

  it('finds the page that is missing from a scan', async () => {
    const { result, kinds } = await run([{ block: 4 }, { block: 30 }, { block: 60 }], [{ block: 4 }, { block: 60 }]);
    expect(kinds).toEqual(['removed page']);
    expect(result.differences[0]!.old).toEqual([{ page: 1, box: { x: 0, y: 0, ...SIZE } }]);
  });

  it('stops when asked to', async () => {
    const stop = new AbortController();
    const pages = [{ text: '甲乙丙丁戊己' }, { text: '庚辛壬癸子丑' }];
    await expect(comparePdfs(source(pages, () => stop.abort()), source(pages), { signal: stop.signal, onProgress: () => undefined, onText: () => undefined })).rejects.toThrow();
  });
});
