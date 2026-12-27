import { rgbOf } from './color';
import type { Box, Size } from './crop-box';
import { pathArea } from './follow-path';
import { drawSubtitle, textAt, type Subtitles } from './subtitles';
import type { Turn } from './turn';
import type { VideoMark } from './video-mark';
import { cellFor, coveredArea, toTurned, type VideoRedaction } from './video-redact';
import { drawWatermark } from './watermark';

/** 蓋在 GIF 上的一層，對應 Rust 的 GifLayer；後面的蓋在前面的上面。 */
export interface GifLayer {
  /** 在轉好方向並裁切後的畫面上的位置。 */
  area: Box;
  /** 原本的第幾格開始出現，到第幾格之前。 */
  first: number;
  end: number;
  /** RGBA 像素，或馬賽克分成幾格。 */
  cover: { pixels: Uint8Array } | { columns: number; rows: number };
}

interface Times {
  startSec: number;
  endSec: number;
}

/** 欄位的秒數取到小數兩位，換成整數比較才不會有誤差。 */
const hundredths = (sec: number) => Math.round(sec * 100);

/** 這段時間碰到哪幾格；只要有一部分在時間內，整格都算。 */
export function framesDuring(frames: readonly Times[], { startSec, endSec }: Times): { first: number; end: number } {
  const inside = frames.map((frame) => hundredths(frame.startSec) < hundredths(endSec) && hundredths(frame.endSec) > hundredths(startSec));
  const first = inside.indexOf(true);
  return first < 0 ? { first: 0, end: 0 } : { first, end: inside.lastIndexOf(true) + 1 };
}

/** 只留下有內容的部分，文字通常只佔畫面的一小塊。整張都是透明時回傳 null。 */
export function trimPicture({ data, width, height }: ImageData): { area: Box; pixels: Uint8Array } | null {
  let [left, right, top, bottom] = [width, 0, height, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = y + 1;
    }
  }
  if (!right) return null;
  const area = { x: left, y: top, width: right - left, height: bottom - top };
  const pixels = new Uint8Array(area.width * area.height * 4);
  for (let y = 0; y < area.height; y++) {
    const from = ((top + y) * width + left) * 4;
    pixels.set(data.subarray(from, from + area.width * 4), y * area.width * 4);
  }
  return { area, pixels };
}

function redactionLayer(item: VideoRedaction, box: Box, kept: Box): Pick<GifLayer, 'area' | 'cover'> | null {
  const area = coveredArea(box, kept, kept);
  if (!area) return null;
  const { fill } = item;
  if (fill.kind === 'mosaic') {
    const cell = cellFor(item);
    return { area, cover: { columns: Math.max(1, Math.floor(area.width / cell)), rows: Math.max(1, Math.floor(area.height / cell)) } };
  }
  const pixels = new Uint8Array(area.width * area.height * 4);
  const color = [...rgbOf(fill.color), 255];
  for (let at = 0; at < pixels.length; at += 4) pixels.set(color, at);
  return { area, cover: { pixels } };
}

function pictureLayer({ width, height }: Size, draw: (context: OffscreenCanvasRenderingContext2D) => void): Pick<GifLayer, 'area' | 'cover'> | null {
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  draw(context);
  const picture = trimPicture(context.getImageData(0, 0, width, height));
  return picture && { area: picture.area, cover: { pixels: picture.pixels } };
}

/** 每一格的字幕；連續幾格相同的合成一段。看一格的中間，前後兩句才不會擠在同一格。 */
export function subtitleRuns({ cues }: Subtitles, frames: readonly Times[]): Array<{ text: string; first: number; end: number }> {
  const runs: Array<{ text: string; first: number; end: number }> = [];
  for (const [index, { startSec, endSec }] of frames.entries()) {
    const text = textAt(cues, (startSec + endSec) / 2);
    const last = runs.at(-1);
    if (last?.text === text) last.end = index + 1;
    else runs.push({ text, first: index, end: index + 1 });
  }
  return runs.filter(({ text }) => text);
}

/** 先遮再放文字，文字才不會被蓋住。`source` 是原本畫面的大小，`kept` 是轉好方向之後留下的範圍，`frames` 是原本每一格的時間。 */
export function gifLayers({ redactions, marks, subtitles, source, turn, kept, frames }: {
  redactions: readonly VideoRedaction[]; marks: readonly VideoMark[]; subtitles: Subtitles | null; source: Size; turn: Turn; kept: Box; frames: readonly Times[];
}): GifLayer[] {
  const layers = redactions.flatMap((item) => {
    const { path } = item;
    const { first, end } = framesDuring(frames, item);
    if (!path) return [{ ...redactionLayer(item, toTurned(item.box, source, turn), kept), first, end }];
    // 跟著移動的每一格各放一層。每一格的時間很清楚，只看中間那一刻。
    return frames.slice(first, end).map(({ startSec, endSec }, index) => {
      const middle = (startSec + endSec) / 2;
      return { ...redactionLayer(item, toTurned(pathArea(path, middle, middle), source, turn), kept), first: first + index, end: first + index + 1 };
    });
  });
  for (const mark of marks) {
    layers.push({ ...pictureLayer(kept, (context) => drawWatermark(context, kept.width, kept.height, mark.options)), ...framesDuring(frames, mark) });
  }
  for (const { text, first, end } of subtitles ? subtitleRuns(subtitles, frames) : []) {
    layers.push({ ...pictureLayer(kept, (context) => drawSubtitle(context, kept.width, kept.height, text, subtitles!.style)), first, end });
  }
  return layers.filter((layer): layer is GifLayer => !!layer.area && layer.end > layer.first);
}
