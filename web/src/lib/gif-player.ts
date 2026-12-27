import type { Size } from './crop-box';
import { patchReader, type FollowFrame } from './follow-path';
import type { FrameRange } from './gif-edit';
import { startGifFrames } from './gif-job';
import type { Playhead } from './playhead';
import { UPRIGHT } from './turn';

export interface GifFrame {
  picture: ImageBitmap;
  startSec: number;
  endSec: number;
}

/** 預覽最大的邊長；再大畫面上也看不出來。 */
const MAX_SIDE = 1280;
/** 每一格都留在記憶體裡，合計不超過這麼多像素（約 160 MB）。 */
const MAX_PIXELS = 40_000_000;

/** 預覽要縮成多小，全部影格才放得進記憶體。 */
export const previewScale = (width: number, height: number, frames: number) =>
  Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height * frames)));

/**
 * 逐格播放動圖。瀏覽器的 <img> 不能暫停，也不知道播到哪裡。
 * 時間永遠停在某一格的開頭；換格、播放與暫停時送出和影片一樣的事件。
 */
export class GifPlayer extends EventTarget implements Playhead {
  index = 0;
  paused = true;
  /** 播放時只播這幾格；仍然可以自己選其他格。 */
  range: FrameRange | null = null;
  readonly frames: readonly GifFrame[];
  #timer = 0;

  constructor(frames: readonly GifFrame[]) {
    super();
    this.frames = frames;
  }

  get currentTime() {
    return this.frames[this.index]!.startSec;
  }

  set currentTime(sec: number) {
    const at = this.frames.findIndex(({ endSec }) => sec < endSec);
    this.show(at < 0 ? this.frames.length - 1 : at);
  }

  get frameEnd() {
    return this.frames[this.index]!.endSec;
  }

  get picture() {
    return this.frames[this.index]!.picture;
  }

  show(index: number): void {
    this.index = Math.min(this.frames.length - 1, Math.max(0, index));
    this.dispatchEvent(new Event('timeupdate'));
  }

  play(): void {
    if (!this.paused) return;
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    this.#wait();
  }

  pause(): void {
    if (this.paused) return;
    clearTimeout(this.#timer);
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }

  /** 停下來並放掉所有畫面。 */
  close(): void {
    this.pause();
    for (const { picture } of this.frames) picture.close();
  }

  #wait(): void {
    clearTimeout(this.#timer);
    this.#timer = window.setTimeout(() => {
      const { first, end } = this.range ?? { first: 0, end: this.frames.length };
      const next = this.index + 1;
      this.show(next < first || next >= end ? first : next);
      this.#wait();
    }, Math.round((this.frameEnd - this.currentTime) * 1000));
  }
}

/** 從 `fromSec` 那一格到 `toSec` 的每一格，給自動跟著移動用。預覽可能縮小過，照原本的大小畫。 */
export async function* gifFrames(frames: readonly GifFrame[], { width, height }: Size, fromSec: number, toSec: number): AsyncGenerator<FollowFrame> {
  const context = new OffscreenCanvas(8, 8).getContext('2d', { willReadFrequently: true })!;
  for (const { picture, startSec, endSec } of frames) {
    if (endSec <= fromSec || startSec >= toSec) continue;
    yield { atSec: startSec, read: patchReader(context, (to) => to.drawImage(picture, 0, 0, width, height)) };
    // 讓進度與「停在這裡」有機會更新。
    await new Promise((resolve) => { setTimeout(resolve); });
  }
}

interface GifPlayerRequest {
  wasmUrl: string;
  buffer: ArrayBuffer;
  onProgress: (percent: number) => void;
}

/** 取出每一格做成預覽。`signal` 中止時丟出錯誤。 */
export async function loadGifPlayer({ wasmUrl, buffer, onProgress }: GifPlayerRequest, signal: AbortSignal): Promise<GifPlayer> {
  const frames: GifFrame[] = [];
  let elapsed = 0;
  const edit = { area: null, turn: UPRIGHT, frames: null, order: 'forward', speed: 1, layers: [] } as const;
  try {
    for await (const { image, ms, count } of startGifFrames({ type: 'frames', wasmUrl, buffer, edit }, signal)) {
      const scale = previewScale(image.width, image.height, count);
      const size = { resizeWidth: Math.max(1, Math.round(image.width * scale)), resizeHeight: Math.max(1, Math.round(image.height * scale)) };
      const picture = await createImageBitmap(image, scale < 1 ? { ...size, resizeQuality: 'medium' } : {});
      // 取到 1/100 秒，才會和欄位裡的秒數完全相同。
      const at = (time: number) => Math.round(time / 10) / 100;
      frames.push({ picture, startSec: at(elapsed), endSec: at(elapsed + ms) });
      elapsed += ms;
      signal.throwIfAborted();
      onProgress(Math.min(99, Math.floor((frames.length / count) * 100)));
    }
  } catch (failure) {
    for (const { picture } of frames) picture.close();
    throw failure;
  }
  return new GifPlayer(frames);
}
