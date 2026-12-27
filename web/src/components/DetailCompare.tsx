import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Size } from '../lib/crop-box';
import { SplitCompare } from './SplitCompare';

/** 看得到的範圍；一點對一點，雜訊才看得出來。 */
const VIEW = { width: 480, height: 300 };
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const clamp = (value: number, last: number) => Math.min(Math.max(0, last), Math.max(0, Math.round(value)));

type Paint = (context: CanvasRenderingContext2D, area: { x: number; y: number } & Size) => void;

interface DetailCompareProps {
  /** 整張的大小；還沒準備好時是 null。 */
  full: Size | null;
  /** 畫出處理前的那一小塊；換了內容才換函式。 */
  before: Paint | null;
  after: Paint | null;
  beforeLabel: string;
  afterLabel: string;
  /** 給螢幕閱讀器的說明，例如「去雜訊後的圖片」。 */
  afterName: string;
}

/** 處理前後的比較。只看原尺寸的一小塊，拖曳可以看別的地方。 */
export function DetailCompare({ full: whole, before, after, beforeLabel, afterLabel, afterName }: DetailCompareProps) {
  const left = useRef<HTMLCanvasElement>(null);
  const right = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; scale: number } | null>(null);
  /** 看得到的範圍的中心，0 到 1。 */
  const [center, setCenter] = useState({ x: 0.5, y: 0.5 });

  const full = whole ?? VIEW;
  const [width, height] = [Math.min(VIEW.width, full.width), Math.min(VIEW.height, full.height)];
  const [x, y] = [clamp(center.x * full.width - width / 2, full.width - width), clamp(center.y * full.height - height / 2, full.height - height)];
  const movable = full.width > width || full.height > height;

  useLayoutEffect(() => {
    const context = left.current?.getContext('2d');
    if (!before || !context) return;
    [context.canvas.width, context.canvas.height] = [width, height];
    before(context, { x, y, width, height });
  }, [before, x, y, width, height]);

  useEffect(() => {
    const context = right.current?.getContext('2d');
    if (!after || !context) return;
    // 拖曳時一格一格來，來不及算的就跳過。
    const frame = requestAnimationFrame(() => {
      [context.canvas.width, context.canvas.height] = [width, height];
      after(context, { x, y, width, height });
    });
    return () => cancelAnimationFrame(frame);
  }, [after, x, y, width, height]);

  const moveTo = (toX: number, toY: number) => setCenter({
    x: (clamp(toX, full.width - width) + width / 2) / full.width, y: (clamp(toY, full.height - height) + height / 2) / full.height,
  });

  function begin(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || !movable) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const shown = event.currentTarget.getBoundingClientRect();
    drag.current = { x: event.clientX, y: event.clientY, left: x, top: y, scale: Math.max(width / shown.width, height / shown.height) };
  }

  function follow(event: PointerEvent<HTMLElement>) {
    const from = drag.current;
    if (from) moveTo(from.left - (event.clientX - from.x) * from.scale, from.top - (event.clientY - from.y) * from.scale);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const arrow = ARROWS[event.key];
    if (!arrow || !movable) return;
    event.preventDefault();
    moveTo(x + arrow[0] * width / 2, y + arrow[1] * height / 2);
  }

  const stop = () => { drag.current = null; };
  return (
    <SplitCompare beforeLabel={beforeLabel} afterLabel={afterLabel} tip={movable ? '原尺寸，拖曳看別的地方' : undefined}
      stage={movable ? {
        className: 'compare-stage--pan', tabIndex: 0, role: 'application', 'aria-label': '原尺寸的一小塊，用方向鍵看別的地方',
        onPointerDown: begin, onPointerMove: follow, onPointerUp: stop, onPointerCancel: stop, onKeyDown,
      } : undefined}
      before={<canvas ref={left} role="img" aria-label={beforeLabel} className="compare-stage__img" />}
      after={<canvas ref={right} role="img" aria-label={afterName} className="compare-stage__img" />} />
  );
}
