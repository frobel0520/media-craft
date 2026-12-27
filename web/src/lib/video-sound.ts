import {
  type AudioCodec, AudioSampleSink, AudioSampleSource, BufferTarget, canEncodeAudio, EncodedPacketSink, EncodedVideoPacketSource,
  type Input, type InputAudioTrack, Output, Quality,
} from 'mediabunny';
import { AudioJoiner, FixedBlocks, type Stereo, toStereo } from './audio-join';
import { packetFrames } from './audio-packets';
import { packSample, takePlanes } from './audio-sample';
import { arrangePlanes, type SoundSides } from './audio-sides';
import { splitPace, Timeline, type PacedSpan } from './cuts';
import { LoudnessMeter } from './loudness';
import { addMusic, Limiter, scaleSound } from './music-mix';
import { FADE_OUT_SEC, MUSIC_RATE, type VideoMusic, type VideoSound } from './music-track';
import { chainFilters, volumeFilter } from './sound-filter';
import { filterSound, measureNoise, removeNoise } from './sound-noise';
import { spaceFilter, spaceGain } from './space';
import { getVideoFormatSpec } from './video-compress';
import { chain } from './video-cut';
import { fadePlanes } from './video-fade';
import { createFormat, openVideo } from './video-fast';
import type { TranscodeRequest, VideoRunResult } from './video-runner';
import { paceSound, stretchAudio } from './video-speed';
import { soundChanger } from './voice';

/** 影片原本的聲音，時間從輸出的開頭算起。 */
async function* readOriginal(track: InputAudioTrack, start: number, end: number, speed: number, sides: SoundSides, kept?: readonly PacedSpan[]) {
  const timeline = new Timeline((kept ?? [{ startSec: start, endSec: end }]).map((span) => (
    { ...span, startSec: Math.max(0, span.startSec - start), endSec: span.endSec - start }
  )));
  const audioSec = await track.computeDuration() - start;
  const change = chain(kept && paceSound(timeline, audioSec), speed === 1 ? null : stretchAudio(speed, timeline.toOutput(audioSec)));
  for await (const sample of new AudioSampleSink(track).samples(start, end)) {
    // 第一塊可能從起點之前開始。
    const early = Math.max(0, Math.round((start - sample.timestamp) * sample.sampleRate));
    const piece = early < sample.numberOfFrames ? sample.trim(early) : null;
    sample.close();
    if (!piece) continue;
    piece.setTimestamp(Math.max(0, piece.timestamp - start));
    const parts = change ? change(piece) : [piece];
    if (change) piece.close();
    for (const part of parts) {
      const { sampleRate, timestamp } = part;
      yield { planes: arrangePlanes(takePlanes(part), sides), sampleRate, timestamp };
    }
  }
}

const planMix = ({ buffer, startSec, loop, volume, fadeOut }: VideoMusic, originalVolume: number, totalFrames: number) => ({
  music: toStereo(Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel))),
  startFrame: Math.min(buffer.length - 1, Math.round(startSec * MUSIC_RATE)),
  loop, volume, originalVolume, fadeOutFrames: fadeOut ? FADE_OUT_SEC * MUSIC_RATE : 0, totalFrames,
});

/** 處理聲音用得到的部分；`file` 只用來讀原本的聲音。 */
type SoundRequest = Pick<TranscodeRequest, 'file' | 'formatId' | 'audioBitsPerSecond' | 'speed' | 'trimStartSec' | 'kept' | 'soundFade' | 'onProgress' | 'registerAbort'>;

/**
 * 調整音量、聲道、去除雜音或加配樂：先照原本的流程產生只有畫面的影片，再把處理好的聲音接上去。
 * 畫面只處理一次；畫面沒有要改時直接複製，畫質不變。取消時回傳 null。
 */
export async function transcodeWithSound<T extends SoundRequest>(
  req: T,
  { originalVolume: chosenVolume, loudness = null, denoise = null, sides = 'keep', voice, space, music }: VideoSound,
  transcode: (request: T) => Promise<VideoRunResult | null>,
): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  let cancelled = false;
  let stopped = false;
  let stop: () => void = () => undefined;
  const registerAbort = (abort: () => void) => {
    if (cancelled) return abort();
    stop = abort;
  };
  req.registerAbort(() => {
    cancelled = stopped = true;
    stop();
  });

  const spec = getVideoFormatSpec(req.formatId);
  const quality = new Quality({ bitrate: req.audioBitsPerSecond });
  // 例如 Linux 沒有 AAC 編碼器，改用 Opus。
  const codecs: AudioCodec[] = spec.extension === 'mp4' ? ['aac', 'opus'] : ['opus'];
  const canUse = await Promise.all(codecs.map((codec) => canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: MUSIC_RATE, quality })));
  const codec = codecs[canUse.indexOf(true)];
  if (!codec) throw new Error('這個瀏覽器無法處理影片的聲音，請改用其他瀏覽器');

  const original = chosenVolume > 0 ? openVideo(req.file) : null;
  let pictureInput: Input | null = null;
  let output: Output | null = null;

  try {
    const sound = await original?.getPrimaryAudioTrack() ?? null;
    if (sound && !(await sound.canDecode())) {
      throw new Error(`讀不到影片原本的聲音。請把「原本的聲音」調到 0%${music ? '，只放配樂' : '，或調回 100% 再試'}`);
    }
    if (cancelled) return null;
    // 本來就沒有聲音，也沒有要加配樂。
    if (!sound && !music) return await transcode({ ...req, registerAbort });

    // 畫面比較花時間，進度的前面大半算它的。
    const picture = await transcode({ ...req, keepAudio: false, registerAbort, onProgress: (percent) => req.onProgress(Math.round(percent * 0.8)) });
    if (!picture) return null;
    pictureInput = openVideo(new File([picture.blob!], picture.fileName));
    URL.revokeObjectURL(picture.url);
    registerAbort(() => void output?.cancel().catch(() => undefined));

    const video = (await pictureInput.getPrimaryVideoTrack())!;
    const seconds = await video.computeDuration();
    const totalFrames = Math.round(seconds * MUSIC_RATE);
    // 沒有從中間剪時，畫面從第一格開始算。
    const start = req.trimStartSec || Math.max(0, await (await original?.getPrimaryVideoTrack())?.getFirstTimestamp() ?? 0);

    const target = new BufferTarget();
    output = new Output({ format: createFormat(spec.extension), target });
    const videoSource = new EncodedVideoPacketSource((await video.getCodec())!);
    output.addVideoTrack(videoSource, { transformationMatrix: await video.getTransformationMatrix() });
    const audioSource = new AudioSampleSource({ codec, quality });
    output.addAudioTrack(audioSource);
    if (stopped) return null;
    await output.start();

    const copyVideo = async () => {
      const meta = { decoderConfig: (await video.getDecoderConfig())! };
      for await (const packet of new EncodedPacketSink(video).packets(undefined, undefined, { verifyKeyPackets: true })) {
        if (stopped) return;
        await videoSource.add(packet.clone({ sideData: {} }), meta);
      }
      videoSource.close();
    };

    const end = req.kept?.at(-1)?.endSec ?? start + seconds * req.speed;
    // 剪掉的停頓也拿來量雜音，所以不管 `kept`。
    const noise = sound && denoise && await measureNoise(readOriginal(sound, start, end, 1, sides), denoise, () => stopped);
    if (stopped) return null;
    // 變速不影響音量，所以量的時候不變速，比較快。
    const unpaced = req.kept && splitPace(new Timeline(req.kept)).cuts.pieces.map(({ startSec, endSec }) => ({ startSec, endSec }));
    const read = (track: InputAudioTrack, speed: number, kept = req.kept) => {
      const pieces = readOriginal(track, start, end, speed, sides, kept);
      const clean = noise ? removeNoise(pieces, noise) : pieces;
      return voice ? filterSound(clean, (sampleRate, channels) => soundChanger({ speed: 1, semitones: 0, voice }, sampleRate, channels)) : clean;
    };
    let originalVolume = chosenVolume;
    if (sound && loudness !== null) {
      let meter: LoudnessMeter | null = null;
      for await (const { planes, sampleRate } of read(sound, 1, unpaced)) {
        if (stopped) return null;
        meter ??= new LoudnessMeter(sampleRate);
        meter.push(planes);
      }
      originalVolume = meter?.gainTo(loudness) ?? 1;
    }
    const mix = music && planMix(music, originalVolume, totalFrames);
    const joiner = new AudioJoiner(MUSIC_RATE);
    // 每次剛好送一段壓縮的長度，WebKit 才會記對每段的時間。
    const blocks = new FixedBlocks(packetFrames(codec, MUSIC_RATE));
    const limiter = new Limiter();
    // 還不知道最大的音量，先當作接近滿的；太大聲的瞬間由 `limiter` 壓低。
    const room = space && chainFilters([volumeFilter(spaceGain(space, 0.9), 2), spaceFilter(space, MUSIC_RATE, 2)], 2);
    let placed = 0;
    let mixed = 0;
    let written = 0;
    const encode = async (pieces: Iterable<Stereo>) => {
      for (const piece of pieces) {
        if (stopped) return;
        const sample = packSample(piece, 2, MUSIC_RATE, written);
        written += piece[0].length;
        try {
          await audioSource.add(sample);
        } finally {
          sample.close();
        }
        if (!stopped) req.onProgress(80 + Math.min(19, Math.round((written / totalFrames) * 19)));
      }
    };
    const mixBlock = async (block: Stereo) => {
      const from = mixed;
      mixed += block[0].length;
      const loud = mix ? addMusic(block, from, mix) : scaleSound(block, originalVolume);
      if (req.soundFade) fadePlanes(loud, req.soundFade, from / MUSIC_RATE, MUSIC_RATE, seconds);
      await encode(limiter.push(loud));
    };
    const addSound = async (pieces: Iterable<Stereo>) => {
      for (const piece of pieces) {
        const sound = room ? room.push(piece) as Stereo : piece;
        placed += sound[0].length;
        for (const block of blocks.push(sound)) await mixBlock(block);
      }
    };
    const mixAudio = async () => {
      joiner.begin(seconds);
      if (sound) {
        for await (const part of read(sound, req.speed)) {
          if (stopped) return;
          await addSound(joiner.push(part.planes, part.sampleRate, part.timestamp));
        }
      }
      await addSound(joiner.end());
      // 影片結束時，餘音也跟著停。
      const rest = room?.finish().map((plane) => plane.subarray(0, Math.max(0, totalFrames - placed))) as Stereo | undefined;
      if (rest?.[0].length) for (const block of blocks.push(rest)) await mixBlock(block);
      for (const block of blocks.end()) await mixBlock(block);
      await encode(limiter.end());
      audioSource.close();
    };

    // 畫面與聲音同時進行；一邊失敗時讓另一邊也停下來，再回報原因。
    const stopOnError = (error: unknown) => {
      stopped = true;
      throw error;
    };
    const results = await Promise.allSettled([copyVideo().catch(stopOnError), mixAudio().catch(stopOnError)]);
    if (cancelled) return null;
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    await output.finalize();
    if (cancelled || !target.buffer) return null;
    req.onProgress(100);

    const blob = new Blob([target.buffer], { type: spec.blobMime });
    return { ...picture, blob, url: URL.createObjectURL(blob), byteLength: blob.size, durationMs: Math.max(1, Math.round(performance.now() - startTime)) };
  } catch (error) {
    if (cancelled) return null;
    await output?.cancel().catch(() => undefined);
    throw error;
  } finally {
    pictureInput?.dispose();
    original?.dispose();
  }
}
