/** 開頭漸漸出現、結尾漸漸消失，時間以輸出的影片為準。 */
export interface FadeTimes {
  /** 0 是不淡入。 */
  inSec: number;
  /** 0 是不淡出。 */
  outSec: number;
}

export interface VideoFade extends FadeTimes {
  /** 從這個顏色出現，最後變回這個顏色。 */
  color: string;
}

export const FADE_SECONDS = [0, 0.5, 1, 2, 3] as const;

/** 停在畫面上很久的一格要切開，才會慢慢變化。 */
const STEP_SEC = 1 / 30;

/** 片段比淡入加淡出還短時，兩邊等比例縮短。 */
function fitFade({ inSec, outSec }: FadeTimes, totalSec: number): FadeTimes {
  const fit = Math.min(1, totalSec / (inSec + outSec || 1));
  return { inSec: inSec * fit, outSec: outSec * fit };
}

/** 畫面的不透明度或聲音的音量，0 到 1。`untilSec` 是這一格結束的時間，最後一格才會完全消失。 */
export function fadeLevel(fade: FadeTimes, atSec: number, totalSec: number, untilSec = atSec): number {
  const { inSec, outSec } = fitFade(fade, totalSec);
  return Math.max(0, Math.min(1, inSec > 0 ? atSec / inSec : 1, outSec > 0 ? (totalSec - untilSec) / outSec : 1));
}

export interface FadePainter {
  paint: (context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, atSec: number, untilSec: number) => void;
  /** 畫面要更新的時間點。 */
  changes: number[];
}

/** 依序畫好幾種；全部都沒有時回傳 null。 */
export function joinPainters(...painters: ReadonlyArray<FadePainter | null>): FadePainter | null {
  const used = painters.filter((painter) => painter !== null);
  if (used.length < 2) return used[0] ?? null;
  return {
    paint(context, atSec, untilSec) {
      for (const { paint } of used) paint(context, atSec, untilSec);
    },
    changes: used.flatMap(({ changes }) => changes),
  };
}

/** 沒有淡入也沒有淡出時回傳 null。 */
export function fadePainter(fade: VideoFade | null | undefined, totalSec: number): FadePainter | null {
  if (!fade || !(fade.inSec > 0 || fade.outSec > 0)) return null;
  const { inSec, outSec } = fitFade(fade, totalSec);
  const steps = (from: number, length: number) => Array.from({ length: Math.ceil(length / STEP_SEC) }, (_, index) => from + index * STEP_SEC);
  return {
    paint(context, atSec, untilSec) {
      const level = fadeLevel(fade, atSec, totalSec, untilSec);
      if (level === 1) return;
      context.save();
      context.globalAlpha = 1 - level;
      context.fillStyle = fade.color;
      context.fillRect(0, 0, context.canvas.width, context.canvas.height);
      context.restore();
    },
    changes: [...steps(0, inSec), ...(inSec > 0 ? [inSec] : []), ...steps(totalSec - outSec, outSec)],
  };
}

/** 調整一小段聲音的音量，直接改在 `planes` 上；`atSec` 是這一段在輸出裡從幾秒開始。 */
export function fadePlanes(planes: readonly Float32Array[], fade: FadeTimes, atSec: number, sampleRate: number, totalSec: number): void {
  const frames = planes[0]?.length ?? 0;
  if (fadeLevel(fade, atSec, totalSec) === 1 && fadeLevel(fade, atSec + frames / sampleRate, totalSec) === 1) return;
  for (let index = 0; index < frames; index++) {
    const level = fadeLevel(fade, atSec + index / sampleRate, totalSec);
    if (level < 1) for (const plane of planes) plane[index]! *= level;
  }
}
