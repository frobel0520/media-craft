export const NOISE_LEVELS = [
  { id: 'light', title: '輕微', desc: '保留最多細節', strength: 0.45 },
  { id: 'normal', title: '一般', desc: '適合大多數影片', strength: 0.8 },
  { id: 'strong', title: '加強', desc: '顆粒很重時用，細節會變柔', strength: 1.4 },
] as const;
export type NoiseLevel = (typeof NOISE_LEVELS)[number]['id'];

/** 上下多看這麼多列；移動的東西才找得到前一格的位置，接縫也才看不出來。 */
const MARGIN = 32;
/** 每一段至少這麼高，切太細反而慢。 */
const SHORTEST = 160;
/** 切在這個倍數上，和比對的小塊對齊。 */
const UNIT = 16;

/** 負責 `top` 到 `bottom`，連同上下多看的部分是 `from` 到 `to`。 */
export interface Band { top: number; bottom: number; from: number; to: number }

/** 把畫面橫切成幾段，分給幾個 Worker 同時處理。 */
export function splitBands(height: number, workers: number): Band[] {
  const count = Math.max(1, Math.min(workers, Math.floor(height / SHORTEST)));
  const cut = (index: number) => (index === count ? height : Math.floor((height * index) / count / UNIT) * UNIT);
  return Array.from({ length: count }, (_, index) => {
    const [top, bottom] = [cut(index), cut(index + 1)];
    return { top, bottom, from: Math.max(0, top - MARGIN), to: Math.min(height, bottom + MARGIN) };
  });
}
