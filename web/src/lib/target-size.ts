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
export function describeTarget({ reached, quality, colors, scale }: TargetOutcome): string {
  if (!reached) return '壓不到上限，這是最小的版本';
  const changes = [
    quality !== null && `品質 ${Math.round(quality * 100)}%`,
    colors !== null && `減為 ${colors} 色`,
    scale < 1 && `尺寸縮為 ${Math.max(1, Math.round(scale * 100))}%`,
  ].filter(Boolean);
  return changes.join('，') || '符合上限';
}

/** 檔案大小大致和面積成正比；多縮一點，避免停在差一點點的地方。 */
const smallerScale = (scale: number, size: number, targetBytes: number, longestSide: number) => (
  Math.max(Math.min(1, MIN_SIDE / longestSide), scale * Math.min(0.9, Math.sqrt(targetBytes / size) * 0.97)));

/** 找出不超過目標大小的最好版本：先降品質，品質到底了才縮小尺寸。 */
export async function encodeToTarget<T extends Encoded>({
  targetBytes, longestSide, encode,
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
  let current = await attempt(1, MIN_QUALITY);
  if (current.reached) return improve(current);

  for (let step = 0; step < SHRINK_STEPS; step++) {
    const scale = smallerScale(current.scale, current.output.size, targetBytes, longestSide);
    if (scale >= current.scale) break;
    current = await attempt(scale, current.quality);
    if (current.reached) return improve(current);
  }
  return current;
}

/** 依序嘗試的顏色數；再少就會看出明顯的雜點，寧可縮小尺寸。 */
const COLOR_STEPS = [256, 128, 64];

/** 超過上限這麼多倍時，多留幾種顏色也不可能符合，不必每一種都試。 */
const FAR_OVER = 8;

/** 沒有品質設定的格式：先減少顏色，還是太大才縮小尺寸。`encode` 的 `colors` 是 null 時不減少；`start` 是一開始的比例。 */
export async function encodeColorsToTarget<T extends Encoded>({ targetBytes, longestSide, start = 1, encode }: {
  targetBytes: number;
  longestSide: number;
  start?: number;
  encode: (scale: number, colors: number | null) => Promise<T>;
}): Promise<{ output: T; scale: number; reached: boolean }> {
  const attempt = async (scale: number, colors: number | null) => {
    const output = await encode(scale, colors);
    return { output, scale, reached: output.size <= targetBytes };
  };
  let current = await attempt(start, null);
  for (const colors of current.output.size > targetBytes * FAR_OVER ? COLOR_STEPS.slice(-1) : COLOR_STEPS) {
    if (current.reached) return current;
    current = await attempt(start, colors);
  }
  for (let step = 0; step < SHRINK_STEPS && !current.reached; step++) {
    const scale = smallerScale(current.scale, current.output.size, targetBytes, longestSide);
    if (scale >= current.scale) break;
    current = await attempt(scale, COLOR_STEPS.at(-1)!);
  }
  return current;
}
