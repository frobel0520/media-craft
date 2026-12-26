import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { drawPlan } from '../lib/draw-plan';
import { planOutput } from '../lib/image-file';
import { denoiseArea, measureNoise, noiseLevel, type Noise } from '../lib/photo-noise';
import type { ImageTask, ProcessOptions } from '../types';
import { SplitCompare } from './SplitCompare';
import { useTaskPicture } from './useTaskPicture';

/** 看得到的範圍；一點對一點，雜訊才看得出來。 */
const VIEW = { width: 480, height: 300 };
/** 低於這個值，肉眼看不太出來。 */
const FAINT = 2;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const clamp = (value: number, last: number) => Math.min(Math.max(0, last), Math.max(0, Math.round(value)));

/** 照輸出的尺寸畫好的整張圖片，以及量到的雜訊。 */
interface Whole { ctx: CanvasRenderingContext2D; noise: Noise }

/** 去雜訊前後的比較。只看原尺寸的一小塊，拖曳可以看別的地方。 */
export function NoisePreview({ task, options }: { task: ImageTask; options: ProcessOptions }) {
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; scale: number } | null>(null);
  const { image, error } = useTaskPicture(task);
  const [whole, setWhole] = useState<Whole | null>(null);
  /** 看得到的範圍的中心，0 到 1。 */
  const [center, setCenter] = useState({ x: 0.5, y: 0.5 });
  const { crop } = task;
  const { denoise, sizeMode, sizeValue, cropRatio, rotate, flipH, flipV } = options;

  useEffect(() => {
    if (!image) return;
    const plan = planOutput(image.naturalWidth, image.naturalHeight, { outputFormat: 'image/png', sizeMode, sizeValue, cropRatio, rotate }, { crop });
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [plan.width, plan.height];
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    drawPlan(ctx, image, plan, { rotate, flipH, flipV });
    setWhole({ ctx, noise: measureNoise(ctx) });
    // 整張圖片很佔記憶體，不用了馬上還。
    return () => { canvas.width = canvas.height = 0; };
  }, [image, crop, sizeMode, sizeValue, cropRatio, rotate, flipH, flipV]);

  const full = whole?.ctx.canvas ?? VIEW;
  const [width, height] = [Math.min(VIEW.width, full.width), Math.min(VIEW.height, full.height)];
  const [left, top] = [clamp(center.x * full.width - width / 2, full.width - width), clamp(center.y * full.height - height / 2, full.height - height)];
  const movable = full.width > width || full.height > height;

  useLayoutEffect(() => {
    const ctx = before.current?.getContext('2d');
    if (!whole || !ctx) return;
    [ctx.canvas.width, ctx.canvas.height] = [width, height];
    ctx.drawImage(whole.ctx.canvas, -left, -top);
  }, [whole, left, top, width, height]);

  useEffect(() => {
    const ctx = after.current?.getContext('2d');
    if (!whole || !ctx) return;
    // 拖曳時一格一格來，來不及算的就跳過。
    const frame = requestAnimationFrame(() => {
      [ctx.canvas.width, ctx.canvas.height] = [width, height];
      ctx.putImageData(denoiseArea(whole.ctx, whole.noise, denoise, { x: left, y: top, width, height }), 0, 0);
    });
    return () => cancelAnimationFrame(frame);
  }, [whole, denoise, left, top, width, height]);

  const moveTo = (x: number, y: number) => setCenter({
    x: (clamp(x, full.width - width) + width / 2) / full.width, y: (clamp(y, full.height - height) + height / 2) / full.height,
  });

  function begin(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || !movable) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const shown = event.currentTarget.getBoundingClientRect();
    drag.current = { x: event.clientX, y: event.clientY, left, top, scale: Math.max(width / shown.width, height / shown.height) };
  }

  function follow(event: PointerEvent<HTMLElement>) {
    const from = drag.current;
    if (from) moveTo(from.left - (event.clientX - from.x) * from.scale, from.top - (event.clientY - from.y) * from.scale);
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const arrow = ARROWS[event.key];
    if (!arrow || !movable) return;
    event.preventDefault();
    moveTo(left + arrow[0] * width / 2, top + arrow[1] * height / 2);
  }

  const stop = () => { drag.current = null; };
  if (error) return <p className="field__hint" role="status">{error}</p>;
  return (
    <>
      <SplitCompare beforeLabel="原圖" afterLabel="去雜訊後" tip={movable ? '原尺寸，拖曳看別的地方' : undefined}
        stage={movable ? {
          className: 'compare-stage--pan', tabIndex: 0, role: 'application', 'aria-label': '原尺寸的一小塊，用方向鍵看別的地方',
          onPointerDown: begin, onPointerMove: follow, onPointerUp: stop, onPointerCancel: stop, onKeyDown,
        } : undefined}
        before={<canvas ref={before} role="img" aria-label="原圖" className="compare-stage__img" />}
        after={<canvas ref={after} role="img" aria-label="去雜訊後的圖片" className="compare-stage__img" />} />
      {whole && noiseLevel(whole.noise) < FAINT && <p className="field__hint" role="status">這張圖片的雜訊很少，不處理也可以。</p>}
    </>
  );
}
