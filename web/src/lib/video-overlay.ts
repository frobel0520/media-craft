import { subtitlePainter, type Subtitles } from './subtitles';
import { markPainter, type VideoMark } from './video-mark';

/** 蓋在影片上的內容。 */
export interface VideoOverlays {
  /** 文字或商標。 */
  mark: VideoMark | null;
  subtitles: Subtitles | null;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface OverlayPainter {
  paint: (context: Context2D, timeSec: number) => void;
  /** 內容會改變的時間點。 */
  changes: number[];
}

/** 沒有要蓋的內容時回傳 null。時間以原本的影片為準；字幕在最上面。 */
export function overlayPainter({ mark, subtitles }: VideoOverlays, width: number, height: number): OverlayPainter | null {
  if (!mark && !subtitles) return null;
  const painters = [markPainter(mark, width, height), subtitles && subtitlePainter(subtitles, width, height)];
  return {
    paint(context, timeSec) {
      for (const paint of painters) paint?.(context, timeSec);
    },
    changes: [
      ...(mark ? [mark.startSec, mark.endSec] : []),
      ...(subtitles?.cues.flatMap(({ startSec, endSec }) => [startSec, endSec]) ?? []),
    ],
  };
}

/** 比這短的格不必切開，差一點點看不出來。 */
const LONG_FRAME_SEC = 0.1;

/**
 * 螢幕錄影在畫面沒變時，一格可能停好幾秒。中間有字幕要出現或消失時，要在那個時間切開，
 * 不然字幕會等到下一格才換。回傳每一段的開始時間，第一個是這一格原本的時間。
 */
export function splitFrame(startSec: number, durationSec: number, changes: readonly number[]): number[] {
  if (durationSec <= LONG_FRAME_SEC) return [startSec];
  const inside = changes.filter((at) => at > startSec + 0.02 && at < startSec + durationSec - 0.02);
  return [startSec, ...new Set(inside.sort((a, b) => a - b))];
}
