/** 指定大小時，畫質從最好到最差分成幾級。相鄰兩級的檔案大約差兩成。 */
export const PDF_TARGET_STEPS = 24;
const BEST = { dpi: 200, quality: 0.85 };
const WORST = { dpi: 60, quality: 0.35 };

/** 第幾級的解析度與品質；0 最好。 */
export function settingAt(step: number): { dpi: number; quality: number } {
  const along = step / (PDF_TARGET_STEPS - 1);
  return {
    dpi: Math.round(BEST.dpi * (WORST.dpi / BEST.dpi) ** along),
    quality: BEST.quality + (WORST.quality - BEST.quality) * along,
  };
}

interface Search {
  steps: number;
  budget: number;
  /** 用幾張圖片估計這一級的總大小，級數越大越小。 */
  estimate: (step: number) => Promise<number>;
  /** 整份試做。超過上限就可以提早停；ratio 是做過的部分裡，實際大小是估計的幾倍。 */
  measure: (step: number) => Promise<{ fits: boolean; ratio: number }>;
}

/** 找出放得進上限的最好一級；最差的一級也放不下時是 null。整份試做很花時間，所以先用估計值挑。 */
export async function bestStep({ steps, budget, estimate, measure }: Search): Promise<number | null> {
  let fits = steps;
  let fails = -1;
  let ratio = 1;
  while (fits - fails > 1) {
    let low = fails + 1;
    let high = fits;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (await estimate(middle) * ratio <= budget) high = middle;
      else low = middle + 1;
    }
    // 估計其他的都放不下：已經有放得下的就用它，還沒有就試最小的一級。
    if (low === fits && fits < steps) break;
    const step = Math.min(low, steps - 1);
    const result = await measure(step);
    if (result.ratio > 0) ratio = result.ratio;
    if (result.fits) fits = step;
    else fails = step;
  }
  return fits < steps ? fits : null;
}
