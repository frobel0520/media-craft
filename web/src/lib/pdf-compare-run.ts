import type { Box } from './crop-box';
import { compareLooks, type Pixels } from './page-look';
import { comparePages, type ComparePage, type Difference, type Measure, type PageMark, type PagePair } from './pdf-compare';
import type { PdfPreview } from './pdf-preview';
import { readPage } from './pdf-text';

export interface CompareResult {
  differences: Difference[];
  pairs: PagePair[];
  /** 每一處在第幾組頁面。 */
  places: number[];
  /** 沒有文字的是哪一份，只能比畫面。 */
  scanned: 'old' | 'new' | 'both' | null;
}

/** 看得出細線的差別，又不會太慢。 */
const LOOK_DPI = 100;
/** 掃描檔用很小的圖找出哪一頁對哪一頁。 */
const GLANCE = { width: 48, height: 64 };

type Source = Pick<PdfPreview, 'pageCount' | 'size' | 'pieces' | 'pixels'>;

async function readAll(source: Source, signal: AbortSignal, onPage: () => void): Promise<ComparePage[]> {
  const pages: ComparePage[] = [];
  for (let page = 0; page < source.pageCount; page++) {
    const [pieces, size] = [await source.pieces(page), await source.size(page)];
    signal.throwIfAborted();
    pages.push({ pieces, size, text: readPage(pieces, size) });
    onPage();
  }
  return pages;
}

/** 縮成很小的灰階圖，並讓平均是 0，才能比較兩頁有多像。 */
export function glance({ data, width, height }: Pixels): Float32Array {
  const small = new Float32Array(GLANCE.width * GLANCE.height);
  const counts = new Float32Array(small.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = Math.floor((y * GLANCE.height) / height) * GLANCE.width + Math.floor((x * GLANCE.width) / width);
      small[at]! += data[(y * width + x) * 4 + 1]!;
      counts[at]!++;
    }
  }
  small.forEach((sum, at) => { small[at] = sum / (counts[at]! || 1); });
  const mean = small.reduce((sum, value) => sum + value, 0) / small.length;
  const length = Math.sqrt(small.reduce((sum, value) => sum + (value - mean) ** 2, 0)) || 1;
  return small.map((value) => (value - mean) / length);
}

const scaled = ({ x, y, width, height }: Box, scale: number): Box => ({ x: x * scale, y: y * scale, width: width * scale, height: height * scale });
/** 遮住已經列為文字不同的地方。每個字的位置是估的，外面多留一點（單位是點），字的邊緣才不會又算成畫面不同。 */
function covered(box: Box, scale: number): Box {
  const around = 1.5 + Math.min(4, Math.max(box.width, box.height) * 0.3);
  return scaled({ x: box.x - around, y: box.y - around, width: box.width + around * 2, height: box.height + around * 2 }, scale);
}

/**
 * 比較兩份 PDF。文字很快就有結果，先用 `onText` 交出去，再逐頁比對圖片與線條。
 * `onProgress` 的 `stage`：正在讀文字，或正在比畫面。
 */
export async function comparePdfs(
  old: Source, fresh: Source, { signal, measure, onProgress, onText }: {
    signal: AbortSignal; measure?: Measure; onProgress: (percent: number, stage: 'text' | 'look') => void; onText: (result: CompareResult) => void;
  },
): Promise<CompareResult> {
  const total = old.pageCount + fresh.pageCount;
  let read = 0;
  const step = () => onProgress(Math.floor((++read / total) * 30), 'text');
  let [oldPages, newPages] = [await readAll(old, signal, step), await readAll(fresh, signal, step)];
  const textless = [oldPages, newPages].map((pages) => pages.flatMap(({ text }, page) => (text.lines.length ? [] : [page])));
  const [oldScan, newScan] = [textless[0]!.length === oldPages.length, textless[1]!.length === newPages.length];
  const scanned = oldScan ? newScan ? 'both' as const : 'old' as const : newScan ? 'new' as const : null;
  if (scanned) {
    // 另一份有文字也比不了，兩份都只看畫面。
    const forget = (page: ComparePage): ComparePage => ({ ...page, pieces: [], text: { ...page.text, lines: [] } });
    [oldPages, newPages] = [oldPages.map(forget), newPages.map(forget)];
  }
  const scans = scanned ? [[...oldPages.keys()], [...newPages.keys()]] as const : textless as [number[], number[]];
  let looks: ((one: number, other: number) => number) | undefined;
  // 掃描檔頁數一樣時照頁次比；不一樣時才要先找出多了哪一頁。
  if (scans[0].length && scans[1].length && oldPages.length !== newPages.length) {
    const seen: Array<Map<number, Float32Array>> = [];
    for (const [index, source] of [old, fresh].entries()) {
      const found = new Map<number, Float32Array>();
      for (const page of scans[index]!) {
        const { width } = (index ? newPages : oldPages)[page]!.size;
        found.set(page, glance(await source.pixels(page, (GLANCE.width * 4 * 72) / width, signal)));
      }
      seen.push(found);
    }
    looks = (one, other) => {
      const [a, b] = [seen[0]!.get(one)!, seen[1]!.get(other)!];
      const alike = a.reduce((sum, value, at) => sum + value * b[at]!, 0);
      return alike > 0.6 ? alike : 0;
    };
  }
  signal.throwIfAborted();
  const { differences, pairs, oldText, newText, match, others } = comparePages(oldPages, newPages, { measure, looks });
  const pairOf = (difference: Difference) => {
    const place = (side: 'old' | 'new') => (difference[side][0] ? pairs.findIndex((pair) => pair[side] === difference[side][0]!.page) : -1);
    return difference.new.length && !difference.new[0]!.caret ? place('new') : difference.old.length ? place('old') : place('new');
  };
  const finish = (more: Array<{ pair: number; difference: Difference }>): CompareResult => {
    const all = [...differences.map((difference) => ({ pair: difference.repeats ? Infinity : pairOf(difference), difference })), ...more].sort((a, b) => a.pair - b.pair);
    return { pairs, scanned, differences: all.map(({ difference }) => difference), places: all.map(({ pair, difference }) => (Number.isFinite(pair) ? pair : Math.max(0, pairOf(difference)))) };
  };
  onText(finish([]));

  const found: Array<{ pair: number; difference: Difference }> = [];
  for (const [index, pair] of pairs.entries()) {
    onProgress(30 + Math.floor((index / pairs.length) * 70), 'look');
    if (pair.old === null || pair.new === null) {
      const side = pair.old === null ? 'new' : 'old';
      const page = pair[side]!;
      const { size } = (side === 'new' ? newPages : oldPages)[page]!;
      const mark = { page, box: { x: 0, y: 0, ...size } };
      // 有文字的頁面，文字已經標出來了。
      if (!(side === 'new' ? newText : oldText)[page]) found.push({ pair: index, difference: { kind: side === 'new' ? 'added' : 'removed', whole: true, before: '', after: '', lead: '', tail: '', old: [], new: [], [side]: [mark] } });
      continue;
    }
    const [one, other] = [oldPages[pair.old]!, newPages[pair.new]!];
    const { words } = match(pair.old, pair.new);
    // 沒有共同的文字時照紙張寬度對齊，掃描的解析度不同也能比。
    const dpi = words.length ? LOOK_DPI : (LOOK_DPI * one.size.width) / other.size.width;
    const before = await old.pixels(pair.old, LOOK_DPI, signal);
    const after = await fresh.pixels(pair.new, dpi, signal);
    signal.throwIfAborted();
    const hidden = { old: others('old', pair.old, pair.new).map((box) => covered(box, before.scale)), new: others('new', pair.new, pair.old).map((box) => covered(box, after.scale)) };
    const seen = compareLooks(before, after, words.map(([a, b]) => [scaled(a, before.scale), scaled(b, after.scale)] as const), hidden);
    const marks = (boxes: Box[], page: number, scale: number): PageMark[] => boxes.map(({ x, y, width, height }) => ({
      page, box: { x: x / scale - 1, y: y / scale - 1, width: width / scale + 2, height: height / scale + 2 },
    }));
    if (seen.old.length || seen.new.length) {
      found.push({ pair: index, difference: { kind: 'look', before: '', after: '', lead: '', tail: '', old: marks(seen.old, pair.old, before.scale), new: marks(seen.new, pair.new, after.scale) } });
    }
  }
  onProgress(100, 'look');
  return finish(found);
}
