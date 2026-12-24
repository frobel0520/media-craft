import type { Box } from './crop-box';
import { VIDEO_OUTPUT_FORMATS } from './video-compress';

/** 對應 Rust 的 GifEditOptions。 */
export interface GifEdit {
  /** null 是整個畫面。 */
  area: Box | null;
  order: 'forward' | 'backward' | 'both';
  speed: number;
}

export const GIF_ORDERS = [
  { id: 'forward', label: '照原本的順序' },
  { id: 'backward', label: '倒著播' },
  { id: 'both', label: '播完再倒回來' },
] as const satisfies readonly { id: GifEdit['order']; label: string }[];

export const GIF_SPEEDS = [
  { value: 0.25, label: '0.25x' },
  { value: 0.5, label: '0.5x（慢動作）' },
  { value: 0.75, label: '0.75x' },
  { value: 1, label: '1x（原速）' },
  { value: 1.25, label: '1.25x' },
  { value: 1.5, label: '1.5x' },
  { value: 2, label: '2x（快轉）' },
  { value: 3, label: '3x' },
] as const;

export const GIF_VIDEO_FORMATS = VIDEO_OUTPUT_FORMATS.filter(({ id }) => id === 'mp4-h264' || id === 'webm-vp9');

/** GIF 會自己重播，影片不會；短的動圖可以重複幾次。 */
export const GIF_VIDEO_TIMES = [1, 2, 3, 5, 10] as const;

/** 一格停很久時拆成幾格一樣的畫面，每格不超過這麼久（1/100 秒）。影格率太低的影片，有些軟體和網站播不好。 */
const LONGEST_FRAME = 4;

/** GIF 的一格在影片裡拆成幾格，每格的開始時間與長度（秒）。長度加起來和原本完全一樣。 */
export function splitDelay(start: number, delay: number): { timestamp: number; duration: number }[] {
  const parts = Math.ceil(delay / LONGEST_FRAME);
  return Array.from({ length: parts }, (_, part) => ({ timestamp: (start + (delay * part) / parts) / 100, duration: delay / parts / 100 }));
}

/** 細點混色的畫面很難壓縮，給得比一般影片多。 */
export const gifVideoBitrate = (width: number, height: number) => Math.max(500_000, Math.round(width * height * 30 * 0.25));
