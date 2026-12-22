import type { TargetOutcome } from '../types';

const MAX_QUALITY = 0.92;
/** 低於這個品質會出現明顯色塊，寧可縮小尺寸。 */
const MIN_QUALITY = 0.5;
const MIN_SIDE = 32;
const QUALITY_STEPS = 5;
const SHRINK_STEPS = 10;

interface Encoded {
  size: number;
}

export interface TargetRequest<T extends Encoded> {
  targetBytes: number;
  /** 有品質設定的格式（JPEG、WebP、AVIF）；無損格式只能靠縮小尺寸。 */
  lossy: boolean;
  longestSide: number;
  encode: (scale: number, quality: number) => Promise<T>;
}

export interface TargetResult<T> {
  output: T;
  scale: number;
  quality: number;
  reached: boolean;
}

/** 告訴使用者為了符合上限做了哪些調整。 */
export function describeTarget({ reached, quality, scale }: TargetOutcome): string {
  if (!reached) return '壓不到上限，這是最小的版本';
  const changes = [
    quality !== null && `品質 ${Math.round(quality * 100)}%`,
    scale < 1 && `尺寸縮為 ${Math.max(1, Math.round(scale * 100))}%`,
  ].filter(Boolean);
  return changes.join('，') || '符合上限';
}

/** 找出不超過目標大小的最好版本：先降品質，品質到底了才縮小尺寸。 */
export async function encodeToTarget<T extends Encoded>({
  targetBytes, lossy, longestSide, encode,
}: TargetRequest<T>): Promise<TargetResult<T>> {
  const attempt = async (scale: number, quality: number): Promise<TargetResult<T>> => {
    const output = await encode(scale, quality);
    return { output, scale, quality, reached: output.size <= targetBytes };
  };

  /** fits 已經符合；在它和最高品質之間找更好的版本。 */
  const improve = async (fits: TargetResult<T>): Promise<TargetResult<T>> => {
    let best = fits;
    let low = fits.quality;
    let high = MAX_QUALITY;
    for (let step = 0; step < QUALITY_STEPS && high - low > 0.02; step++) {
      const next = await attempt(best.scale, (low + high) / 2);
      if (next.reached) {
        best = next;
        low = next.quality;
      } else {
        high = next.quality;
      }
    }
    return best;
  };

  const full = await attempt(1, MAX_QUALITY);
  if (full.reached) return full;
  let current = lossy ? await attempt(1, MIN_QUALITY) : full;
  if (current.reached) return improve(current);

  const minScale = Math.min(1, MIN_SIDE / longestSide);
  for (let step = 0; step < SHRINK_STEPS && current.scale > minScale; step++) {
    // 檔案大小大致和面積成正比；多縮一點，避免停在差一點點的地方。
    const ratio = Math.min(0.9, Math.sqrt(targetBytes / current.output.size) * 0.97);
    current = await attempt(Math.max(minScale, current.scale * ratio), current.quality);
    if (current.reached) return lossy ? improve(current) : current;
  }
  return current;
}
