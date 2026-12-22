import type { Trim } from './collage';

const BUCKETS = 32;
/** 每列的特徵：平均亮度取樣，左右各略過 3%，避開捲軸。 */
const SIDE_MARGIN = 0.03;
/** JPEG 壓縮雜訊容許的亮度差。 */
const MAX_BUCKET_DIFFERENCE = 12;
const MAX_TOTAL_DIFFERENCE = 3 * BUCKETS;
/** 任何一格和上一列差這麼多，才算有文字或圖形的邊緣；空白列到處都一樣，不能當作依據。 */
const MIN_EDGE = 10;
/** 重複的部分至少要占畫面高度的這個比例，而且要有這麼多列邊緣。 */
const MIN_RUN = 0.1;
const MIN_EDGES = 10;
/** 不同的列超過這個比例時，重複的部分必須夠長，否則可能只是兩則相似的訊息。 */
const CLEAN = 0.02;
const LONG_RUN = 0.25;
/** 固定的標題列或輸入列各自最多占畫面的這個比例。 */
const MAX_FIXED = 0.3;
/** 另一個位置的吻合程度超過最佳位置的這個比例，就分不出哪個才對。 */
const AMBIGUOUS = 0.75;
const MAX_ANCHORS = 300;
const MAX_CANDIDATES = 60;
const MISMATCH_COST = 1.5;
const BLANK_SCORE = 0.05;

export interface RowSignature {
  width: number;
  height: number;
  /** 每列 32 個亮度值。 */
  rows: Uint8Array;
}

export function readRowSignature(rgba: Uint8ClampedArray, width: number, height: number): RowSignature {
  const rows = new Uint8Array(height * BUCKETS);
  const left = Math.floor(width * SIDE_MARGIN);
  const span = width - left * 2;
  const edges = Array.from({ length: BUCKETS + 1 }, (_, bucket) => left + Math.floor((span * bucket) / BUCKETS));
  for (let y = 0; y < height; y++) {
    for (let bucket = 0; bucket < BUCKETS; bucket++) {
      let sum = 0;
      const end = Math.max(edges[bucket + 1], edges[bucket] + 1);
      for (let x = edges[bucket]; x < end; x++) {
        const at = (y * width + x) * 4;
        sum += rgba[at] * 77 + rgba[at + 1] * 150 + rgba[at + 2] * 29;
      }
      rows[y * BUCKETS + bucket] = sum / (end - edges[bucket]) / 256;
    }
  }
  return { width, height, rows };
}

function sameRow(a: RowSignature, rowA: number, b: RowSignature, rowB: number): boolean {
  let total = 0;
  for (let bucket = 0; bucket < BUCKETS; bucket++) {
    const difference = Math.abs(a.rows[rowA * BUCKETS + bucket] - b.rows[rowB * BUCKETS + bucket]);
    total += difference;
    if (difference > MAX_BUCKET_DIFFERENCE || total > MAX_TOTAL_DIFFERENCE) return false;
  }
  return true;
}

function findEdges({ rows, height }: RowSignature): boolean[] {
  return Array.from({ length: height }, (_, y) => {
    if (y === 0) return false;
    for (let bucket = 0; bucket < BUCKETS; bucket++) {
      if (Math.abs(rows[y * BUCKETS + bucket] - rows[(y - 1) * BUCKETS + bucket]) >= MIN_EDGE) return true;
    }
    return false;
  });
}

type Run = { start: number; end: number; shift: number; score: number; matched: number; mismatched: number };

/**
 * 找出兩張連續截圖重複的部分，回傳上一張要從下面裁掉、下一張要從上面裁掉多少像素。
 * 截圖通常有固定的標題列與輸入列，而且可能是半透明的，所以只要求重複內容的兩端夠靠近畫面邊緣。
 * 接錯會讓內容不見，因此只要有疑慮就不接。
 */
export function findOverlap(above: RowSignature, below: RowSignature): { bottom: number; top: number } | null {
  if (above.width !== below.width) return null;
  const edges = findEdges(below);
  const anchors = edges.flatMap((edge, y) => (edge ? [y] : []));
  if (anchors.length < MIN_EDGES) return null;
  const step = Math.max(1, anchors.length / MAX_ANCHORS);
  const sampled = Array.from({ length: Math.floor(anchors.length / step) }, (_, index) => anchors[Math.floor(index * step)]);

  // 先只比對有邊緣的列，挑出幾個可能的捲動距離，再逐列檢查。
  const candidates: Array<{ shift: number; hits: number }> = [];
  for (let shift = 1; shift < above.height; shift++) {
    let hits = 0;
    for (const y of sampled) if (y + shift < above.height && sameRow(above, y + shift, below, y)) hits++;
    if (hits > 0) candidates.push({ shift, hits });
  }
  const runs = candidates.sort((a, b) => b.hits - a.hits).slice(0, MAX_CANDIDATES)
    .flatMap(({ shift }) => bestRun(above, below, edges, shift) ?? [])
    .sort((a, b) => b.score - a.score);
  const [best] = runs;
  if (!best || best.end - best.start < above.height * (best.mismatched > best.matched * CLEAN ? LONG_RUN : MIN_RUN)) return null;
  if (best.start > below.height * MAX_FIXED || above.height - best.shift - best.end > above.height * MAX_FIXED) return null;
  if (runs.some(({ shift, score }) => Math.abs(shift - best.shift) > 3 && score > best.score * AMBIGUOUS)) return null;
  // 沒有捲動的兩張截圖大部分內容都在原位。
  const still = bestRun(above, below, edges, 0);
  if (still && still.score > best.score && still.end - still.start > below.height / 2) return null;
  // 切在重複部分的中間，避開標題列下緣常見的陰影或透出的內容。
  const seam = Math.floor((best.start + best.end) / 2);
  return { bottom: above.height - (seam + best.shift), top: seam };
}

/** 固定捲動距離時，最長的一段相同內容；中間可以有少數不同的列，例如浮動的日期。 */
function bestRun(above: RowSignature, below: RowSignature, edges: boolean[], shift: number): Run | null {
  const rows = Math.min(below.height, above.height - shift);
  let best = { start: 0, end: 0, score: 0, matched: 0, mismatched: 0 };
  let [start, score, matched, mismatched] = [0, 0, 0, 0];
  for (let y = 0; y < rows; y++) {
    if (sameRow(above, y + shift, below, y)) {
      score += edges[y] ? 1 : BLANK_SCORE;
      if (edges[y]) matched++;
    } else {
      score -= MISMATCH_COST;
      mismatched++;
    }
    if (score <= 0) [start, score, matched, mismatched] = [y + 1, 0, 0, 0];
    else if (score > best.score) best = { start, end: y + 1, score, matched, mismatched };
  }
  return best.matched >= MIN_EDGES ? { ...best, shift } : null;
}

/** 依目前的順序接合每一對相鄰的截圖。 */
export function trimOverlaps(images: ReadonlyArray<RowSignature | null>, find = findOverlap): { trims: Trim[]; joined: number } {
  const trims = images.map((): Trim => ({ top: 0, bottom: 0 }));
  let joined = 0;
  for (let index = 1; index < images.length; index++) {
    const [above, below] = [images[index - 1], images[index]];
    const overlap = above && below && find(above, below);
    // 上一張至少要留下一列，否則順序可能不對，不接合。
    if (!overlap || above.height - trims[index - 1].top - overlap.bottom < 1 || below.height - overlap.top < 1) continue;
    trims[index - 1].bottom = overlap.bottom;
    trims[index].top = overlap.top;
    joined++;
  }
  return { trims, joined };
}
