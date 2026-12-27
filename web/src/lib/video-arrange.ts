import {
  type AudioCodec, AudioSampleSink, AudioSampleSource, BufferTarget, canEncodeAudio, canEncodeVideo, EncodedPacketSink, EncodedVideoPacketSource,
  type InputAudioTrack, type InputVideoTrack, Output, Quality, VideoSample, VideoSampleSink, VideoSampleSource,
} from 'mediabunny';
import { AudioJoiner, FixedBlocks, type Stereo } from './audio-join';
import { packetFrames } from './audio-packets';
import { packSample, takePlanes } from './audio-sample';
import { batchSize, isQuickToReverse, reverseBatches, soundPieces, type Arrangement } from './video-arrange-plan';
import { getVideoFormatSpec } from './video-compress';
import { fadePainter, fadePlanes, joinPainters } from './video-fade';
import { CODECS, createFormat, openVideo } from './video-fast';
import { gaugePainter } from './video-gauge';
import { splitFrame } from './video-overlay';
import type { TranscodeRequest, VideoRunResult } from './video-runner';

const AUDIO_RATE = 48_000;
/** 前後兩段聲音直接相接會有「啪」一聲，所以頭尾各用 5 毫秒淡入淡出。 */
const FADE_FRAMES = 0.005 * AUDIO_RATE;
/** 聲音會再壓縮一次，第一次先用高一點的位元率。 */
const FIRST_AUDIO_BPS = 192_000;
/** 倒轉要把畫面再壓縮一次，第一次先多給位元，減少兩次壓縮的損失。 */
const FIRST_VIDEO_SCALE = 2.5;
/** 每一批都要從前一個完整影格解起，所以放密一點。 */
const KEY_FRAME_SEC = 0.5;
/** 找畫面時避開時間剛好落在邊界的誤差。 */
const EDGE_SEC = 0.000_01;

/** 每一格開始的時間，由小到大。 */
async function readTimes(track: InputVideoTrack): Promise<number[]> {
  const times: number[] = [];
  for await (const { timestamp } of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) times.push(timestamp);
  if (times.length === 0) throw new Error('讀不到影片的畫面');
  return times.sort((a, b) => a - b);
}

/** 可以直接用原檔倒轉，不必先轉成完整影格較密的影片。 */
async function canReverseSource(file: File): Promise<boolean> {
  const input = openVideo(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return false;
    let [longest, current] = [0, 0];
    for await (const { type } of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) {
      current = type === 'key' ? 1 : current + 1;
      longest = Math.max(longest, current);
    }
    return isQuickToReverse(longest, await track.getDisplayWidth(), await track.getDisplayHeight());
  } finally {
    input.dispose();
  }
}

interface Job {
  isStopped: () => boolean;
  /** 0 到 1。 */
  onProgress: (done: number) => void;
}

/** 依倒著播或來回播的順序，把畫面重新編碼成一輪。 */
async function encodeOrder(track: InputVideoTrack, times: readonly number[], end: number, roundSec: number, order: 'backward' | 'both', req: TranscodeRequest, { isStopped, onProgress }: Job) {
  const [width, height] = [await track.getDisplayWidth(), await track.getDisplayHeight()].map((side) => side & ~1) as [number, number];
  const codec = CODECS[req.formatId];
  const quality = new Quality({ bitrate: req.videoBitsPerSecond });
  if (!(await canEncodeVideo(codec, { width, height, quality }))) throw new Error('這個瀏覽器無法輸出這個尺寸，請改選較小的尺寸或其他格式');
  const start = times[0]!;
  const target = new BufferTarget();
  const output = new Output({ format: createFormat(getVideoFormatSpec(req.formatId).extension), target });
  const source = new VideoSampleSource({ codec, quality, onEncoderConfig: (config) => { config.framerate = times.length / (end - start); } });
  output.addVideoTrack(source);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: false })!;
  const sink = new VideoSampleSink(track);
  const total = order === 'both' ? times.length * 2 - 2 : times.length;
  const onTop = joinPainters(gaugePainter(req.gauge, roundSec, { width, height }), fadePainter(req.fade, roundSec));
  let done = 0;
  const encode = async (image: OffscreenCanvas | ImageBitmap, timestamp: number, duration: number) => {
    const sample = new VideoSample(image, { timestamp, duration });
    try {
      await source.add(sample);
    } finally {
      sample.close();
    }
  };
  const add = async (image: OffscreenCanvas | ImageBitmap, timestamp: number, duration: number) => {
    if (onTop) {
      const clean = image === canvas ? canvas.transferToImageBitmap() : image;
      const starts = splitFrame(timestamp, duration, onTop.changes);
      for (const [index, start] of starts.entries()) {
        const until = starts[index + 1] ?? timestamp + duration;
        context.drawImage(clean, 0, 0);
        onTop.paint(context, start, until);
        await encode(canvas, start, until - start);
      }
      if (clean !== image) (clean as ImageBitmap).close();
    } else {
      await encode(image, timestamp, duration);
    }
    onProgress(Math.min(1, ++done / total));
  };

  try {
    await output.start();
    let elapsed = 0;
    let [first, last] = [0, times.length];
    if (order === 'both') {
      let index = 0;
      for await (const sample of sink.samples()) {
        const { timestamp } = sample;
        sample.draw(context, 0, 0, width, height);
        sample.close();
        if (isStopped()) return null;
        while (times[index + 1]! <= timestamp + EDGE_SEC) index++;
        await add(canvas, timestamp - start, (times[index + 1] ?? end) - timestamp);
      }
      elapsed = end - start;
      [first, last] = [1, times.length - 1];
    }
    /** 下一個要送出的畫面，在原本的影片裡到幾秒為止。 */
    let until = times[last] ?? end;
    for (const [from, to] of reverseBatches(first, last, batchSize(width, height))) {
      const held: Array<{ image: ImageBitmap; timestamp: number }> = [];
      try {
        for await (const sample of sink.samples(times[from]! + EDGE_SEC, (times[to] ?? Infinity) - EDGE_SEC)) {
          const { timestamp } = sample;
          sample.draw(context, 0, 0, width, height);
          sample.close();
          held.push({ image: canvas.transferToImageBitmap(), timestamp });
          if (isStopped()) return null;
        }
        while (held.length > 0) {
          const { image, timestamp } = held.at(-1)!;
          await add(image, elapsed, until - timestamp);
          image.close();
          held.pop();
          elapsed += until - timestamp;
          until = timestamp;
          if (isStopped()) return null;
        }
      } finally {
        for (const { image } of held) image.close();
      }
    }
    source.close();
    await output.finalize();
    return new Blob([target.buffer!]);
  } finally {
    if (output.state !== 'finalized') await output.cancel().catch(() => undefined);
  }
}

/** 整段聲音，長度和畫面一樣；沒有聲音的地方是靜音。 */
async function readSound(track: InputAudioTrack, start: number, length: number, isStopped: () => boolean): Promise<Stereo> {
  const frames = Math.round(length * AUDIO_RATE);
  const sound: Stereo = [new Float32Array(frames), new Float32Array(frames)];
  let at = 0;
  const keep = (pieces: Iterable<Stereo>) => {
    for (const piece of pieces) {
      sound.forEach((plane, channel) => plane.set(piece[channel]!.subarray(0, frames - at), at));
      at += piece[0].length;
    }
  };
  const joiner = new AudioJoiner(AUDIO_RATE);
  joiner.begin(length);
  for await (const sample of new AudioSampleSink(track).samples(start, start + length)) {
    const { sampleRate, timestamp } = sample;
    const planes = takePlanes(sample);
    if (isStopped()) break;
    keep(joiner.push(planes, sampleRate, timestamp - start));
  }
  keep(joiner.end());
  return sound;
}

/**
 * 倒著播、來回播或重複播放：先照原本的流程轉好一段，再排成要的順序。取消時回傳 null。
 * 只重複播放時直接複製畫面，不再壓縮一次；倒轉時每一輪只編碼一次，其餘用複製的。
 * 計時、進度條與淡入淡出每一輪都有；倒轉時等排好順序再做，開頭與結尾才不會顛倒。
 */
export async function arrangeVideo(
  req: TranscodeRequest, { order, times: rounds }: Arrangement, convert: (request: TranscodeRequest) => Promise<VideoRunResult | null>,
): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  let stopped = false;
  let cancelled = false;
  let stop: () => void = () => undefined;
  const registerAbort = (abort: () => void) => {
    if (cancelled) return abort();
    stop = abort;
  };
  req.registerAbort(() => {
    cancelled = stopped = true;
    stop();
  });
  const reorders = order !== 'forward';
  /** 三個步驟各占多少進度：轉好一段、排順序、接起來。 */
  const [converted, ordered] = reorders ? [35, 90] : [80, 80];

  const first = await convert({
    ...req,
    registerAbort,
    audioBitsPerSecond: req.keepAudio ? Math.max(req.audioBitsPerSecond, FIRST_AUDIO_BPS) : 0,
    ...(reorders && {
      // 畫面沒有要改時可以直接用原檔，不必先壓縮一次。
      keepQuality: req.speed === 1 ? await canReverseSource(req.file).catch(() => false) : req.keepQuality,
      videoBitsPerSecond: Math.round(req.videoBitsPerSecond * FIRST_VIDEO_SCALE),
      keyFrameInterval: KEY_FRAME_SEC,
      gauge: null,
      fade: null,
      soundFade: null,
    }),
    onProgress: (percent) => req.onProgress(Math.round((percent * converted) / 100)),
  });
  if (!first) return null;
  URL.revokeObjectURL(first.url);
  if (cancelled) return null;

  const input = openVideo(new File([first.blob!], first.fileName));
  let round: ReturnType<typeof openVideo> | null = null;
  let output: Output | null = null;
  registerAbort(() => void output?.cancel().catch(() => undefined));
  try {
    const picture = await input.getPrimaryVideoTrack();
    if (!picture) throw new Error('讀不到影片的畫面');
    const sound = req.keepAudio ? await input.getPrimaryAudioTrack() : null;
    const frameTimes = await readTimes(picture);
    const start = frameTimes[0]!;
    const end = Math.max(await picture.computeDuration(), frameTimes.at(-1)! + 0.001);
    const pieces = soundPieces(order, frameTimes, end);
    const roundSec = pieces.reduce((sum, { from, to }) => sum + to - from, 0);

    if (reorders) {
      const blob = await encodeOrder(picture, frameTimes, end, roundSec, order, req, {
        isStopped: () => stopped, onProgress: (done) => { if (!stopped) req.onProgress(Math.round(converted + done * (ordered - converted))); },
      });
      if (!blob) return null;
      round = openVideo(new File([blob], first.fileName));
    }
    const video = (await (round ?? input).getPrimaryVideoTrack())!;
    const offset = await video.getFirstTimestamp();

    const spec = getVideoFormatSpec(req.formatId);
    const target = new BufferTarget();
    output = new Output({ format: createFormat(spec.extension), target });
    const videoSource = new EncodedVideoPacketSource((await video.getCodec())!);
    output.addVideoTrack(videoSource, { transformationMatrix: await video.getTransformationMatrix() });
    const audioQuality = new Quality({ bitrate: req.audioBitsPerSecond || 128_000 });
    // 例如 Linux 沒有 AAC 編碼器，改用 Opus。
    const audioCodec: AudioCodec = spec.extension === 'mp4' && (await canEncodeAudio('aac', { quality: audioQuality })) ? 'aac' : 'opus';
    const audioSource = sound ? new AudioSampleSource({ codec: audioCodec, quality: audioQuality }) : null;
    if (audioSource) output.addAudioTrack(audioSource);
    if (cancelled) return null;
    await output.start();

    const addPicture = async () => {
      const meta = { decoderConfig: (await video.getDecoderConfig())! };
      for (let index = 0; index < rounds; index++) {
        for await (const packet of new EncodedPacketSink(video).packets(undefined, undefined, { verifyKeyPackets: true })) {
          if (stopped) return;
          await videoSource.add(packet.clone({ timestamp: packet.timestamp - offset + index * roundSec, sideData: {} }), meta);
        }
        if (!stopped) req.onProgress(Math.min(99, Math.round(ordered + ((index + 1) / rounds) * (99 - ordered))));
      }
      videoSource.close();
    };
    const addSound = async () => {
      if (!sound || !audioSource) return;
      const planes = await readSound(sound, start, end - start, () => stopped);
      // 每次剛好送一段壓縮的長度，WebKit 才會記對每段的時間。
      const blocks = new FixedBlocks(packetFrames(audioCodec, AUDIO_RATE));
      let written = 0;
      const encode = async (ready: Iterable<Stereo>) => {
        for (const block of ready) {
          if (stopped) return;
          const sample = packSample(block, 2, AUDIO_RATE, written);
          written += block[0].length;
          try {
            await audioSource.add(sample);
          } finally {
            sample.close();
          }
        }
      };
      let wanted = 0;
      let given = 0;
      for (let index = 0; index < rounds; index++) {
        const roundStart = given;
        for (const { from, to, backward } of pieces) {
          // 每一段都對齊總時間，四捨五入的誤差才不會累積。
          wanted += (to - from) * AUDIO_RATE;
          const [head, count, before] = [Math.round(from * AUDIO_RATE), Math.round(wanted) - given, given - roundStart];
          given += count;
          for (let at = 0; at < count; at += AUDIO_RATE) {
            const length = Math.min(AUDIO_RATE, count - at);
            const cut = planes.map((plane) => {
              const piece = new Float32Array(length);
              const begin = backward ? head + count - at - length : head + at;
              piece.set(plane.subarray(begin, begin + length));
              if (backward) piece.reverse();
              return piece.map((value, index) => value * Math.min(1, (at + index) / FADE_FRAMES, (count - at - index) / FADE_FRAMES));
            }) as Stereo;
            if (reorders && req.soundFade) fadePlanes(cut, req.soundFade, (before + at) / AUDIO_RATE, AUDIO_RATE, roundSec);
            await encode(blocks.push(cut));
          }
        }
      }
      await encode(blocks.end());
      audioSource.close();
    };
    // 畫面與聲音同時進行；一邊失敗時讓另一邊也停下來，再回報原因。
    const stopOnError = (error: unknown) => {
      stopped = true;
      throw error;
    };
    const results = await Promise.allSettled([addPicture().catch(stopOnError), addSound().catch(stopOnError)]);
    if (cancelled) return null;
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    await output.finalize();
    if (cancelled || !target.buffer) return null;
    req.onProgress(100);
    const blob = new Blob([target.buffer], { type: spec.blobMime });
    return { ...first, blob, url: URL.createObjectURL(blob), byteLength: blob.size, durationMs: Math.max(1, Math.round(performance.now() - startTime)) };
  } catch (error) {
    if (cancelled) return null;
    await output?.cancel().catch(() => undefined);
    throw error;
  } finally {
    input.dispose();
    round?.dispose();
  }
}
