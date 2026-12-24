import { decodeImage } from './decode-image';
import { errorMessage } from './error-message';
import { placeImage } from './gif-build';
import { planSlides, slideAt, type SlideTime } from './slideshow-plan';

export interface Slide {
  file: File;
  seconds: number;
}

export interface SlideLook {
  /** 比例和影片不同時：周圍放模糊的同一張照片、周圍留單色，或填滿並裁掉超出的部分。 */
  fit: 'blur' | 'color' | 'cover';
  color: string;
  /** 照片慢慢放大或縮小。 */
  zoom: boolean;
  /** 0 是直接換下一張。 */
  fadeSec: number;
}

interface PreparedSlide {
  background: OffscreenCanvas;
  photo: OffscreenCanvas;
  /** 照片在畫面上的大小；放在正中間。 */
  width: number;
  height: number;
  /** 照片填滿整個畫面，放大時超出的部分會被切掉。 */
  fills: boolean;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const ZOOM = 0.08;
/** 模糊的背景先縮到這麼小（短邊），再放大回來。 */
const BLUR_SIDE = 32;

function createLayer(width: number, height: number) {
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('瀏覽器無法繪製圖片');
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

/** Safari 的畫布沒有模糊濾鏡，所以用縮小再逐步放大的方式。 */
function drawBlurred(context: Context2D, image: ImageBitmap, width: number, height: number): void {
  const scale = BLUR_SIDE / Math.min(width, height);
  let small = createLayer(width * scale, height * scale);
  const { x, y, width: drawWidth, height: drawHeight } = placeImage(image, small.canvas, 'cover');
  small.context.drawImage(image, x, y, drawWidth, drawHeight);
  while (small.canvas.width * 2 < width) {
    const next = createLayer(small.canvas.width * 2, small.canvas.height * 2);
    next.context.drawImage(small.canvas, 0, 0, next.canvas.width, next.canvas.height);
    small = next;
  }
  context.drawImage(small.canvas, 0, 0, width, height);
  // 背景暗一點，主角才明顯。
  context.fillStyle = 'rgba(0, 0, 0, 0.35)';
  context.fillRect(0, 0, width, height);
}

async function prepareSlide(file: File, width: number, height: number, { fit, color }: SlideLook): Promise<PreparedSlide> {
  let image: ImageBitmap | null = null;
  try {
    image = await decodeImage(file);
    const box = placeImage(image, { width, height }, fit === 'cover' ? 'cover' : 'contain');
    const fills = box.width >= width * 0.99 && box.height >= height * 0.99;
    const visible = { width: Math.min(box.width, width), height: Math.min(box.height, height) };
    const background = createLayer(width, height);
    background.context.fillStyle = fit === 'color' ? color : '#000000';
    background.context.fillRect(0, 0, width, height);
    if (fit === 'blur' && !fills) drawBlurred(background.context, image, width, height);
    // 會放大的照片多留一些像素，放大後才清楚。
    const room = fills ? 1 + ZOOM : 1;
    const photo = createLayer(visible.width * room, visible.height * room);
    const [sourceWidth, sourceHeight] = [(image.width * visible.width) / box.width, (image.height * visible.height) / box.height];
    photo.context.drawImage(image, (image.width - sourceWidth) / 2, (image.height - sourceHeight) / 2, sourceWidth, sourceHeight,
      0, 0, photo.canvas.width, photo.canvas.height);
    return { background: background.canvas, photo: photo.canvas, ...visible, fills };
  } catch (failure) {
    throw new Error(`${file.name}：${errorMessage(failure, '無法讀取圖片')}`);
  } finally {
    image?.close();
  }
}

/** 畫出任何一個時間的畫面。預覽和輸出共用，只有尺寸不同。同時只留前後幾張，張數多也不會用光記憶體。 */
export class SlidePainter {
  readonly times: readonly SlideTime[];
  readonly totalSec: number;
  private readonly prepared = new Map<number, PreparedSlide>();
  private readonly loading = new Map<number, Promise<void>>();
  /** 淡入的那一張先畫在這裡，再整張半透明蓋上去。 */
  private readonly scratch: ReturnType<typeof createLayer>;

  constructor(
    private readonly slides: readonly Slide[], private readonly look: SlideLook, private readonly width: number, private readonly height: number,
  ) {
    const { times, totalSec } = planSlides(slides.map(({ seconds }) => seconds), look.fadeSec);
    this.times = times;
    this.totalSec = totalSec;
    this.scratch = createLayer(width, height);
  }

  /** 準備好這個時間要用的照片，並開始讀下一張。已經準備好時立刻回傳 null。 */
  prepare(timeSec: number): Promise<unknown> | null {
    const { index, shown } = slideAt(this.times, timeSec);
    for (const kept of this.prepared.keys()) if (Math.abs(kept - index) > 1) this.prepared.delete(kept);
    const needed = [index, ...(shown < 1 ? [index - 1] : [])].map((each) => this.load(each)).filter((job) => job !== null);
    // 下一張讀不到時，輪到它再回報。
    if (index + 1 < this.slides.length) this.load(index + 1)?.catch(() => undefined);
    return needed.length ? Promise.all(needed) : null;
  }

  /** 兩個時間的畫面一樣時，回傳的值也一樣，不必重畫。 */
  stateAt(timeSec: number): string {
    const { index, shown } = slideAt(this.times, timeSec);
    return this.look.zoom || shown < 1 ? `${timeSec}` : `第 ${index} 張`;
  }

  draw(context: Context2D, timeSec: number): void {
    const { index, elapsedSec, shown } = slideAt(this.times, timeSec);
    if (shown < 1) {
      const { startSec } = this.times[index - 1]!;
      this.paint(context, index - 1, timeSec - startSec);
      this.paint(this.scratch.context, index, elapsedSec);
      context.globalAlpha = shown;
      context.drawImage(this.scratch.canvas, 0, 0);
      context.globalAlpha = 1;
    } else this.paint(context, index, elapsedSec);
  }

  private load(index: number): Promise<void> | null {
    if (this.prepared.has(index)) return null;
    let job = this.loading.get(index);
    if (!job) {
      job = prepareSlide(this.slides[index]!.file, this.width, this.height, this.look)
        .then((slide) => void this.prepared.set(index, slide))
        .finally(() => this.loading.delete(index));
      this.loading.set(index, job);
    }
    return job;
  }

  private paint(context: Context2D, index: number, elapsedSec: number): void {
    const slide = this.prepared.get(index);
    if (!slide) return;
    context.drawImage(slide.background, 0, 0);
    let scale = 1;
    if (this.look.zoom) {
      // 一張放大、一張縮小，輪流換。
      const progress = Math.min(1, elapsedSec / this.times[index]!.visibleSec);
      const grown = index % 2 ? 1 - progress : progress;
      // 沒有填滿的照片從小一點長到剛好，才不會被切到。
      scale = (slide.fills ? 1 : 1 - ZOOM) + ZOOM * grown;
    }
    const [width, height] = [slide.width * scale, slide.height * scale];
    context.imageSmoothingQuality = 'high';
    context.drawImage(slide.photo, (this.width - width) / 2, (this.height - height) / 2, width, height);
  }
}
