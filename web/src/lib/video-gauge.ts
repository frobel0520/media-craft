import type { Span, Timeline } from './cuts';
import type { FadePainter } from './video-fade';
import { watermarkAnchors, type WatermarkPosition } from './watermark';

/** 畫面上的時間：倒數到 0，或從 0 開始計時。 */
export interface VideoClock {
  kind: 'down' | 'up';
  style: ClockStyle;
  color: string;
  /** 字的高度占畫面短邊的百分之幾。 */
  scale: number;
  position: Exclude<WatermarkPosition, 'tile'>;
  /** 字的後面墊一塊半透明的深色。 */
  backing: boolean;
}

export type ClockStyle = 'clock' | 'seconds' | 'tenths';

/** 沿著畫面邊緣的進度條，從整部影片的開頭走到結尾。 */
export interface VideoBar {
  edge: 'bottom' | 'top';
  color: string;
  /** 占畫面短邊的百分之幾。 */
  thickness: number;
}

/** 時間以輸出的影片為準：變速、剪掉中間或倒著播之後，數字還是一秒走一秒。 */
export interface VideoGauge {
  /** 只在 `span` 這段時間出現。 */
  clock: (VideoClock & { span: Span }) | null;
  bar: VideoBar | null;
}

/** 使用者選的內容；`range` 是原本影片的時間，沒有選就是整部。 */
export interface GaugeChoice {
  clock: (VideoClock & { range: Span | null }) | null;
  bar: VideoBar | null;
}

export const CLOCK_STYLES: ReadonlyArray<{ id: ClockStyle; label: string }> = [
  { id: 'clock', label: '分:秒（0:05）' }, { id: 'seconds', label: '只有秒數（5）' }, { id: 'tenths', label: '到 0.1 秒（0:05.0）' },
];

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 每一格的時間會差一點點，例如 0.9999 秒其實是第 1 秒。 */
const EDGE_SEC = 0.002;
/** 停在畫面上很久的一格要切開，進度條才會前進；不必比這更密。 */
const BAR_STEP_SEC = 1 / 15;

/** 選的時間換成輸出的時間，整部時結束的時間是 Infinity；倒著播時頭尾對調，數字仍然照播放的順序走。都不加時回傳 null。 */
export function resolveGauge({ clock, bar }: GaugeChoice, timeline: Timeline, speed: number, backward = false): VideoGauge | null {
  if (!clock) return bar && { clock: null, bar };
  const { range, ...look } = clock;
  // 播完再倒回來時，完整的一輪比片段長，所以「整部」不在這裡決定到幾秒。
  if (!range) return { clock: { ...look, span: { startSec: 0, endSec: Infinity } }, bar };
  const total = timeline.length / speed;
  const [startSec, endSec] = [timeline.toOutput(range.startSec) / speed, timeline.toOutput(range.endSec) / speed];
  return { clock: { ...look, span: backward ? { startSec: total - endSec, endSec: total - startSec } : { startSec, endSec } }, bar };
}

/** 顯示的文字。倒數時最後一秒是 1，計時從 0 開始。 */
export function clockText({ kind, style }: Pick<VideoClock, 'kind' | 'style'>, { startSec, endSec }: Span, atSec: number): string {
  const unit = style === 'tenths' ? 10 : 1;
  const passed = Math.max(0, atSec - startSec) + EDGE_SEC;
  const ticks = Math.max(0, kind === 'up' ? Math.floor(passed * unit) : Math.ceil((endSec - startSec - passed) * unit));
  if (style === 'seconds') return String(ticks);
  const seconds = Math.floor(ticks / unit);
  const [hours, minutes, rest] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, String(seconds % 60).padStart(2, '0')];
  return `${hours ? `${hours}:${String(minutes).padStart(2, '0')}` : minutes}:${rest}${unit === 10 ? `.${ticks % 10}` : ''}`;
}

const barHeight = (bar: VideoBar | null, width: number, height: number) => (bar ? Math.max(2, Math.round((Math.min(width, height) * bar.thickness) / 100)) : 0);

/** 數字寬度不同，照一般的方式排，跳秒時會左右晃；所以每個數字都占一樣寬。回傳畫一次的方法。 */
function clockDrawer(measure: Context2D, clock: VideoClock, longest: string, width: number, height: number, bar: VideoBar | null) {
  const size = Math.max(8, Math.round((Math.min(width, height) * clock.scale) / 100));
  const font = `700 ${size}px system-ui, -apple-system, "Segoe UI", "Noto Sans TC", sans-serif`;
  measure.save();
  measure.font = font;
  const digit = Math.max(...Array.from('0123456789', (each) => measure.measureText(each).width));
  const mark = Math.max(measure.measureText(':').width, measure.measureText('.').width);
  measure.restore();
  const cell = (each: string) => (each === ':' || each === '.' ? mark : digit);
  const widthOf = (text: string) => Array.from(text, cell).reduce((sum, each) => sum + each, 0);
  const pad = clock.backing ? size * 0.35 : 0;
  const box = { width: widthOf(longest) + pad * 2, height: size + pad, gap: 0, margin: Math.round(size * 0.5) };
  const { x, y } = watermarkAnchors(width, height, box, clock.position)[0]!;
  // 進度條在同一邊時讓開，才不會疊在一起。
  const away = clock.position.startsWith(bar?.edge ?? 'none') ? barHeight(bar, width, height) * (bar!.edge === 'top' ? 1 : -1) : 0;
  return (context: Context2D, text: string) => {
    context.save();
    context.translate(x, y + away);
    if (clock.backing) {
      context.fillStyle = 'rgba(0, 0, 0, 0.55)';
      context.beginPath();
      context.roundRect(-box.width / 2, -box.height / 2, box.width, box.height, box.height * 0.25);
      context.fill();
    } else {
      context.shadowColor = 'rgba(0, 0, 0, 0.45)';
      context.shadowBlur = Math.max(1, size / 10);
    }
    context.font = font;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillStyle = clock.color;
    let left = -widthOf(text) / 2;
    for (const each of text) {
      context.fillText(each, left + cell(each) / 2, size * 0.04);
      left += cell(each);
    }
    context.restore();
  };
}

export interface GaugePainter extends FadePainter {
  /** 這段時間畫出來的內容有沒有變；預覽用來省掉重畫。 */
  stateAt: (atSec: number, untilSec: number) => string;
}

/** 都沒有要畫時回傳 null。`totalSec` 是輸出多長。 */
export function gaugePainter(gauge: VideoGauge | null | undefined, totalSec: number, { width, height }: { width: number; height: number }): GaugePainter | null {
  if (!gauge || !(gauge.clock || gauge.bar) || !(totalSec > 0)) return null;
  const { clock, bar } = gauge;
  const span = clock && { startSec: Math.max(0, clock.span.startSec), endSec: Math.min(totalSec, clock.span.endSec) };
  const shows = clock && span && span.endSec > span.startSec;
  const thick = barHeight(bar, width, height);
  let drawClock: ReturnType<typeof clockDrawer> | null = null;

  const textAt = (atSec: number) => (shows && atSec + EDGE_SEC >= span.startSec && atSec + EDGE_SEC < span.endSec ? clockText(clock, span, atSec) : '');
  const filledAt = (untilSec: number) => (bar ? Math.round(width * Math.min(1, Math.max(0, untilSec / totalSec))) : 0);

  const changes: number[] = [];
  if (shows) {
    const step = clock.style === 'tenths' ? 0.1 : 1;
    // 倒數是從結尾往回數，剩下的不是整數秒時，跳秒的時間要從結尾算。
    const from = clock.kind === 'down' ? span.endSec : span.startSec;
    for (let index = 0; index * step <= span.endSec - span.startSec; index++) changes.push(from + (clock.kind === 'down' ? -index : index) * step);
    changes.push(span.startSec, span.endSec);
  }
  if (bar) {
    const step = Math.max(BAR_STEP_SEC, totalSec / width);
    for (let at = step; at < totalSec; at += step) changes.push(at);
  }

  return {
    changes,
    stateAt: (atSec, untilSec) => `${textAt(atSec)}|${filledAt(untilSec)}`,
    paint(context, atSec, untilSec) {
      if (bar) {
        const y = bar.edge === 'top' ? 0 : height - thick;
        context.save();
        context.fillStyle = 'rgba(0, 0, 0, 0.35)';
        context.fillRect(0, y, width, thick);
        context.fillStyle = bar.color;
        context.fillRect(0, y, filledAt(untilSec), thick);
        context.restore();
      }
      const text = textAt(atSec);
      if (!text) return;
      drawClock ??= clockDrawer(context, clock!, clockText(clock!, span!, clock!.kind === 'down' ? span!.startSec : span!.endSec - EDGE_SEC), width, height, bar);
      drawClock(context, text);
    },
  };
}
