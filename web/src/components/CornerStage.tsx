import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Point } from '../lib/retouch';
import type { Corners } from '../lib/scan-detect';
import { moveCorner } from '../lib/scan-flatten';

const NAMES = ['左上角', '右上角', '右下角', '左下角'];
const ARROWS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};
const LENS_SIDE = 132;
/** 放大鏡比畫面上的照片再放大幾倍。 */
const LENS_ZOOM = 2.5;

interface CornerStageProps {
  file: File;
  corners: Corners;
  disabled: boolean;
  onChange: (corners: Corners) => void;
}

/** 在照片上拖曳紙張的四個角。手指會擋住要對準的地方，所以拖曳時在另一側顯示放大鏡。 */
export function CornerStage({ file, corners, disabled, onChange }: CornerStageProps) {
  const image = useRef<HTMLImageElement>(null);
  const lens = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ from: Point; startX: number; startY: number; shown: DOMRect } | null>(null);
  const [url, setUrl] = useState('');
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  useLayoutEffect(() => {
    const context = lens.current?.getContext('2d');
    if (active === null || !context || !image.current?.naturalWidth) return;
    const picture = image.current;
    const shown = picture.getBoundingClientRect();
    const density = window.devicePixelRatio || 1;
    const side = Math.round(LENS_SIDE * density);
    context.canvas.width = context.canvas.height = side;
    const corner = corners[active];
    const view = (LENS_SIDE / LENS_ZOOM) * (picture.naturalWidth / shown.width);
    context.imageSmoothingQuality = 'high';
    context.drawImage(picture, corner.x * picture.naturalWidth - view / 2, corner.y * picture.naturalHeight - view / 2, view, view, 0, 0, side, side);
    const zoom = LENS_ZOOM * density;
    context.beginPath();
    for (const step of [1, 3]) {
      const other = corners[(active + step) % 4];
      context.moveTo(side / 2, side / 2);
      context.lineTo(side / 2 + (other.x - corner.x) * shown.width * zoom, side / 2 + (other.y - corner.y) * shown.height * zoom);
    }
    for (const [color, width] of [['#ffffff', 3.5], ['#1a73e8', 1.5]] as const) {
      context.strokeStyle = color;
      context.lineWidth = width * density;
      context.stroke();
    }
  }, [active, corners]);

  function begin(event: PointerEvent, index: number) {
    if (event.button !== 0 || drag.current || disabled) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { from: corners[index], startX: event.clientX, startY: event.clientY, shown: image.current!.getBoundingClientRect() };
    setActive(index);
  }

  function follow(event: PointerEvent, index: number) {
    if (!drag.current) return;
    const { from, startX, startY, shown } = drag.current;
    onChange(moveCorner(corners, index, { x: from.x + (event.clientX - startX) / shown.width, y: from.y + (event.clientY - startY) / shown.height }));
  }

  function end() {
    if (!drag.current) return;
    drag.current = null;
    setActive(null);
  }

  function press(event: KeyboardEvent, index: number) {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const { width, height } = image.current!.getBoundingClientRect();
    const pixels = event.shiftKey ? 10 : 1;
    const { x, y } = corners[index];
    setActive(index);
    onChange(moveCorner(corners, index, { x: x + (arrow.x * pixels) / (width || 1), y: y + (arrow.y * pixels) / (height || 1) }));
  }

  const outline = `M${corners.map(({ x, y }) => `${x} ${y}`).join('L')}Z`;
  return (
    <div className="crop-stage scan-stage">
      <div className="crop-stage__image">
        {url && <img ref={image} src={url} alt="拍下的照片" draggable={false} />}
        <svg className="scan-stage__outline" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          <path className="scan-stage__shade" d={`M0 0H1V1H0Z${outline}`} />
          <path className="scan-stage__halo" d={outline} />
          <path className="scan-stage__line" d={outline} />
        </svg>
        {corners.map(({ x, y }, index) => (
          <button key={NAMES[index]} type="button" className="crop-handle scan-corner" disabled={disabled} aria-label={`${NAMES[index]}，可用方向鍵移動`}
            style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
            onPointerDown={(event) => begin(event, index)} onPointerMove={(event) => follow(event, index)} onPointerUp={end} onPointerCancel={end}
            onKeyDown={(event) => press(event, index)} onBlur={() => setActive(null)} />
        ))}
        {active !== null && <canvas ref={lens} className="scan-lens" data-side={corners[active].x > 0.5 ? 'left' : 'right'} aria-hidden="true" />}
      </div>
    </div>
  );
}
