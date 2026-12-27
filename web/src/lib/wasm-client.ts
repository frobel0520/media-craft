import type { InspectReport, SvgCleanReport } from '../types';
import { encodeSvgFlags, type SvgSettings } from './svg-settings';
import type { GifBuildOptions } from './gif-build';
import type { GifEdit } from './gif-edit';
import type { GifInfo, GifSettings } from './gif-target';
import type { Turn } from './turn';

/** 左、上、寬、高（寬 0 是整個畫面）、方向、第幾格到第幾格（end 0 是全部）、順序、速度百分比。 */
type GifEditArguments = [left: number, top: number, width: number, height: number, turn: number, first: number, end: number, order: number, speedPercent: number];

/** 往右轉幾次，左右對調加 4，上下對調加 8。 */
const turnNumber = ({ rotation, flipH, flipV }: Turn) => rotation / 90 + (flipH ? 4 : 0) + (flipV ? 8 : 0);

const gifEditArguments = ({ area, turn, frames, order, speed }: GifEdit): GifEditArguments =>
  [area?.x ?? 0, area?.y ?? 0, area?.width ?? 0, area?.height ?? 0, turnNumber(turn), frames?.first ?? 0, frames?.end ?? 0, ['forward', 'backward', 'both'].indexOf(order), Math.round(speed * 100)];

interface MediaWasmExports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  last_output_ptr(): number;
  last_output_len(): number;
  inspect_image_wasm(ptr: number, len: number): number;
  strip_metadata_wasm(ptr: number, len: number): number;
  edit_photo_wasm(ptr: number, len: number, year: number, month: number, day: number, hour: number, minute: number, second: number, dpi: number): number;
  zip_begin(): void;
  zip_add_file(namePtr: number, nameLen: number, dataPtr: number, dataLen: number): number;
  zip_finish(): number;
  encode_bmp_wasm(ptr: number, len: number, width: number, height: number): number;
  encode_ico_wasm(ptr: number, len: number, width: number, height: number): number;
  encode_wav_wasm(ptr: number, len: number, sampleRate: number, channels: number): number;
  optimize_gif_wasm(ptr: number, len: number): number;
  inspect_gif_wasm(ptr: number, len: number): number;
  compress_gif_wasm(
    ptr: number,
    len: number,
    maxWidth: number,
    colors: number,
    frameStep: number,
    tolerance: number,
  ): number;
  gif_begin(width: number, height: number, transparent: number, dither: number, plays: number): number;
  gif_add_frame(ptr: number, len: number, delay: number): number;
  gif_finish(): number;
  encode_webp_wasm(ptr: number, len: number, width: number): number;
  gif_add_layer(
    ptr: number, len: number, left: number, top: number, width: number, height: number, first: number, end: number, columns: number, rows: number,
  ): void;
  edit_gif_wasm(ptr: number, len: number, ...edit: GifEditArguments): number;
  gif_frames_begin(ptr: number, len: number, ...edit: GifEditArguments): number;
  gif_frames_next(): number;
  gif_frames_end(): void;
  clean_svg_wasm(ptr: number, len: number, flags: number): number;
  svg_last_error(): number;
  svg_last_report(): number;
  ac3_open(): number;
  ac3_decode(decoder: number, ptr: number, len: number): number;
  ac3_close(decoder: number): void;
  mp3_begin(sampleRate: number, kbps: number, channels: number): number;
  mp3_add(ptr: number, len: number, channels: number): number;
  mp3_finish(total: number): number;
  tiff_pages(ptr: number, len: number): number;
  tiff_page(ptr: number, len: number, page: number): number;
  tiff_jpeg(ptr: number, len: number, page: number, piece: number): number;
}

const SVG_ERROR_MESSAGES: Record<number, string> = {
  1: 'SVG 超過 20 MB，無法處理',
  2: 'SVG 的文字編碼不是 UTF-8，無法處理',
  3: 'SVG 格式有誤（標籤沒有關閉或屬性重複），無法處理',
  4: '這不是 SVG 檔案（最外層必須是 <svg>）',
  5: 'SVG 的結構太複雜（超過 256 層），無法處理',
};

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

export interface Ac3Stream {
  /** 解開一個封包。`planes` 先放完左聲道再放右聲道；壞掉的部分是靜音，不是 AC-3 時回傳 null。 */
  decode(bytes: Uint8Array): { planes: Float32Array<ArrayBuffer>; channels: number; sampleRate: number } | null;
  close(): void;
}

export interface Mp3Stream {
  /** 播放時，聲音前面會多出這麼多個取樣的空白。 */
  delay: number;
  /** 加入一段聲音，先放完左聲道再放右聲道。回傳已經完成的幾格，可能是空的。 */
  add(planes: Float32Array): Uint8Array;
  /** 寫完剩下的幾格。 */
  finish(): Uint8Array;
}

/** 一頁 TIFF；還沒依方向轉正，也還沒拉成正確的比例。 */
export interface TiffPage {
  width: number;
  height: number;
  /** 和 EXIF 相同的方向編號。 */
  orientation: number;
  /** 顯示時的高度是千分之幾；傳真上下和左右的密度不同。 */
  stretchPermille: number;
  /** 色彩描述檔在檔案裡的位置與長度。 */
  profile: [at: number, length: number] | null;
  cmyk: boolean;
  /** 像素是 C、M、Y、K，要用描述檔換算；有透明度的已經換成 RGB。 */
  inks: boolean;
  /** 由幾個 JPEG 拼成；0 是一般的像素。 */
  jpegs: number;
  /** 每一塊的寬與高，從左到右、再往下排。 */
  piece: [width: number, height: number];
}
export interface TiffProblem {
  problem: 'damaged' | 'large' | 'packing' | 'colours';
}

export interface TiffFile {
  pages: Array<TiffPage | TiffProblem>;
  /** 沒有轉正的 RGBA 像素；`inks` 的是四種墨水。 */
  pixels(page: number): Uint8ClampedArray<ArrayBuffer>;
  /** 其中一塊；壞掉時是 null。 */
  jpeg(page: number, piece: number): Uint8Array<ArrayBuffer> | null;
  close(): void;
}

export interface PhotoNotes {
  /** 裝置的當地時間；照片只記年月日時分秒，沒有時區。 */
  moment?: Date;
  dpi?: number;
}
const EDIT_PROBLEMS: Record<number, string> = {
  1: '不能修改這種格式', 2: '檔案可能已損壞，讀不出裡面的紀錄', 3: '這個檔案沒有可以寫入的欄位',
};

export class MediaWasmEngine {
  private exports: MediaWasmExports;

  private constructor(private readonly module: WebAssembly.Module, instance: WebAssembly.Instance) {
    this.exports = instance.exports as unknown as MediaWasmExports;
  }

  static async load(wasmUrl: string): Promise<MediaWasmEngine> {
    const response = await fetch(wasmUrl);
    if (!response.ok) {
      throw new Error('工具載入失敗，請檢查網路後重新整理頁面');
    }
    const bytes = await response.arrayBuffer();
    const { module, instance } = await WebAssembly.instantiate(bytes, {});
    return new MediaWasmEngine(module, instance);
  }

  /** 記憶體另外算的一份。用過的記憶體不會縮小，所以很占記憶體的工作用完就丟。 */
  async fresh(): Promise<MediaWasmEngine> {
    return new MediaWasmEngine(this.module, await WebAssembly.instantiate(this.module, {}));
  }

  private writeBytes(data: Uint8Array | Uint8ClampedArray): { ptr: number; len: number } {
    const len = data.byteLength;
    const ptr = this.exports.alloc(len);
    if (ptr === 0) {
      throw new Error('記憶體不足，檔案可能超過 100 MB 上限');
    }
    new Uint8Array(this.exports.memory.buffer, ptr, len).set(data);
    return { ptr, len };
  }

  private readLastOutput(): Uint8Array {
    const ptr = this.exports.last_output_ptr();
    const len = this.exports.last_output_len();
    if (ptr === 0 || len === 0) {
      return new Uint8Array(0);
    }
    return new Uint8Array(this.exports.memory.buffer, ptr, len).slice();
  }

  inspectImage(bytes: Uint8Array): InspectReport {
    if (bytes.byteLength === 0) {
      throw new Error('圖片檔案沒有內容');
    }
    const { ptr, len } = this.writeBytes(bytes);
    try {
      const outLen = this.exports.inspect_image_wasm(ptr, len);
      if (outLen === 0) {
        throw new Error('無法辨識這張圖片的內容');
      }
      const jsonBytes = this.readLastOutput();
      return JSON.parse(textDecoder.decode(jsonBytes)) as InspectReport;
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  /** 一次只能開一個；用完要關掉。 */
  openTiff(bytes: Uint8Array): TiffFile {
    const { ptr, len } = this.writeBytes(bytes);
    this.exports.tiff_pages(ptr, len);
    return {
      pages: JSON.parse(textDecoder.decode(this.readLastOutput())) as TiffFile['pages'],
      pixels: (page) => {
        this.exports.tiff_page(ptr, len, page);
        return new Uint8ClampedArray(this.readLastOutput().buffer as ArrayBuffer);
      },
      jpeg: (page, piece) => (this.exports.tiff_jpeg(ptr, len, page, piece) ? this.readLastOutput() as Uint8Array<ArrayBuffer> : null),
      close: () => this.exports.dealloc(ptr, len),
    };
  }

  stripMetadata(bytes: Uint8Array): Uint8Array {
    if (bytes.byteLength === 0) {
      throw new Error('圖片檔案沒有內容');
    }
    const { ptr, len } = this.writeBytes(bytes);
    try {
      const outLen = this.exports.strip_metadata_wasm(ptr, len);
      if (outLen === 0) {
        throw new Error('「只清除隱私資訊」支援 JPEG、PNG、WebP，其他格式請改用「壓縮與轉檔」');
      }
      return this.readLastOutput();
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  /** 只改拍攝日期或 dpi，畫面不動；沒有給的照舊。 */
  editPhoto(bytes: Uint8Array, { moment, dpi = 0 }: PhotoNotes): Uint8Array {
    const { ptr, len } = this.writeBytes(bytes);
    const [year, ...rest] = moment
      ? [moment.getFullYear(), moment.getMonth() + 1, moment.getDate(), moment.getHours(), moment.getMinutes(), moment.getSeconds()] as const : [0, 0, 0, 0, 0, 0] as const;
    try {
      const problem = this.exports.edit_photo_wasm(ptr, len, year, ...rest, dpi);
      if (problem) throw new Error(EDIT_PROBLEMS[problem] ?? '無法修改這張照片');
      return this.readLastOutput();
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  buildZip(entries: Array<{ name: string; bytes: Uint8Array }>): Uint8Array {
    this.exports.zip_begin();
    for (const entry of entries) {
      const nameBytes = textEncoder.encode(entry.name);
      const nameAlloc = this.writeBytes(nameBytes);
      const dataAlloc = this.writeBytes(entry.bytes);
      try {
        const ok = this.exports.zip_add_file(
          nameAlloc.ptr,
          nameAlloc.len,
          dataAlloc.ptr,
          dataAlloc.len,
        );
        if (ok !== 1) {
          throw new Error(`無法把 ${entry.name} 加入 ZIP`);
        }
      } finally {
        this.exports.dealloc(nameAlloc.ptr, nameAlloc.len);
        this.exports.dealloc(dataAlloc.ptr, dataAlloc.len);
      }
    }
    const zipLen = this.exports.zip_finish();
    if (zipLen === 0) {
      throw new Error('無法打包 ZIP');
    }
    return this.readLastOutput();
  }

  encodeBmp(rgba: Uint8Array, width: number, height: number): Uint8Array {
    const { ptr, len } = this.writeBytes(rgba);
    try {
      const outLen = this.exports.encode_bmp_wasm(ptr, len, width, height);
      if (outLen === 0) {
        throw new Error('無法產生 BMP');
      }
      return this.readLastOutput();
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  encodeIco(pngBytes: Uint8Array, width: number, height: number): Uint8Array {
    const { ptr, len } = this.writeBytes(pngBytes);
    try {
      const outLen = this.exports.encode_ico_wasm(ptr, len, width, height);
      if (outLen === 0) {
        throw new Error('無法產生 ICO（尺寸須在 256 × 256 以內）');
      }
      return this.readLastOutput();
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  encodeWav(pcmBytes: Uint8Array, sampleRate: number, channels: number): Uint8Array {
    const { ptr, len } = this.writeBytes(pcmBytes);
    try {
      const outLen = this.exports.encode_wav_wasm(ptr, len, sampleRate, channels);
      if (outLen === 0) {
        throw new Error('無法產生 WAV');
      }
      return this.readLastOutput();
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  optimizeGif(bytes: Uint8Array): Uint8Array {
    const { ptr, len } = this.writeBytes(bytes);
    try {
      if (!this.exports.optimize_gif_wasm(ptr, len)) throw new Error('無法讀取這個 GIF，檔案可能損壞，或尺寸與影格數超過上限');
      return this.readLastOutput();
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  inspectGif(bytes: Uint8Array): GifInfo {
    const { ptr, len } = this.writeBytes(bytes);
    try {
      if (this.exports.inspect_gif_wasm(ptr, len) === 0) throw new Error('GIF 格式不正確，或畫面超過 1,000 萬像素');
      return JSON.parse(textDecoder.decode(this.readLastOutput())) as GifInfo;
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  compressGif(bytes: Uint8Array, settings: GifSettings): Uint8Array {
    const { ptr, len } = this.writeBytes(bytes);
    try {
      const { maxWidth, colors, frameStep, tolerance } = settings;
      if (this.exports.compress_gif_wasm(ptr, len, maxWidth, colors, frameStep, tolerance) === 0) {
        throw new Error('無法壓縮這個 GIF');
      }
      return this.readLastOutput();
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  /** 依序呼叫 beginGif、addGifFrame（每張一次）、finishGif。`plays` 是播放幾次，0 是一直重複。 */
  beginGif(width: number, height: number, { background, dither, plays }: Pick<GifBuildOptions, 'background' | 'dither'> & { plays: number }): void {
    if (this.exports.gif_begin(width, height, Number(background === null), Number(dither), plays) === 0) {
      throw new Error('GIF 尺寸太大');
    }
  }

  /** `delay` 的單位是 1/100 秒。 */
  addGifFrame(rgba: Uint8Array, delay: number): void {
    const { ptr, len } = this.writeBytes(rgba);
    try {
      if (this.exports.gif_add_frame(ptr, len, delay) === 0) throw new Error('無法加入這張圖片');
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  finishGif(): Uint8Array {
    if (this.exports.gif_finish() === 0) throw new Error('無法產生 GIF');
    return this.readLastOutput();
  }

  /** 無損的 WebP 畫面資料，不含檔頭。完全透明的像素不保留顏色。 */
  encodeWebp(rgba: Uint8Array | Uint8ClampedArray, width: number): Uint8Array {
    const { ptr, len } = this.writeBytes(rgba);
    try {
      if (this.exports.encode_webp_wasm(ptr, len, width) === 0) throw new Error('畫面太大，無法存成 WebP');
      return this.readLastOutput();
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  /** 接下來要編輯的 GIF 會蓋上這幾層。 */
  private addGifLayers(layers: GifEdit['layers']): void {
    for (const { area, first, end, cover } of layers) {
      const pixels = 'pixels' in cover ? this.writeBytes(cover.pixels) : { ptr: 0, len: 0 };
      const { columns, rows } = 'pixels' in cover ? { columns: 0, rows: 0 } : cover;
      this.exports.gif_add_layer(pixels.ptr, pixels.len, area.x, area.y, area.width, area.height, first, end, columns, rows);
      if (pixels.len) this.exports.dealloc(pixels.ptr, pixels.len);
    }
  }

  editGif(bytes: Uint8Array, edit: GifEdit): Uint8Array {
    const { ptr, len } = this.writeBytes(bytes);
    try {
      this.addGifLayers(edit.layers);
      if (this.exports.edit_gif_wasm(ptr, len, ...gifEditArguments(edit)) === 0) throw new Error('無法處理這個 GIF');
      return this.readLastOutput();
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }

  /** 依編輯後的順序逐格取出畫面；`delay` 的單位是 1/100 秒。同時只能讀一個 GIF。 */
  *gifFrames(bytes: Uint8Array, edit: GifEdit): Generator<{ pixels: Uint8Array; delay: number; count: number }, void> {
    const { ptr, len } = this.writeBytes(bytes);
    try {
      this.addGifLayers(edit.layers);
      const count = this.exports.gif_frames_begin(ptr, len, ...gifEditArguments(edit));
      if (count === 0) throw new Error('無法處理這個 GIF');
      for (let delay = this.exports.gif_frames_next(); delay > 0; delay = this.exports.gif_frames_next()) {
        yield { pixels: this.readLastOutput(), delay, count };
      }
    } finally {
      this.exports.gif_frames_end();
      this.exports.dealloc(ptr, len);
    }
  }

  /** 開始解一條 AC-3 聲音，可以同時解好幾條；不用時要關掉。 */
  openAc3(): Ac3Stream {
    const decoder = this.exports.ac3_open();
    return {
      decode: (bytes) => {
        if (bytes.byteLength === 0) return null;
        const { ptr, len } = this.writeBytes(bytes);
        try {
          const format = this.exports.ac3_decode(decoder, ptr, len);
          if (format === 0) return null;
          return { planes: new Float32Array(this.readLastOutput().buffer as ArrayBuffer), channels: format >>> 24, sampleRate: format & 0xffffff };
        } finally {
          this.exports.dealloc(ptr, len);
        }
      },
      close: () => this.exports.ac3_close(decoder),
    };
  }

  /** 開始寫一個固定位元率的 MP3，一次只能寫一個。取樣率、位元率或聲道數不合時回傳 null。 */
  openMp3(sampleRate: number, kbps: number, channels: number): Mp3Stream | null {
    const delay = this.exports.mp3_begin(sampleRate, kbps, channels);
    if (delay === 0) return null;
    let total = 0;
    return {
      delay,
      add: (planes) => {
        if (planes.length === 0) return new Uint8Array(0);
        const { ptr, len } = this.writeBytes(new Uint8Array(planes.buffer, planes.byteOffset, planes.byteLength));
        try {
          this.exports.mp3_add(ptr, len, channels);
          total += planes.length / channels;
          return this.readLastOutput();
        } finally {
          this.exports.dealloc(ptr, len);
        }
      },
      finish: () => {
        this.exports.mp3_finish(total);
        return this.readLastOutput();
      },
    };
  }

  cleanSvg(bytes: Uint8Array, settings: SvgSettings): { svg: Uint8Array; report: SvgCleanReport } {
    if (bytes.byteLength === 0) {
      throw new Error('SVG 檔案沒有內容');
    }
    const { ptr, len } = this.writeBytes(bytes);
    try {
      const outLen = this.exports.clean_svg_wasm(ptr, len, encodeSvgFlags(settings));
      if (outLen === 0) {
        const code = this.exports.svg_last_error();
        throw new Error(SVG_ERROR_MESSAGES[code] ?? '無法清理這個 SVG');
      }
      const svg = this.readLastOutput();
      this.exports.svg_last_report();
      const report = JSON.parse(textDecoder.decode(this.readLastOutput())) as SvgCleanReport;
      return { svg, report };
    } finally {
      this.exports.dealloc(ptr, len);
    }
  }
}
