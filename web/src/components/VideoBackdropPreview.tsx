import { useCallback, useMemo, useRef, type RefObject } from 'react';
import type { Box, Size } from '../lib/crop-box';
import { pictureOf, type Playhead } from '../lib/playhead';
import type { VideoBackdrop } from '../lib/video-backdrop';
import { drawTransformedFrame, type VideoTransform } from '../lib/video-compress';
import { overlayPainter, type VideoOverlays } from '../lib/video-overlay';
import { useVideoFrames } from './useVideoFrames';

/** 模糊的背景沒有細節，不必畫得和輸出一樣大。 */
const PREVIEW_MAX_SIDE = 480;

interface VideoBackdropPreviewProps extends Pick<VideoOverlays, 'color' | 'redactions'> {
  backdrop: VideoBackdrop;
  /** 補滿後的範圍。 */
  area: Box;
  source: Size;
  transform: VideoTransform;
  player: RefObject<Playhead | null>;
}

/** 放在影片後面，顯示四周補了什麼；和輸出用同一套計算。 */
export function VideoBackdropPreview({ backdrop, area, color, redactions, source, transform: { rotation, flipH, flipV }, player }: VideoBackdropPreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shrink = Math.min(1, PREVIEW_MAX_SIDE / Math.max(area.width, area.height));
  const width = Math.round(area.width * shrink);
  const height = Math.round(area.height * shrink);
  const { x, y, width: across, height: down } = area;
  const placed = useMemo(() => ({ rotation, flipH, flipV, crop: { x, y, width: across, height: down } }), [rotation, flipH, flipV, x, y, across, down]);
  const painter = useMemo(
    () => overlayPainter({ ...placed, color, redactions, backdrop, mark: null, subtitles: null }, source, { width, height })!,
    [placed, color, redactions, backdrop, source, width, height],
  );
  useVideoFrames(player, useCallback((video) => {
    const context = canvas.current?.getContext('2d');
    const image = pictureOf(video);
    if (!context || !image) return;
    if (context.canvas.width !== width || context.canvas.height !== height) Object.assign(context.canvas, { width, height });
    drawTransformedFrame(context, image, source, placed);
    painter.paint(context, video.currentTime);
  }, [painter, placed, source, width, height]));
  return <canvas ref={canvas} className="video-backdrop" aria-hidden="true" />;
}
