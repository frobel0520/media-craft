import { type AudioCodec, type AudioSample, CustomAudioEncoder, EncodedPacket, registerEncoder } from 'mediabunny';
import type { Mp3Request, Mp3Response } from '../workers/mp3.worker';
import { MP3_FRAME_SAMPLES, MP3_KBPS, MP3_SAMPLE_RATES, splitMp3Frames } from './mp3-frames';
import { currentWasmUrl } from './wasm-url';

/** 還沒處理完的聲音超過這麼多秒就先等一下，免得記憶體越堆越多。 */
const MAX_WAITING_SEC = 4;

/**
 * 瀏覽器都不能輸出 MP3，所以自己編碼，在另一個執行緒做，畫面不會卡住。
 * 載入這個檔案就會登記；要輸出 MP3 的模組都要載入它。
 */
class Mp3SoundEncoder extends CustomAudioEncoder {
  private worker: Worker | null = null;
  /** 依送出的順序等回覆。 */
  private waiting: Array<{ resolve: (answer: Mp3Response) => void; reject: (reason: Error) => void }> = [];
  private delay = 0;
  private written = 0;
  private pendingFrames = 0;
  private queue: Promise<unknown> = Promise.resolve();

  static override supports(codec: AudioCodec, { sampleRate, numberOfChannels, bitrate }: AudioEncoderConfig): boolean {
    return codec === 'mp3' && MP3_SAMPLE_RATES.includes(sampleRate) && numberOfChannels <= 2 && MP3_KBPS.includes((bitrate ?? 0) / 1000);
  }

  async init(): Promise<void> {
    const worker = new Worker(new URL('../workers/mp3.worker.ts', import.meta.url), { type: 'module' });
    this.worker = worker;
    worker.onmessage = ({ data }: MessageEvent<Mp3Response>) => this.waiting.shift()?.resolve(data);
    worker.onerror = () => this.fail(new Error('MP3 編碼器載入失敗，請檢查網路後再試一次'));
    const { sampleRate, numberOfChannels: channels, bitrate } = this.config;
    const answer = await this.ask({ type: 'open', wasmUrl: currentWasmUrl(), sampleRate, kbps: bitrate! / 1000, channels });
    if ('delay' in answer) this.delay = answer.delay;
  }

  async encode(sample: AudioSample): Promise<void> {
    const { numberOfFrames, numberOfChannels } = sample;
    const planes = new Float32Array(numberOfFrames * numberOfChannels);
    for (let channel = 0; channel < numberOfChannels; channel += 1) {
      sample.copyTo(planes.subarray(channel * numberOfFrames, (channel + 1) * numberOfFrames), { planeIndex: channel, format: 'f32-planar' });
    }
    this.pendingFrames += numberOfFrames;
    const done = this.write({ type: 'add', planes }, [planes.buffer]).finally(() => { this.pendingFrames -= numberOfFrames; });
    this.queue = done;
    // 失敗時由下一次等待或 `flush` 丟出。
    done.catch(() => undefined);
    if (this.pendingFrames > MAX_WAITING_SEC * this.config.sampleRate) await done;
  }

  async flush(): Promise<void> {
    await this.queue;
    await this.write({ type: 'finish' });
  }

  close(): void {
    this.worker?.terminate();
    this.worker = null;
    this.fail(new Error('已取消'));
  }

  private fail(reason: Error): void {
    for (const { reject } of this.waiting.splice(0)) reject(reason);
  }

  private async ask(request: Mp3Request, transfer: Transferable[] = []): Promise<Exclude<Mp3Response, { error: string }>> {
    const answer = await new Promise<Mp3Response>((resolve, reject) => {
      if (!this.worker) return reject(new Error('已取消'));
      this.waiting.push({ resolve, reject });
      this.worker.postMessage(request, transfer);
    });
    if ('error' in answer) throw new Error(answer.error);
    return answer;
  }

  private async write(request: Mp3Request, transfer?: Transferable[]): Promise<void> {
    const answer = await this.ask(request, transfer);
    if (!('frames' in answer)) return;
    const { sampleRate, numberOfChannels } = this.config;
    for (const frame of splitMp3Frames(answer.frames)) {
      // 開頭的空白從負的時間算起，函式庫會把它寫進檔案，播放器才知道要跳過。
      this.onPacket(new EncodedPacket(frame, 'key', (this.written - this.delay) / sampleRate, MP3_FRAME_SAMPLES / sampleRate),
        { decoderConfig: { codec: 'mp3', sampleRate, numberOfChannels } });
      this.written += MP3_FRAME_SAMPLES;
    }
  }
}

registerEncoder(Mp3SoundEncoder);
