import { type VideoSample, VideoSampleSink } from 'mediabunny';
import type { Size } from './crop-box';
import { formatBytes } from './format';
import { openVideo } from './video-fast';
import { cellAt, clock, LOOK, looksSame, shotName, type SheetPlan, type ShotType } from './video-shots-plan';

export interface Shot {
  file: File;
  /** 影片的第幾秒。 */
  sec: number;
}

/** 截圖全部留在記憶體裡，合計不超過這麼大。 */
const MAX_BYTES = 1024 ** 3;

export interface ShotsRequest {
  file: File;
  baseName: string;
  times: readonly number[];
  size: Size;
  type: ShotType;
  /** 跳過和前一張幾乎一樣的。 */
  skipSame: boolean;
  onProgress: (done: number) => void;
}

/** 依序截下每個時間的畫面。`signal` 中止時丟出錯誤。 */
export async function takeShots({ file, baseName, times, size, type, skipSame, onProgress }: ShotsRequest, signal: AbortSignal): Promise<Shot[]> {
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('檔案裡沒有影像');
    const first = await track.getFirstTimestamp();
    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext('2d', { alpha: false })!;
    context.imageSmoothingQuality = 'high';
    const small = new OffscreenCanvas(LOOK.width, LOOK.height).getContext('2d', { willReadFrequently: true })!;
    small.imageSmoothingQuality = 'high';
    const kept: Array<{ blob: Blob; sec: number }> = [];
    let bytes = 0;
    let done = 0;
    let last: Uint8ClampedArray | null = null;
    for await (const sample of new VideoSampleSink(track).samplesAtTimestamps(times.map((sec) => Math.max(first, sec)))) {
      signal.throwIfAborted();
      const sec = times[done]!;
      onProgress(++done);
      if (!sample) continue;
      draw(context, size, sample);
      if (skipSame) {
        small.drawImage(canvas, 0, 0, LOOK.width, LOOK.height);
        const look = small.getImageData(0, 0, LOOK.width, LOOK.height).data;
        if (last && looksSame(last, look)) continue;
        last = look;
      }
      const blob = await canvas.convertToBlob({ type, quality: 0.92 });
      bytes += blob.size;
      if (bytes > MAX_BYTES) throw new Error(`截圖合計超過 ${formatBytes(MAX_BYTES)}，請少截幾張、選較小的尺寸，或改存 JPEG`);
      kept.push({ blob, sec });
    }
    if (!kept.length) throw new Error('讀不到影片的畫面');
    return kept.map(({ blob, sec }, index) => ({ sec, file: new File([blob], shotName(baseName, index, kept.length, sec, type), { type }) }));
  } finally {
    input.dispose();
  }
}

function draw(context: OffscreenCanvasRenderingContext2D, { width, height }: Size, sample: VideoSample) {
  try {
    sample.draw(context, 0, 0, width, height);
  } finally {
    sample.close();
  }
}

export interface SheetLook {
  background: string;
  showTime: boolean;
}

/** 把截圖排成一張總覽，畫在 `canvas` 上；每排好一張就看得到。 */
export async function drawSheet(canvas: HTMLCanvasElement, shots: readonly Shot[], plan: SheetPlan, { background, showTime }: SheetLook, signal: AbortSignal): Promise<void> {
  [canvas.width, canvas.height] = [plan.width, plan.height];
  const context = canvas.getContext('2d')!;
  context.fillStyle = background;
  context.fillRect(0, 0, plan.width, plan.height);
  context.imageSmoothingQuality = 'high';
  const { width, height } = plan.cell;
  const font = Math.max(10, Math.round(Math.min(width, height) * 0.09));
  for (const [index, { file, sec }] of shots.entries()) {
    const picture = await createImageBitmap(file);
    try {
      signal.throwIfAborted();
      const { x, y } = cellAt(plan, index);
      context.drawImage(picture, x, y, width, height);
      if (!showTime) continue;
      const text = clock(sec);
      context.font = `600 ${font}px "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif`;
      const [padding, line] = [font * 0.4, font * 1.5];
      const box = context.measureText(text).width + padding * 2;
      context.fillStyle = 'rgba(0, 0, 0, 0.65)';
      context.fillRect(x + width - box, y + height - line, box, line);
      context.fillStyle = '#ffffff';
      context.textBaseline = 'middle';
      context.fillText(text, x + width - box + padding, y + height - line / 2);
    } finally {
      picture.close();
    }
  }
}
