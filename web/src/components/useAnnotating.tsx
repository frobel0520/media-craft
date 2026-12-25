import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { annotationAt, boundsOf, handlesOf, moveAnnotation, moveHandle, type Annotation } from '../lib/annotate';
import type { Size } from '../lib/crop-box';
import { boxBetween } from '../lib/redact';
import type { Point } from '../lib/retouch';
import { boxStyle } from './AdjustableBox';
import type { useEdits } from './useEdits';
import { pointAt } from './usePhoto';

/** 一次拖曳。`from` 是開始時的標註；移動量一律從起點算，途中的誤差不會累積。 */
type Drag<T> = { pointer: number; clientX: number; clientY: number; start: Point; latest?: T } & (
  | { action: 'draw'; from: T }
  | { action: 'move'; from: T }
  | { action: 'handle'; from: T; index: number }
  | { action: 'pan'; left: number; top: number }
  | { action: 'place' }
);

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** 在畫面上拖曳不到這個距離，視為點一下。 */
const MIN_DRAG = 5;

/** 拖曳到 `at` 時的樣子。 */
export function stretchShape<T extends Annotation>(item: T, start: Point, at: Point): T {
  if (item.kind === 'arrow') return { ...item, to: at };
  if (item.kind === 'box' || item.kind === 'ring') return { ...item, box: boxBetween(start, at) };
  return 'points' in item ? { ...item, points: [...item.points, at] } : item;
}

interface Annotating<T extends Annotation> {
  /** 剛好蓋住整張圖的元素，座標以它為準。 */
  surface: RefObject<HTMLElement | null>;
  /** 放大後捲動的外框。 */
  viewport: RefObject<HTMLElement | null>;
  image: Size | null | undefined;
  /** 畫面上按得到的標註。 */
  items: readonly T[];
  edits: ReturnType<typeof useEdits<T>>;
  locked: boolean;
  /** `text` 是點一下選位置，`select` 是選取與移動畫面，其他的按住就開始畫。 */
  tool: 'text' | 'select' | (string & {});
  /** 從這個位置開始畫一個新的。 */
  create: (at: Point) => T;
  stretch?: (item: T, start: Point, at: Point) => T;
  /** 畫完了；回傳 null 表示沒有畫到東西，改成選取按到的標註。 */
  settle?: (item: T) => T | null;
  onPlace?: (at: Point) => void;
}

/** 用滑鼠、觸控或鍵盤畫出、移動與調整標註；圖片標註與 PDF 畫線共用。 */
export function useAnnotating<T extends Annotation>({
  surface, viewport, image, items, edits, locked, tool, create, stretch = stretchShape, settle = (item) => item, onPlace,
}: Annotating<T>) {
  const drag = useRef<Drag<T> | null>(null);
  /** 下一次更新畫面後，把鍵盤焦點移到選取的標註，按 Delete 才刪得到。 */
  const focusNext = useRef<FocusOptions | null>(null);
  const { current, draft, setDraft, commit } = edits;
  const freehand = tool === 'marker' || tool === 'pen';

  // 用 layout effect，上一次更新留下的 effect 才不會先把這次的要求用掉。
  useLayoutEffect(() => {
    const options = focusNext.current;
    if (!options || draft) return;
    focusNext.current = null;
    viewport.current?.querySelector<HTMLElement>('.annotate-item--on')?.focus(options);
  });

  /** 剛用指標操作完，已經看得到它，不需要捲動畫面。 */
  function pick(id: number | null) {
    edits.select(id);
    focusNext.current = id === null ? null : { preventScroll: true };
  }

  function start(event: PointerEvent<HTMLElement>, next: Pick<Drag<T>, 'action'> & Partial<Drag<T>>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY, start: pointAt(event, surface.current!, image!), ...next,
    } as Drag<T>;
  }

  /** 觸控不準，按到附近也算。 */
  function itemAt(event: PointerEvent<HTMLElement>) {
    const tolerance = (event.pointerType === 'touch' ? 20 : 8) * (image!.width / surface.current!.getBoundingClientRect().width);
    return annotationAt(items, pointAt(event, surface.current!, image!), tolerance, image!);
  }

  /** 按住可以直接移動的標註。畫箭頭與方框時只有選取中的能移動，才能從別的標註上開始畫。 */
  function movable(event: PointerEvent<HTMLElement>) {
    if (freehand) return undefined;
    const hit = itemAt(event);
    if (hit?.kind === 'lines' && tool !== 'select') return undefined;
    return tool === 'select' || hit?.id === current?.id || (tool === 'text' && hit?.kind === 'text') ? hit : undefined;
  }

  function begin(event: PointerEvent<HTMLElement>) {
    if (!image || locked || drag.current || event.button !== 0) return;
    const hit = movable(event);
    if (hit) {
      start(event, { action: 'move', from: hit });
      edits.select(hit.id);
      return;
    }
    if (tool === 'select') {
      start(event, { action: 'pan', left: viewport.current!.scrollLeft, top: viewport.current!.scrollTop });
      edits.select(null);
    } else if (tool === 'text') start(event, { action: 'place' });
    else {
      const from = create(pointAt(event, event.currentTarget, image));
      start(event, { action: 'draw', from, latest: from });
      edits.select(null);
      if ('points' in from) setDraft(from);
    }
  }

  function follow(event: PointerEvent<HTMLElement>) {
    if (!image) return;
    const active = drag.current;
    if (!active) {
      if (event.currentTarget === surface.current) {
        surface.current.style.cursor = movable(event) ? 'move' : tool === 'select' ? 'grab' : tool === 'text' ? 'text' : '';
      }
      return;
    }
    if (active.pointer !== event.pointerId) return;
    const at = pointAt(event, surface.current!, image);
    if (active.action === 'pan') {
      viewport.current!.scrollLeft = active.left + active.clientX - event.clientX;
      viewport.current!.scrollTop = active.top + active.clientY - event.clientY;
      return;
    }
    if (active.action === 'place') return;
    if (active.action === 'move') active.latest = moveAnnotation(active.from, at.x - active.start.x, at.y - active.start.y, image);
    else if (active.action === 'handle') {
      const grip = handlesOf(active.from, image)[active.index].at;
      active.latest = moveHandle(active.from, active.index, {
        x: Math.min(image.width, Math.max(0, grip.x + at.x - active.start.x)), y: Math.min(image.height, Math.max(0, grip.y + at.y - active.start.y)),
      }, image);
    } else active.latest = stretch(active.latest!, active.start, at);
    setDraft(active.latest!);
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    drag.current = null;
    setDraft(null);
    if (active.action === 'pan') return;
    if (active.action === 'place') {
      const hit = itemAt(event);
      pick(hit?.id ?? null);
      if (!hit) onPlace?.(pointAt(event, surface.current!, image!));
      return;
    }
    const still = Math.hypot(event.clientX - active.clientX, event.clientY - active.clientY) < MIN_DRAG;
    if (active.action !== 'draw') {
      const latest = active.latest ?? active.from;
      if (!still && latest !== active.from) edits.replace(latest, 'drag');
      pick(latest.id);
      return;
    }
    // 沒有拉開就放開：選取按到的標註，不留下看不見的小箭頭或小框。
    const drawn = still && !('points' in active.from) ? null : settle(active.latest!);
    if (!drawn) {
      pick(itemAt(event)?.id ?? null);
      return;
    }
    commit([...edits.items, drawn]);
    if (!('points' in drawn)) pick(drawn.id);
  }

  /** 方向鍵移動整個標註或一個控制點；按住 Shift 移動得比較快。 */
  function press(event: KeyboardEvent, item: T, index?: number) {
    if (!image) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      edits.remove(item.id);
      return;
    }
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const step = Math.max(1, Math.round(Math.max(image.width, image.height) * (event.shiftKey ? 0.1 : 0.01)));
    const [dx, dy] = [arrow[0] * step, arrow[1] * step];
    if (index === undefined) {
      edits.replace(moveAnnotation(item, dx, dy, image), 'move');
      return;
    }
    const { x, y } = handlesOf(item, image)[index].at;
    edits.replace(moveHandle(item, index, { x: Math.min(image.width, Math.max(0, x + dx)), y: Math.min(image.height, Math.max(0, y + dy)) }, image), `handle${index}-`);
  }

  const dragging = { onPointerMove: follow, onPointerUp: finish, onPointerCancel: finish };
  return {
    /** 放在 `surface` 上。 */
    pointer: { onPointerDown: begin, ...dragging },
    /** 不用拖曳，直接加一個並移過去，再用方向鍵調整。 */
    add(item: T) {
      commit([...edits.items, item]);
      edits.select(item.id);
      focusNext.current = {};
    },
    press,
    grip: (item: T, index: number) => ({
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (event.button === 0 && !drag.current && !locked) start(event, { action: 'handle', from: item, index });
      },
      ...dragging,
      onKeyDown: (event: KeyboardEvent) => press(event, item, index),
    }),
  };
}

/** 每個標註的外框與控制點，可以用鍵盤操作。 */
export function AnnotationFrames<T extends Annotation>({ items, current, image, nameOf, annotating, onSelect }: {
  items: readonly T[]; current: T | undefined; image: Size; nameOf: (item: T) => string;
  annotating: Pick<ReturnType<typeof useAnnotating<T>>, 'press' | 'grip'>; onSelect: (id: number) => void;
}) {
  return items.map((item, index) => (
    <div key={item.id} className="annotate-layer">
      <div className={`annotate-item ${item === current ? 'annotate-item--on' : ''}`} data-kind={item.kind} role="group" tabIndex={0}
        aria-label={`第 ${index + 1} 個標註：${nameOf(item)}，${item.kind === 'lines' ? '' : '可用方向鍵移動，'}按 Delete 刪除`}
        style={boxStyle(boundsOf(item, image), image)} onFocus={() => onSelect(item.id)} onKeyDown={(event) => annotating.press(event, item)} />
      {item === current && handlesOf(item, image).map(({ label, at, dx = 0, dy = 0 }, handle) => (
        <button key={label} type="button" className="crop-handle annotate-handle" aria-label={`${label}，可用方向鍵移動`} data-x={dx} data-y={dy}
          style={{ left: `${(100 * at.x) / image.width}%`, top: `${(100 * at.y) / image.height}%`, cursor: !dx ? 'move' : dx === dy ? 'nwse-resize' : 'nesw-resize' }}
          {...annotating.grip(item, handle)} />
      ))}
    </div>
  ));
}
