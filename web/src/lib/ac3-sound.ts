import { type AudioCodec, AudioSample, CustomAudioDecoder, type EncodedPacket, registerDecoder } from 'mediabunny';
import type { Ac3Stream, MediaWasmEngine } from './wasm-client';
import { currentWasmUrl } from './wasm-url';

/** 每個 AC-3 封包的長度固定。 */
const FRAME_SAMPLES = 1536;

let engine: Promise<MediaWasmEngine> | null = null;

function loadEngine(): Promise<MediaWasmEngine> {
  engine ??= import('./wasm-client').then(({ MediaWasmEngine: Engine }) => Engine.load(currentWasmUrl())).catch((error: unknown) => {
    // 可能只是暫時斷線，下次再試。
    engine = null;
    throw error;
  });
  return engine;
}

/**
 * 攝影機、電視錄影與很多 MKV 的聲音是 AC-3，多數瀏覽器讀不到，所以自己解。環繞音效混成立體聲。
 * 載入這個檔案就會登記；要讀影片或聲音的模組都要載入它。
 */
class Ac3SoundDecoder extends CustomAudioDecoder {
  private stream: Ac3Stream | null = null;
  private last = { channels: 0, sampleRate: 0 };

  static override supports(codec: AudioCodec): boolean {
    return codec === 'ac3';
  }

  async init(): Promise<void> {
    this.last = { channels: Math.min(2, this.config.numberOfChannels), sampleRate: this.config.sampleRate };
    this.stream = (await loadEngine()).openAc3();
  }

  decode(packet: EncodedPacket): void {
    const sound = this.stream!.decode(packet.data);
    if (sound) this.last = { channels: sound.channels, sampleRate: sound.sampleRate };
    const { channels: numberOfChannels, sampleRate } = this.last;
    // 完全讀不懂的封包換成一樣長的靜音，後面的聲音才不會提早。
    const data = sound?.planes ?? new Float32Array(FRAME_SAMPLES * numberOfChannels);
    this.onSample(new AudioSample({ data, format: 'f32-planar', numberOfChannels, sampleRate, timestamp: packet.timestamp }));
  }

  flush(): void {}

  close(): void {
    this.stream?.close();
    this.stream = null;
  }
}

registerDecoder(Ac3SoundDecoder);
