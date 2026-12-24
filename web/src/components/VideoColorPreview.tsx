import { useCallback, useMemo, useRef, type RefObject } from 'react';
import type { ColorAdjustment } from '../lib/adjust-color';
import { colorize } from '../lib/color-shader';
import type { Size } from '../lib/crop-box';
import { pictureOf, type Playhead } from '../lib/playhead';
import { drawTransformedFrame, type VideoTransform } from '../lib/video-compress';
import { turnedSize } from '../lib/video-crop';
import { useVideoFrames } from './useVideoFrames';

const PREVIEW_MAX_SIDE = 1280;

/** 蓋住整個預覽畫面，顯示調色後的樣子；和輸出用同一套計算。 */
export function VideoColorPreview({ color, source, transform: { rotation, flipH, flipV }, player }: {
  color: ColorAdjustment;
  source: Size;
  transform: VideoTransform;
  player: RefObject<Playhead | null>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const direction = useMemo(() => ({ rotation, flipH, flipV, crop: null }), [rotation, flipH, flipV]);
  const frame = turnedSize(source, rotation);
  const shrink = Math.min(1, PREVIEW_MAX_SIDE / Math.max(frame.width, frame.height));
  const width = Math.round(frame.width * shrink);
  const height = Math.round(frame.height * shrink);
  useVideoFrames(player, useCallback((video) => {
    const context = canvas.current?.getContext('2d');
    const image = pictureOf(video);
    if (!context || !image) return;
    if (context.canvas.width !== width || context.canvas.height !== height) Object.assign(context.canvas, { width, height });
    drawTransformedFrame(context, image, source, direction);
    colorize(context, color);
  }, [color, source, direction, width, height]));
  return <canvas ref={canvas} className="video-mark video-mark--color" aria-hidden="true" />;
}
