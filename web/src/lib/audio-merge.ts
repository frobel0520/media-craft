import {
  ADTS, type AudioCodec, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, FLAC, Input, MATROSKA, type MetadataTags, MP3, Mp3OutputFormat, MP4, Mp4OutputFormat, OGG,
  OggOutputFormat, Output, type OutputFormat, QTFF, Quality, WAVE, WavOutputFormat, WEBM,
} from 'mediabunny';
import './ac3-sound';
import type { AudioFormatId } from './audio-format';
import { AudioJoiner, FixedBlocks, type Stereo } from './audio-join';
import type { AudioInfo } from './audio-merge-plan';
import { packetFrames } from './audio-packets';
import { packSample, takePlanes } from './audio-sample';
import type { DenoiseLevel } from './denoise';
import { LoudnessMeter, scalePlanes, StepLimiter } from './loudness';
import './mp3-sound';
import { measureNoise, removeNoise, type Noise, type SoundPiece } from './sound-noise';

export interface AudioMergeRequest {
  clips: ReadonlyArray<{ file: File; info: AudioInfo }>;
  gapSec: number;
  format: AudioFormatId;
  /** WAV 不使用。 */
  bitrate: number;
  sampleRate: number;
  channels: 1 | 2;
  /** 保留第一段的歌名、演出者、專輯與封面。WAV 存不了中文，不寫。 */
  keepTags?: boolean;
  /** 每段都調成這個音量（LUFS）；null 是維持原本的音量。 */
  loudness?: number | null;
  /** 每段各自去除一直都在的雜音；null 是不去除。 */
  denoise?: DenoiseLevel | null;
  /** 第一段之前與最後一段之後各留多少空白。 */
  leadSec?: number;
  tailSec?: number;
  /** 接好之後再加上別的聲音；`from` 是這一小段在輸出裡從第幾格開始。 */
  mix?: (piece: Stereo, from: number) => Stereo;
  onProgress: (percent: number) => void;
  registerAbort: (stop: () => void) => void;
}

const CODECS: Record<AudioFormatId, AudioCodec> = { wav: 'pcm-s16', mp3: 'mp3', m4a: 'aac', opus: 'opus' };

export const openAudio = (file: File) =>
  new Input({ source: new BlobSource(file), formats: [MP3, WAVE, MP4, QTFF, OGG, FLAC, ADTS, WEBM, MATROSKA] });

const FORMATS: Record<AudioFormatId, () => OutputFormat> = {
  wav: () => new WavOutputFormat(), mp3: () => new Mp3OutputFormat(), m4a: () => new Mp4OutputFormat({ fastStart: 'in-memory' }), opus: () => new OggOutputFormat(),
};

async function openTrack(input: Input) {
  const track = await input.getPrimaryAudioTrack();
  if (!track) throw new Error('檔案裡沒有聲音');
  if (!(await track.canDecode())) throw new Error('這個瀏覽器不支援它的格式');
  const start = Math.max(0, await track.getFirstTimestamp());
  return { track, start };
}

/** 讀出長度與規格；不能合併時丟出原因。 */
export async function inspectAudio(file: File): Promise<AudioInfo> {
  const input = openAudio(file);
  try {
    const { track, start } = await openTrack(input);
    const [end, sampleRate, channels] = await Promise.all([track.computeDuration(), track.getSampleRate(), track.getNumberOfChannels()]);
    if (!(end > start)) throw new Error('檔案裡沒有聲音');
    return { durationSec: end - start, sampleRate, channels };
  } finally {
    input.dispose();
  }
}

/** 只留和歌曲有關的欄位；備註與自訂欄位可能有個人資訊，不帶過去。 */
async function readTags(file: File): Promise<MetadataTags> {
  const input = openAudio(file);
  try {
    const { title, artist, album, albumArtist, trackNumber, tracksTotal, discNumber, discsTotal, genre, date, lyrics, images } = await input.getMetadataTags();
    // 很多檔案把封面標成「其他」，但 M4A 只能存標成封面的圖。
    const cover = images?.find(({ kind }) => kind === 'coverFront') ?? images?.[0];
    return {
      title, artist, album, albumArtist, trackNumber, tracksTotal, discNumber, discsTotal, genre, date, lyrics,
      ...(cover && { images: [{ data: cover.data, mimeType: cover.mimeType, kind: 'coverFront' }] }),
    };
  } catch {
    return {};
  } finally {
    input.dispose();
  }
}

/** 整段解開後在記憶體裡最多這麼大，約 25 分鐘的立體聲。 */
const MAX_WHOLE_BYTES = 512 * 1024 ** 2;

/** 有些瀏覽器說能逐段解碼，實際上會失敗（例如 WebKitGTK 的 FLAC）。短的檔案改成一次解開整段。 */
async function* decodeWhole(file: File, { sampleRate, channels }: AudioInfo) {
  const sound = await new OfflineAudioContext(channels, 1, sampleRate).decodeAudioData(await file.arrayBuffer());
  const planes = Array.from({ length: sound.numberOfChannels }, (_, channel) => sound.getChannelData(channel));
  for (let first = 0; first < sound.length; first += sound.sampleRate) {
    yield { planes: planes.map((plane) => plane.slice(first, first + sound.sampleRate)), sampleRate: sound.sampleRate, timestamp: first / sound.sampleRate };
  }
}

/** 依序讀出整段聲音，時間從開頭算起。 */
export async function* readSound(file: File, info: AudioInfo): AsyncGenerator<SoundPiece> {
  const input = openAudio(file);
  let started = false;
  try {
    const { track, start } = await openTrack(input);
    for await (const sample of new AudioSampleSink(track).samples()) {
      const { sampleRate, timestamp } = sample;
      started = true;
      yield { planes: takePlanes(sample), sampleRate, timestamp: timestamp - start };
    }
  } catch (error) {
    if (!started && info.durationSec * info.sampleRate * info.channels * 4 <= MAX_WHOLE_BYTES) {
      try {
        yield* decodeWhole(file, info);
        return;
      } catch {
        // 兩種方法都不行，照原本的方式說明。
      }
    }
    throw new Error(`${file.name}：讀到一半失敗，檔案可能損壞`, { cause: error });
  } finally {
    input.dispose();
  }
}

/** 統一音量與去除雜音都要先把每段聽過一遍，每一遍大約占全部時間的這麼多。 */
const MEASURE_SHARE = 0.25;

/** 依序解碼每段聲音，換成同樣的規格再接起來。一次只處理一小段，只有輸出檔會整個放在記憶體。取消時回傳 null。 */
export async function mergeAudio(req: AudioMergeRequest): Promise<ArrayBuffer | null> {
  const { sampleRate, channels, gapSec, loudness = null, denoise = null, leadSec = 0, tailSec = 0, mix } = req;
  const codec = CODECS[req.format];
  const target = new BufferTarget();
  const output = new Output({ format: FORMATS[req.format](), target });
  const source = new AudioSampleSource({ codec, ...(req.format !== 'wav' && { quality: new Quality({ bitrate: req.bitrate }) }) });
  output.addAudioTrack(source);
  let cancelled = false;
  req.registerAbort(() => {
    cancelled = true;
    void output.cancel().catch(() => undefined);
  });

  const totalFrames = (req.clips.reduce((sum, { info }) => sum + info.durationSec, 0) + gapSec * (req.clips.length - 1) + leadSec + tailSec) * sampleRate;
  const joiner = new AudioJoiner(sampleRate);
  // 每次剛好送一段壓縮的長度，WebKit 才會記對每段的時間。
  const blocks = new FixedBlocks(packetFrames(codec, sampleRate));
  // 調大聲或加在一起後可能超過上限。
  const limiter = loudness === null && !mix ? null : new StepLimiter(sampleRate);
  const soundSec = req.clips.reduce((sum, { info }) => sum + info.durationSec, 0);
  const encodeFrom = MEASURE_SHARE * (Number(loudness !== null) + Number(denoise !== null));
  let written = 0;
  let joined = 0;
  const encode = async (pieces: Iterable<Stereo>) => {
    for (const piece of pieces) {
      if (cancelled) return;
      const sample = packSample(piece, channels, sampleRate, written);
      written += piece[0].length;
      try {
        await source.add(sample);
      } finally {
        sample.close();
      }
    }
    if (!cancelled) req.onProgress(Math.min(99, Math.floor((encodeFrom + (1 - encodeFrom) * (written / totalFrames)) * 100)));
  };
  const pack = async (pieces: Iterable<Stereo>) => {
    for (const piece of pieces) await encode(blocks.push(piece));
  };
  const addSound = async (pieces: Iterable<Stereo>) => {
    if (!limiter) return pack(pieces);
    for (const piece of pieces) {
      await pack(limiter.push(mix ? mix(piece, joined) : piece));
      joined += piece[0].length;
    }
  };
  const addSilence = async (seconds: number) => {
    if (seconds <= 0) return;
    joiner.begin(seconds);
    await addSound(joiner.end());
  };
  /** 每段的雜音，以及要放大幾倍。 */
  const noises: (Noise | null)[] = [];
  const gains: number[] = [];
  const read = (index: number) => {
    const { file, info } = req.clips[index]!;
    const noise = noises[index];
    return noise ? removeNoise(readSound(file, info), noise) : readSound(file, info);
  };
  /** 把每段聽過一遍，`from` 是進度從哪裡開始算。 */
  const listen = async (from: number, visit: (pieces: AsyncIterable<SoundPiece>) => Promise<void>) => {
    let heardSec = 0;
    for (const [index, { info }] of req.clips.entries()) {
      const pieces = read(index);
      await visit((async function* () {
        for await (const piece of pieces) {
          if (cancelled) return;
          yield piece;
          req.onProgress(Math.floor((from + Math.min(1, (heardSec + piece.timestamp) / soundSec) * MEASURE_SHARE) * 100));
        }
      })());
      if (cancelled) return;
      heardSec += info.durationSec;
    }
  };

  try {
    if (req.keepTags && req.format !== 'wav') output.setMetadataTags(await readTags(req.clips[0]!.file));
    if (cancelled) return null;
    if (denoise !== null) await listen(0, async (pieces) => void noises.push(await measureNoise(pieces, denoise, () => cancelled)));
    if (cancelled) return null;
    if (loudness !== null) {
      await listen(encodeFrom - MEASURE_SHARE, async (pieces) => {
        let meter: LoudnessMeter | null = null;
        for await (const { planes, sampleRate: sourceRate } of pieces) {
          meter ??= new LoudnessMeter(sourceRate);
          meter.push(planes);
        }
        gains.push(meter?.gainTo(loudness) ?? 1);
      });
    }
    if (cancelled) return null;
    await output.start();
    await addSilence(leadSec);
    for (const [index, { info }] of req.clips.entries()) {
      if (index > 0) await addSilence(gapSec);
      joiner.begin(info.durationSec);
      for await (const { planes, sampleRate: sourceRate, timestamp } of read(index)) {
        if (cancelled) return null;
        await addSound(joiner.push(scalePlanes(planes, gains[index] ?? 1), sourceRate, timestamp));
      }
      await addSound(joiner.end());
    }
    await addSilence(tailSec);
    if (limiter) await pack(limiter.end());
    await encode(blocks.end());
    if (cancelled) return null;
    source.close();
    await output.finalize();
    if (cancelled) return null;
    req.onProgress(100);
    return target.buffer;
  } catch (error) {
    if (cancelled) return null;
    await output.cancel().catch(() => undefined);
    throw error;
  }
}
