/** 對應 Rust 的 GifCompressOptions。 */
export interface GifSettings {
  /** 0 代表維持原寬度。 */
  maxWidth: number;
  colors: number;
  frameStep: number;
  tolerance: number;
}

export interface GifInfo {
  width: number;
  height: number;
  frames: number;
  durationMs: number;
  /** 有透明的地方；合成的 GIF 沒有這一項。 */
  transparent?: boolean;
}

export const describeGif = ({ width, height, frames, durationMs }: GifInfo) =>
  `${width} × ${height} · ${frames} 張影格 · ${(durationMs / 1000).toFixed(1)} 秒`;

export interface GifTargetResult<T> {
  output: T;
  settings: GifSettings;
  reached: boolean;
}

/** 由好到差；先降畫質，仍然太大才縮小尺寸。 */
const QUALITY_STEPS = [
  { colors: 256, tolerance: 0 },
  { colors: 192, tolerance: 4 },
  { colors: 128, tolerance: 8 },
  { colors: 64, tolerance: 14 },
] as const;
const RESIZE_QUALITY = QUALITY_STEPS[2];
const MAX_RESIZE_ATTEMPTS = 5;
const MIN_WIDTH = 32;

/**
 * 找出不超過目標大小、畫質盡量好的設定。`compress` 是實際壓縮一次，成本很高，
 * 所以用上一次的結果推估下一次的寬度，最多壓縮 8 次。
 */
export function compressToTarget<T extends { byteLength: number }>(
  targetBytes: number,
  sourceWidth: number,
  frameStep: number,
  compress: (settings: GifSettings) => T,
): GifTargetResult<T> {
  const attempt = (quality: { colors: number; tolerance: number }, maxWidth: number) => {
    const settings: GifSettings = { ...quality, maxWidth, frameStep };
    const output = compress(settings);
    return { output, settings, reached: output.byteLength <= targetBytes };
  };

  const best = attempt(QUALITY_STEPS[0], 0);
  if (best.reached) return best;
  const lowest = attempt(QUALITY_STEPS[3], 0);
  if (lowest.reached) {
    for (const quality of [QUALITY_STEPS[1], QUALITY_STEPS[2]]) {
      const candidate = attempt(quality, 0);
      if (candidate.reached) return candidate;
    }
    return lowest;
  }

  let smallest: GifTargetResult<T> = lowest;
  let fitting: GifTargetResult<T> | null = null;
  let tooWide = sourceWidth;
  let fits = 0;
  let width = Math.floor(sourceWidth * Math.sqrt(targetBytes / lowest.output.byteLength) * 0.9);
  for (let count = 0; count < MAX_RESIZE_ATTEMPTS; count++) {
    width = Math.max(MIN_WIDTH, Math.min(width, tooWide - 1));
    if (width <= fits || width >= tooWide) break;
    const candidate = attempt(RESIZE_QUALITY, width);
    if (candidate.output.byteLength < smallest.output.byteLength) smallest = candidate;
    if (candidate.reached) {
      fitting = candidate;
      fits = width;
      if (candidate.output.byteLength >= targetBytes * 0.85) break;
    } else {
      tooWide = width;
      if (width === MIN_WIDTH) break;
    }
    // 檔案大小大致與面積成正比；留 5% 空間，下一次比較容易落在目標內。
    width = Math.floor(width * Math.sqrt((targetBytes * 0.95) / candidate.output.byteLength));
  }
  return fitting ?? smallest;
}
