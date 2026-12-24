import type { Size } from './crop-box';
import { subtitlePainter, type Subtitles } from './subtitles';
import type { VideoTransform } from './video-compress';
import { markPainter, type VideoMark } from './video-mark';
import { hiddenDuring, redactSpots, type VideoRedaction } from './video-redact';

/** 蓋在影片上的內容。 */
export interface VideoOverlays {
  /** 要遮住的地方。 */
  redactions: readonly VideoRedaction[];
  /** 文字或商標。 */
  mark: VideoMark | null;
  subtitles: Subtitles | null;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface OverlayPainter {
  /** `shown` 是這一格畫面原本出現的時間；一格可能分成好幾段輸出，遮住的地方要看整格。 */
  paint: (context: Context2D, timeSec: number, shown?: { fromSec: number; toSec: number }) => void;
  /** 文字與字幕會改變的時間點。 */
  changes: number[];
}

/**
 * 沒有要蓋的內容時回傳 null。時間以原本的影片為準；先遮再放文字，字幕在最上面。
 * `source` 是原本畫面的大小，`output` 是輸出的大小。
 */
export function overlayPainter({ redactions, mark, subtitles, ...transform }: VideoOverlays & VideoTransform, source: Size, output: Size): OverlayPainter | null {
  if (!redactions.length && !mark && !subtitles) return null;
  const { width, height } = output;
  const spots = redactSpots(redactions, source, transform, output);
  const painters = [markPainter(mark, width, height), subtitles && subtitlePainter(subtitles, width, height)];
  return {
    paint(context, timeSec, { fromSec, toSec } = { fromSec: timeSec, toSec: timeSec }) {
      for (const { item, draw } of spots) if (hiddenDuring(item, fromSec, toSec)) draw(context);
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
