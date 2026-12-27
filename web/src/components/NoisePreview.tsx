import { useCallback, useEffect, useState } from 'react';
import { drawPlan } from '../lib/draw-plan';
import { planOutput } from '../lib/image-file';
import { denoiseArea, measureNoise, noiseLevel, type Noise } from '../lib/photo-noise';
import type { ImageTask, ProcessOptions } from '../types';
import { DetailCompare } from './DetailCompare';
import { useTaskPicture } from './useTaskPicture';

/** 低於這個值，肉眼看不太出來。 */
const FAINT = 2;

/** 照輸出的尺寸畫好的整張圖片，以及量到的雜訊。 */
interface Whole { ctx: CanvasRenderingContext2D; noise: Noise }

/** 去雜訊前後的比較。 */
export function NoisePreview({ task, options }: { task: ImageTask; options: ProcessOptions }) {
  const { image, error } = useTaskPicture(task);
  const [whole, setWhole] = useState<Whole | null>(null);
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

  const before = useCallback((context: CanvasRenderingContext2D, area: { x: number; y: number }) => {
    if (whole) context.drawImage(whole.ctx.canvas, -area.x, -area.y);
  }, [whole]);
  const after = useCallback((context: CanvasRenderingContext2D, area: { x: number; y: number; width: number; height: number }) => {
    if (whole) context.putImageData(denoiseArea(whole.ctx, whole.noise, denoise, area), 0, 0);
  }, [whole, denoise]);

  if (error) return <p className="field__hint" role="status">{error}</p>;
  return (
    <>
      <DetailCompare full={whole && whole.ctx.canvas} before={whole && before} after={whole && after} beforeLabel="原圖" afterLabel="去雜訊後" afterName="去雜訊後的圖片" />
      {whole && noiseLevel(whole.noise) < FAINT && <p className="field__hint" role="status">這張圖片的雜訊很少，不處理也可以。</p>}
    </>
  );
}
