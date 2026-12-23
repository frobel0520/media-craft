import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { drawStroke, INK_COLORS, inkWidth, type Stroke } from '../lib/signature';
import { moveRadio } from './ModeSwitch';
import { Modal } from './Modal';

interface SignaturePadProps {
  onDone: (strokes: Stroke[], color: string) => void;
  onClose: () => void;
}

/** 用手指、觸控筆或滑鼠簽名。 */
export function SignaturePad({ onDone, onClose }: SignaturePadProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef<{ id: number; stroke: Stroke; time: number } | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [color, setColor] = useState<string>(INK_COLORS[0].id);
  const paint = useRef<() => void>(() => undefined);

  paint.current = () => {
    const target = canvas.current;
    const ctx = target?.getContext('2d');
    if (!target || !ctx) return;
    const { clientWidth, clientHeight } = target;
    const density = window.devicePixelRatio || 1;
    if (target.width !== Math.round(clientWidth * density) || target.height !== Math.round(clientHeight * density)) {
      target.width = Math.round(clientWidth * density);
      target.height = Math.round(clientHeight * density);
    }
    ctx.setTransform(density, 0, 0, density, 0, 0);
    ctx.clearRect(0, 0, clientWidth, clientHeight);
    for (const stroke of strokes) drawStroke(ctx, stroke, color);
    if (current.current) drawStroke(ctx, current.current.stroke, color);
  };

  useEffect(() => paint.current(), [strokes, color]);
  useEffect(() => {
    const repaint = () => paint.current();
    window.addEventListener('resize', repaint);
    return () => window.removeEventListener('resize', repaint);
  }, []);

  function follow(event: PointerEvent<HTMLCanvasElement>) {
    if (event.type === 'pointerdown' && !current.current && event.button === 0) {
      event.currentTarget.setPointerCapture(event.pointerId);
      current.current = { id: event.pointerId, stroke: [], time: event.timeStamp };
    }
    const pen = current.current;
    if (pen?.id !== event.pointerId) return;
    const { left, top } = event.currentTarget.getBoundingClientRect();
    // 寫得快時瀏覽器會把好幾個點合併成一個事件，拆開來才不會變成直線。
    const moves = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const { clientX, clientY, timeStamp, pressure } of moves.length ? moves : [event.nativeEvent]) {
      const point = { x: clientX - left, y: clientY - top };
      const last = pen.stroke.at(-1);
      const distance = last ? Math.hypot(point.x - last.x, point.y - last.y) : 0;
      if (last && distance < 0.8) continue;
      const speed = distance / Math.max(1, timeStamp - pen.time);
      pen.stroke.push({ ...point, width: inkWidth(last?.width, speed, event.pointerType === 'pen' ? pressure : null) });
      pen.time = timeStamp;
    }
    paint.current();
  }

  function lift(event: PointerEvent<HTMLCanvasElement>) {
    const pen = current.current;
    if (pen?.id !== event.pointerId) return;
    current.current = null;
    setStrokes((before) => [...before, pen.stroke]);
  }

  return (
    <Modal title="手寫簽名" subtitle="用手指、觸控筆或滑鼠寫在框裡" closeLabel="關閉手寫簽名" onClose={onClose} keepOpen>
      <canvas ref={canvas} className="signature-pad" role="img" aria-label={strokes.length ? `簽名區，已寫 ${strokes.length} 筆` : '簽名區，還沒有簽名'}
        onPointerDown={follow} onPointerMove={follow} onPointerUp={lift} onPointerCancel={lift} />
      <div className="transform-toolbar signature-tools">
        <div className="transform-toolbar" role="radiogroup" aria-label="筆的顏色" onKeyDown={moveRadio}>
          {INK_COLORS.map(({ id, label }) => (
            <button key={id} type="button" role="radio" aria-checked={color === id} tabIndex={color === id ? 0 : -1}
              className={`btn btn--secondary btn--compact ${color === id ? 'btn--active' : ''}`} onClick={() => setColor(id)}>
              <span className="signature-ink" style={{ background: id }} aria-hidden="true" />{label}
            </button>
          ))}
        </div>
        <button type="button" className="btn btn--secondary btn--compact" disabled={!strokes.length} onClick={() => setStrokes(strokes.slice(0, -1))}>復原一筆</button>
        <button type="button" className="btn btn--secondary btn--compact" disabled={!strokes.length} onClick={() => setStrokes([])}>重寫</button>
      </div>
      <footer className="modal__foot">
        <button type="button" className="btn btn--secondary" onClick={onClose}>取消</button>
        <button type="button" className="btn btn--primary" disabled={!strokes.length} onClick={() => onDone(strokes, color)}>放到頁面上</button>
      </footer>
    </Modal>
  );
}
