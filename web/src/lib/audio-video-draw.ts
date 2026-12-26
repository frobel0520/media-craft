import { AUDIO_VIDEO_FPS, BAR_COUNT, readableOn, wrapText, type Bars } from './audio-video-plan';
import { SlidePainter, type SlideLook } from './slideshow-draw';

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface AudioVideoLook {
  picture: File | null;
  fit: SlideLook['fit'];
  /** 沒有圖片時的背景，或圖片周圍的顏色。 */
  color: string;
  /** 第一行比較大。 */
  text: string;
  bars: Bars | null;
}

const FONT = '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif';

/** 畫出影片的畫面，預覽和輸出共用。除了長條，其他都不會動，所以只畫一次。 */
export class AudioVideoPainter {
  private readonly still: OffscreenCanvas;
  private readonly ink: string;
  private ready: Promise<void> | null = null;

  constructor(private readonly look: AudioVideoLook, private readonly width: number, private readonly height: number) {
    this.still = new OffscreenCanvas(width, height);
    this.ink = look.picture ? '#ffffff' : readableOn(look.color);
  }

  prepare(): Promise<void> {
    return this.ready ??= this.drawStill();
  }

  private async drawStill(): Promise<void> {
    const { look: { picture, fit, color, text, bars }, width, height } = this;
    const context = this.still.getContext('2d', { alpha: false })!;
    if (picture) {
      const painter = new SlidePainter([{ file: picture, seconds: 1 }], { fit, color, zoom: false, fadeSec: 0 }, width, height);
      await painter.prepare(0);
      painter.draw(context, 0);
    } else {
      context.fillStyle = color;
      context.fillRect(0, 0, width, height);
    }
    const unit = Math.min(width, height);
    if (picture && (text.trim() || bars)) {
      // 圖片上的字與長條下面墊一層暗色，淺色的圖片才看得清楚。
      const shade = context.createLinearGradient(0, height - unit * 0.55, 0, height);
      shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
      shade.addColorStop(1, 'rgba(0, 0, 0, 0.7)');
      context.fillStyle = shade;
      context.fillRect(0, height - unit * 0.55, width, unit * 0.55);
    }
    this.drawText(context, unit);
  }

  private drawText(context: Context2D, unit: number): void {
    const { look: { picture, text, bars }, width, height, ink } = this;
    const [title = '', ...rest] = text.trim().split('\n');
    if (!title) return;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillStyle = ink;
    let rows: Array<{ line: string; size: number; font: string }> = [];
    let total = 0;
    const layOut = (scale: number) => {
      rows = [];
      for (const [content, share, weight] of [[title, picture ? 0.062 : 0.085, 700], [rest.join('\n'), picture ? 0.042 : 0.052, 400]] as const) {
        const size = Math.round(unit * share * scale);
        const font = `${weight} ${size}px ${FONT}`;
        context.font = font;
        for (const line of wrapText(content, width * 0.86, (part) => context.measureText(part).width)) rows.push({ line, size, font });
      }
      total = rows.reduce((sum, { size }) => sum + size * 1.4, 0);
    };
    // 有圖片時放在下面，不擋住主角；沒有圖片時放中間。字太多時縮小到放得下。
    const bottom = height - unit * (picture ? (bars ? 0.24 : 0.07) : bars ? 0.36 : 0.06);
    const room = picture ? Math.min(unit * 0.42, bottom - unit * 0.06) : bottom - unit * 0.06;
    for (let scale = 1; layOut(scale), total > room && scale > 0.3;) scale *= 0.9;
    let top = picture ? bottom - total : Math.min(height * (bars ? 0.42 : 0.5) - total / 2, bottom - total);
    top = Math.max(unit * 0.06, top);
    for (const { line, size, font } of rows) {
      context.font = font;
      context.fillText(line, width / 2, top + size * 0.7);
      top += size * 1.4;
    }
  }

  /** 要先等 `prepare` 完成。 */
  draw(context: Context2D, timeSec: number): void {
    const { look: { bars, picture }, width, height, ink } = this;
    context.drawImage(this.still, 0, 0);
    if (!bars) return;
    const unit = Math.min(width, height);
    const frame = Math.min(bars.frames - 1, Math.max(0, Math.round(timeSec * AUDIO_VIDEO_FPS)));
    const step = (unit * 1.1 > width * 0.86 ? width * 0.86 : unit * 1.1) / BAR_COUNT;
    const thick = step * 0.62;
    const middle = height - unit * (picture ? 0.13 : 0.2);
    const tallest = unit * (picture ? 0.17 : 0.26);
    context.fillStyle = ink;
    context.beginPath();
    for (let bar = 0; bar < BAR_COUNT; bar++) {
      const tall = Math.max(thick, (bars.levels[frame * BAR_COUNT + bar]! / 255) * tallest);
      context.roundRect((width - step * BAR_COUNT) / 2 + step * bar + (step - thick) / 2, middle - tall / 2, thick, tall, thick / 2);
    }
    context.fill();
  }
}
