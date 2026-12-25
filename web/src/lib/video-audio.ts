import {
  type AudioSample, BlobSource, BufferTarget, canEncodeAudio, Conversion, type ConversionAudioOptions, type ConversionCopyOptions, Input, MATROSKA, MP4, Output,
  QTFF, Quality, WavOutputFormat, WEBM,
} from 'mediabunny';
import './ac3-sound';
import { MAX_CHANNELS, splitIntoPackets } from './audio-packets';

type Extension = 'mp4' | 'webm' | 'mkv';

/**
 * 重新壓縮聲音的設定。`change` 會改變每一段聲音，例如剪接與變速。
 * 瀏覽器解不開的聲音（例如 DTS）只能照原樣放進輸出檔，不能因為它就放棄整部影片；放不下時由呼叫端發現。
 */
export async function audioOptions(input: Input, extension: Extension, bitrate: number, change?: (sample: AudioSample) => AudioSample[]): Promise<ConversionAudioOptions> {
  const preferred = extension === 'mp4' ? 'aac' : 'opus';
  const track = await input.getPrimaryAudioTrack();
  if (!change && track && !(await track.canDecode())) return {};
  const canEncode = await canEncodeAudio(preferred, { bitrate });
  // 例如 Linux 沒有 AAC 編碼器：原本就是 AAC 時直接複製，否則改用瀏覽器有的編碼。剪接與變速一定要重新編碼，不能複製。
  // AC-3 可以複製進 MP4，但多數瀏覽器與手機播不出來，所以有 Opus 時改用它。
  const replacesAc3 = (await track?.getCodec()) === 'ac3' && (await canEncodeAudio('opus', { bitrate }));
  if (!canEncode && !change && !replacesAc3) return {};
  const codec = canEncode ? preferred : 'opus';
  const channels = (await track?.getNumberOfChannels()) ?? 0;
  return {
    codec,
    quality: new Quality({ bitrate }),
    process: (sample) => (change ? change(sample) : [sample]).flatMap((piece) => {
      const packets = splitIntoPackets(piece, codec);
      if (piece !== sample) piece.close();
      return packets;
    }),
    ...(channels > MAX_CHANNELS && { numberOfChannels: MAX_CHANNELS }),
  };
}

/** 畫面原封不動複製時，聲音怎麼處理：到處都能播就一起複製，否則只重新壓縮聲音，畫面不受影響。 */
export async function soundForCopy(input: Input, extension: Extension, supported: readonly string[], bitrate: number): Promise<{ audio: ConversionAudioOptions; copy: ConversionCopyOptions }> {
  const track = await input.getPrimaryAudioTrack();
  const codec = await track?.getCodec();
  const fits = codec && (extension === 'mp4' ? codec === 'aac' : supported.includes(codec));
  if (!track || fits || !(await track.canDecode())) return { audio: {}, copy: { mode: 'forced' } };
  return { audio: await audioOptions(input, extension, bitrate), copy: { mode: 'preferred' } };
}

/** 把影片的聲音解成 WAV；沒有聲音或讀不到時丟出錯誤。 */
export async function readAsWav(file: File): Promise<ArrayBuffer> {
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM, MATROSKA] });
  try {
    const target = new BufferTarget();
    const channels = Math.min(MAX_CHANNELS, (await (await input.getPrimaryAudioTrack())?.getNumberOfChannels()) ?? MAX_CHANNELS);
    const conversion = await Conversion.init({
      input, output: new Output({ format: new WavOutputFormat(), target }), tracks: 'primary',
      video: { discard: true }, audio: { codec: 'pcm-f32', numberOfChannels: channels }, tags: {}, showWarnings: false,
    });
    await conversion.execute();
    return target.buffer!;
  } finally {
    input.dispose();
  }
}
