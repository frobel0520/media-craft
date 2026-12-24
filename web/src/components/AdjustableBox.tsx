import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { moveBox, resizeBox, type Box, type Handle, type Size } from '../lib/crop-box';

export const CORNERS: readonly Handle[] = [{ dx: -1, dy: -1 }, { dx: 1, dy: -1 }, { dx: -1, dy: 1 }, { dx: 1, dy: 1 }];
export const EDGES: readonly Handle[] = [{ dx: 0, dy: -1 }, { dx: 1, dy: 0 }, { dx: 0, dy: 1 }, { dx: -1, dy: 0 }];

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

/** 拖曳開始時的狀態；移動量一律從起點算，途中的誤差不會累積。 */
interface Drag {
  handle: Handle | null;
  from: Box;
  startX: number;
  startY: number;
  /** 圖片在畫面上的大小。 */
  shown: DOMRect;
}

const percent = (value: number, total: number) => `${(value / total) * 100}%`;

export const boxStyle = (box: Box, image: Size): CSSProperties => ({
  left: percent(box.x, image.width),
  top: percent(box.y, image.height),
  width: percent(box.width, image.width),
  height: percent(box.height, image.height),
});

function cursorFor({ dx, dy }: Handle): string {
  if (!dx) return 'ns-resize';
  if (!dy) return 'ew-resize';
  return dx === dy ? 'nwse-resize' : 'nesw-resize';
}

interface AdjustableBoxProps {
  box: Box;
  image: Size;
  ratio?: number | null;
  handles: readonly Handle[];
  label: string;
  className: string;
  /** 方向鍵一次移動多少，預設是長邊的百分之一；按住 Shift 是十倍。 */
  step?: number;
  onChange: (box: Box) => void;
  /** 按下或用鍵盤移到這個框。 */
  onSelect?: () => void;
  /** 一次拖曳或一次按鍵移動結束。 */
  onSettle?: (box: Box) => void;
  onDelete?: () => void;
}

/** 蓋在圖片上、可以拖曳移動與調整大小的框。上一層元素要和圖片一樣大。 */
export function AdjustableBox({
  box, image, ratio = null, handles, label, className, step, onChange, onSelect, onSettle, onDelete,
}: AdjustableBoxProps) {
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const latest = useRef(box);

  function change(next: Box) {
    latest.current = next;
    onChange(next);
  }

  function begin(event: PointerEvent, handle: Handle | null) {
    if (event.button !== 0 || drag.current) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    latest.current = box;
    drag.current = {
      handle, from: box, startX: event.clientX, startY: event.clientY, shown: root.current!.parentElement!.getBoundingClientRect(),
    };
    onSelect?.();
  }

  function follow(event: PointerEvent) {
    if (!drag.current) return;
    const { handle, from, startX, startY, shown } = drag.current;
    const moveX = ((event.clientX - startX) / shown.width) * image.width;
    const moveY = ((event.clientY - startY) / shown.height) * image.height;
    if (!handle) {
      change(moveBox(from, from.x + moveX, from.y + moveY, image));
      return;
    }
    const cornerX = handle.dx < 0 ? from.x : from.x + from.width;
    const cornerY = handle.dy < 0 ? from.y : from.y + from.height;
    change(resizeBox(from, handle, cornerX + moveX, cornerY + moveY, image, ratio));
  }

  function end() {
    if (!drag.current) return;
    drag.current = null;
    onSettle?.(latest.current);
  }

  function press(event: KeyboardEvent) {
    if (onDelete && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      onDelete();
      return;
    }
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const times = event.shiftKey ? 10 : 1;
    const distance = step ? step * times : Math.max(1, Math.round((Math.max(image.width, image.height) * times) / 100));
    change(moveBox(box, box.x + arrow[0] * distance, box.y + arrow[1] * distance, image));
    onSettle?.(latest.current);
  }

  return (
    <div ref={root} className={className} style={boxStyle(box, image)} role="group" tabIndex={0} aria-label={label}
      onPointerDown={(event) => begin(event, null)} onPointerMove={follow} onPointerUp={end} onPointerCancel={end}
      onFocus={onSelect} onKeyDown={press}>
      {handles.map((handle) => (
        <span key={`${handle.dx}${handle.dy}`} className="crop-handle" aria-hidden="true" data-x={handle.dx} data-y={handle.dy}
          style={{ left: `${(handle.dx + 1) * 50}%`, top: `${(handle.dy + 1) * 50}%`, cursor: cursorFor(handle) }}
          onPointerDown={(event) => begin(event, handle)} />
      ))}
    </div>
  );
}
