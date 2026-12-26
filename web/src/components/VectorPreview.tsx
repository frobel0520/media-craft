import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { SplitCompare } from './SplitCompare';

const ZOOM = 4;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** 原圖和 SVG 的比較；放大後看得出邊緣的差別。 */
export function VectorPreview({ original, vector }: { original: string; vector: string | null }) {
  const [zoomed, setZoomed] = useState(false);
  /** 放大時看哪裡，左上角是 0，右下角是 1。 */
  const [at, setAt] = useState({ x: 0.5, y: 0.5 });
  const drag = useRef<{ x: number; y: number; from: typeof at; width: number; height: number } | null>(null);
  const spare = ZOOM - 1;

  function begin(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const { width, height } = event.currentTarget.getBoundingClientRect();
    drag.current = { x: event.clientX, y: event.clientY, from: at, width, height };
  }
  function follow(event: PointerEvent<HTMLElement>) {
    const start = drag.current;
    if (!start) return;
    setAt({
      x: clamp(start.from.x - (event.clientX - start.x) / (start.width * spare)), y: clamp(start.from.y - (event.clientY - start.y) / (start.height * spare)),
    });
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    setAt({ x: clamp(at.x + arrow[0] / (spare * 2)), y: clamp(at.y + arrow[1] / (spare * 2)) });
  }
  const stop = () => { drag.current = null; };

  const place: CSSProperties | undefined = zoomed
    ? { inset: 'auto', width: `${ZOOM * 100}%`, height: `${ZOOM * 100}%`, left: `${-at.x * spare * 100}%`, top: `${-at.y * spare * 100}%` } : undefined;
  return (
    <SplitCompare beforeLabel="原圖" afterLabel="SVG" tip={zoomed ? '拖曳看別的地方' : undefined}
      action={<button type="button" className="btn btn--secondary btn--compact" onClick={() => setZoomed(!zoomed)}>{zoomed ? '看整張' : `放大 ${ZOOM} 倍`}</button>}
      stage={zoomed ? {
        className: 'compare-stage--clear compare-stage--pan', tabIndex: 0, role: 'application', 'aria-label': `放大 ${ZOOM} 倍的圖片，用方向鍵看別的地方`,
        onPointerDown: begin, onPointerMove: follow, onPointerUp: stop, onPointerCancel: stop, onKeyDown,
      } : { className: 'compare-stage--clear' }}
      before={<img src={original} alt="原圖" className="compare-stage__img" style={place} draggable={false} />}
      after={vector && <img src={vector} alt="轉成 SVG 的圖片" className="compare-stage__img" style={place} draggable={false} />} />
  );
}
