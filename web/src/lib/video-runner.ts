import { createAudioClip, joinSpans, NO_AUDIO_EFFECTS, type AudioEffects } from './audio-clip';
import { AUDIO_FORMATS, type AudioFormatId, type CompressedFormatId } from './audio-format';
import { Timeline, type PacedSpan, type Span } from './cuts';
import type { DenoiseLevel } from './denoise';
import { openMovingSaver, type MovingSaver } from './gif-job';
import { FINE_QUALITY } from './moving-write';
import { fadeLevel, fadePainter, joinPainters, type FadeTimes, type VideoFade } from './video-fade';
import { gaugePainter, type VideoGauge } from './video-gauge';
import { overlayPainter, type VideoOverlays } from './video-overlay';
import {
  MAX_GIF_FRAMES,
  MAX_SOUND_SPEED,
  type VideoOutputFormatId,
  type VideoTransform,
  computeOutputDimensions,
  drawTransformedFrame,
  getVideoFormatSpec,
  normalizeTrimRange,
  pickVideoFormatMime,
} from './video-compress';
import { currentWasmUrl } from './wasm-url';

export interface VideoRunResult {
  /** 檔案內容，給後續步驟與其他工具用；網站的安全設定不允許從網址讀回來。 */
  blob: Blob;
  url: string;
  fileName: string;
  byteLength: number;
  mimeType: string;
  durationMs: number;
  outputWidth?: number;
  outputHeight?: number;
  /** 指定檔案大小時，最低畫質仍然超過。 */
  overTarget?: boolean;
}

/** 畫面要怎麼改；轉檔、GIF 與擷取畫面都一樣。 */
export interface PictureOptions extends VideoTransform, VideoOverlays {}

export interface TranscodeRequest extends PictureOptions {
  /** 維持原畫質：不需要重新編碼時直接複製。 */
  keepQuality?: boolean;
  file: File;
  videoUrl: string;
  baseName: string;
  formatId: VideoOutputFormatId;
  maxWidth: number;
  fps: number;
  videoBitsPerSecond: number;
  audioBitsPerSecond: number;
  keepAudio: boolean;
  speed: number;
  trimStartSec: number;
  trimEndSec: number;
  /**
   * 剪掉中間或各段速度不同時的各段，在原本影片的時間；第一段的開頭與最後一段的結尾就是上面兩個值。都沒有就不給。
   * 各段有自己的速度時，`speed` 是 1。
   */
  kept?: readonly PacedSpan[];
  /** 計時與進度條，時間以輸出的影片為準。 */
  gauge?: VideoGauge | null;
  /** 畫面的淡入與淡出。 */
  fade?: VideoFade | null;
  /** 聲音的淡入與淡出；和畫面分開，配樂才能在畫面排好順序之後再加。 */
  soundFade?: FadeTimes | null;
  /** 影片長度；播放器不知道長度時使用。 */
  durationSec: number;
  /** 幾秒放一張完整影格；不給就用一般的間隔。 */
  keyFrameInterval?: number;
  onProgress: (percent: number) => void;
  registerAbort: (abortFn: () => void) => void;
}

export interface GifConvertRequest extends PictureOptions {
  videoUrl: string;
  baseName: string;
  /** 會動的圖片存成哪一種。 */
  target: 'gif' | 'webp';
  maxWidth: number;
  fps: number;
  speed: number;
  trimStartSec: number;
  trimEndSec: number;
  /**
   * 剪掉中間或各段速度不同時的各段，在原本影片的時間；第一段的開頭與最後一段的結尾就是上面兩個值。都沒有就不給。
   * 各段有自己的速度時，`speed` 是 1。
   */
  kept?: readonly PacedSpan[];
  /** 計時與進度條，時間以輸出為準。 */
  gauge?: VideoGauge | null;
  /** 影片長度；播放器不知道長度時使用。 */
  durationSec: number;
  onProgress: (percent: number) => void;
  registerAbort: (abortFn: () => void) => void;
}

export interface ExtractAudioRequest {
  file: File;
  baseName: string;
  trimStartSec: number;
  trimEndSec: number;
  kept?: readonly Span[];
  durationSec: number;
  formatId: AudioFormatId;
  /** WAV 沒有壓縮，用不到。 */
  bitrate: number;
  volume?: AudioEffects['volume'];
  denoise?: DenoiseLevel | null;
  encodeWav: (pcmBuffer: ArrayBuffer, sampleRate: number, channels: number) => Promise<ArrayBuffer>;
  onProgress: (percent: number) => void;
  registerAbort: (abortFn: () => void) => void;
}

export interface SnapshotRequest extends PictureOptions {
  videoEl: HTMLVideoElement;
  baseName: string;
  format: 'image/webp' | 'image/png' | 'image/jpeg';
}

function loadVideoMetadata(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('這個瀏覽器無法播放這部影片的畫面'));
    // 聲音能播、影像解不開時不會觸發錯誤，只會沒有尺寸；繼續做下去會得到全黑的影片。
    video.onloadedmetadata = () => (video.videoWidth > 0 ? resolve() : fail());
    video.onerror = fail;
  });
}

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      resolve();
    };
    const onError = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      reject(new Error('無法讀取這部影片的部分畫面，檔案可能損壞'));
    };
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    // 剛讀到影片資訊時直接畫會是空白的，就算瀏覽器說畫面已經準備好了也一樣，所以在原地也要移動一點點。
    video.currentTime = Math.abs(video.currentTime - timeSec) < 0.01 ? timeSec + 0.001 : timeSec;
  });
}

type TranscodeEngine = (req: TranscodeRequest) => Promise<VideoRunResult | null>;

const fastEngine: TranscodeEngine = async (req) => (await import('./video-fast')).runFastTranscode(req);

const isPaced = ({ kept }: TranscodeRequest) => kept?.some(({ speed = 1 }) => speed !== 1) ?? false;

/**
 * 能直接編碼就不用即時錄製；做不到時改用錄製，兩種結果的畫面與檔名規則相同。
 */
export async function transcodeVideo(
  req: TranscodeRequest,
  fastFormats: ReadonlySet<VideoOutputFormatId>,
  engines: { fast: TranscodeEngine; realtime: TranscodeEngine } = { fast: fastEngine, realtime: runVideoTranscode },
): Promise<VideoRunResult | null> {
  // 即時錄製是邊播邊錄，跳著播會錄到停頓，所以不支援剪掉中間。
  if (!fastFormats.has(req.formatId)) {
    if (req.kept) throw new Error(`這個瀏覽器用這個格式不能${isPaced(req) ? '只改一段的速度' : '剪掉中間'}，請改選其他輸出格式`);
    if (req.speed > MAX_SOUND_SPEED) throw new Error('這個瀏覽器用這個格式不能加快超過 2 倍，請改選其他輸出格式');
    return engines.realtime(req);
  }

  let cancelled = false;
  const registerAbort = (abort: () => void) => {
    // 還在下載轉檔程式時就按了中止：引擎一登記就立刻停掉。
    if (cancelled) return abort();
    req.registerAbort(() => {
      cancelled = true;
      abort();
    });
  };
  registerAbort(() => undefined);
  try {
    return await engines.fast({ ...req, registerAbort });
  } catch (error) {
    if (cancelled) return null;
    if (req.kept) {
      throw new Error(isPaced(req)
        ? '這個瀏覽器不能只改這部影片一段的速度。請改選其他輸出格式，或整部用同一個速度'
        : '這個瀏覽器剪不了這部影片的中間。請改選其他輸出格式，或還原剪掉的部分', { cause: error });
    }
    if (req.speed > MAX_SOUND_SPEED) throw new Error('這個瀏覽器不能替這部影片縮時。請改選其他輸出格式，或把播放速度改成 2x 以下', { cause: error });
    if (pickVideoFormatMime(req.formatId) === null) throw error;
    req.onProgress(0);
    return engines.realtime(req);
  }
}

/** 聲音沒有啟動時，錄出來的影片會沒有聲音，或整個檔案沒有內容。 */
async function startAudio(audioContext: AudioContext): Promise<boolean> {
  await Promise.race([audioContext.resume().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 1000))]);
  return audioContext.state === 'running';
}

export async function runVideoTranscode(req: TranscodeRequest): Promise<VideoRunResult | null> {
  const spec = getVideoFormatSpec(req.formatId);
  const mime = pickVideoFormatMime(req.formatId);
  if (!mime) {
    throw new Error(`這個瀏覽器無法輸出 ${spec.shortLabel}，請改選其他輸出格式`);
  }

  const startTime = performance.now();
  const hiddenVideo = document.createElement('video');
  hiddenVideo.src = req.videoUrl;
  hiddenVideo.muted = !req.keepAudio;
  hiddenVideo.playsInline = true;
  hiddenVideo.crossOrigin = 'anonymous';

  let rafId = 0;
  let audioCtx: AudioContext | null = null;
  let recorder: MediaRecorder | null = null;
  let cancelled = false;
  let stopping = false;

  const cleanup = () => {
    cancelAnimationFrame(rafId);
    hiddenVideo.pause();
    hiddenVideo.src = '';
    if (audioCtx) {
      void audioCtx.close();
      audioCtx = null;
    }
  };

  req.registerAbort(() => {
    cancelled = true;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    cleanup();
  });

  try {
    await loadVideoMetadata(hiddenVideo);
    if (cancelled) return null;

    const duration = Number.isFinite(hiddenVideo.duration) ? hiddenVideo.duration : req.durationSec;
    const trim = normalizeTrimRange(req.trimStartSec, req.trimEndSec, duration);
    const { width: targetW, height: targetH } = computeOutputDimensions(
      hiddenVideo.videoWidth,
      hiddenVideo.videoHeight,
      req.maxWidth,
      req.rotation,
      req.crop,
    );

    await seekVideo(hiddenVideo, trim.startSec);
    if (cancelled) return null;

    hiddenVideo.playbackRate = req.speed;

    const sourceSize = { width: hiddenVideo.videoWidth, height: hiddenVideo.videoHeight };
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('瀏覽器無法處理影片畫面，請重新整理頁面，或改用其他瀏覽器');

    const overlays = overlayPainter(req, sourceSize, canvas);
    const outputSec = trim.clipDurationSec / req.speed;
    const onTop = joinPainters(gaugePainter(req.gauge, outputSec, canvas), fadePainter(req.fade, outputSec));
    let volume: GainNode | null = null;
    const drawFrame = () => {
      drawTransformedFrame(ctx, hiddenVideo, sourceSize, req);
      overlays?.paint(ctx, hiddenVideo.currentTime);
      const at = (hiddenVideo.currentTime - trim.startSec) / req.speed;
      onTop?.paint(ctx, at, at);
      if (volume && req.soundFade) volume.gain.value = fadeLevel(req.soundFade, at, outputSec);
    };
    // 開始錄之前先畫好第一格，影片開頭才不會是黑的。
    drawFrame();
    const stream = canvas.captureStream(req.fps || 60);
    if (req.keepAudio) {
      audioCtx = new AudioContext();
      const started = await startAudio(audioCtx);
      if (cancelled) return null;
      if (!started) throw new Error('瀏覽器無法啟動聲音（可能沒有接喇叭或耳機），所以錄不到聲音。請接上後再試，或取消「保留聲音」');
      try {
        const source = audioCtx.createMediaElementSource(hiddenVideo);
        const dest = audioCtx.createMediaStreamDestination();
        volume = audioCtx.createGain();
        source.connect(volume).connect(dest);
        for (const track of dest.stream.getAudioTracks()) {
          stream.addTrack(track);
        }
      } catch {
        // Video may have no audio track; continue video-only
      }
    }

    const recorderOptions: MediaRecorderOptions = {
      mimeType: mime,
      videoBitsPerSecond: req.videoBitsPerSecond,
    };
    if (req.keepAudio && req.audioBitsPerSecond > 0) {
      recorderOptions.audioBitsPerSecond = req.audioBitsPerSecond;
    }

    const chunks: Blob[] = [];
    recorder = new MediaRecorder(stream, recorderOptions);
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };

    const donePromise = new Promise<Blob>((resolve, reject) => {
      if (!recorder) return reject(new Error('瀏覽器無法開始錄製，請改選其他輸出格式'));
      recorder.onstop = () => resolve(new Blob(chunks, { type: spec.blobMime }));
      recorder.onerror = () => reject(new Error('轉檔中斷，請重試或改選其他輸出格式'));
    });

    const stopRecording = () => {
      if (stopping) return;
      stopping = true;
      req.onProgress(100);
      hiddenVideo.pause();
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      }
    };

    const drawLoop = () => {
      if (cancelled || stopping) return;
      drawFrame();

      if (trim.clipDurationSec > 0) {
        const elapsed = Math.max(0, hiddenVideo.currentTime - trim.startSec);
        req.onProgress(Math.min(99, Math.round((elapsed / trim.clipDurationSec) * 100)));
      }

      if (trim.endSec > 0 && hiddenVideo.currentTime >= trim.endSec - 0.03) {
        stopRecording();
        return;
      }

      if (!hiddenVideo.paused && !hiddenVideo.ended) {
        rafId = requestAnimationFrame(drawLoop);
      }
    };

    recorder.start(250);
    hiddenVideo.onended = () => stopRecording();

    await hiddenVideo.play();
    drawLoop();

    const outBlob = await donePromise;
    if (cancelled) return null;

    const url = URL.createObjectURL(outBlob);
    // 錄製器可能不回報錯誤，只給一個沒有內容的檔案；有的瀏覽器讀這種檔案時也不會回應，所以要限時。
    const recorded = await Promise.race([
      loadVideoMetadata(Object.assign(document.createElement('video'), { src: url })).then(() => true, () => false),
      new Promise<boolean>((resolve) => setTimeout(resolve, 5000, false)),
    ]);
    if (!recorded) {
      URL.revokeObjectURL(url);
      throw new Error('這個瀏覽器沒有錄到畫面，請換一種輸出格式，或改用其他瀏覽器');
    }

    return {
      blob: outBlob,
      url,
      fileName: `${req.baseName}-craft.${spec.extension}`,
      byteLength: outBlob.size,
      mimeType: spec.blobMime,
      durationMs: Math.max(1, Math.round(performance.now() - startTime)),
      outputWidth: targetW,
      outputHeight: targetH,
    };
  } finally {
    cleanup();
  }
}

export async function runVideoToGif(req: GifConvertRequest): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  const hiddenVideo = document.createElement('video');
  hiddenVideo.src = req.videoUrl;
  hiddenVideo.muted = true;
  hiddenVideo.playsInline = true;
  hiddenVideo.crossOrigin = 'anonymous';

  let cancelled = false;
  let saver: MovingSaver | null = null;
  const cleanup = () => {
    hiddenVideo.pause();
    hiddenVideo.src = '';
    saver?.close();
  };

  req.registerAbort(() => {
    cancelled = true;
    cleanup();
  });

  try {
    await loadVideoMetadata(hiddenVideo);
    if (cancelled) return null;

    const duration = Number.isFinite(hiddenVideo.duration) ? hiddenVideo.duration : req.durationSec;
    const trim = normalizeTrimRange(req.trimStartSec, req.trimEndSec, duration);
    if (trim.clipDurationSec <= 0) {
      throw new Error('無法讀取影片長度，請確認檔案可正常播放');
    }

    const { width, height } = computeOutputDimensions(
      hiddenVideo.videoWidth,
      hiddenVideo.videoHeight,
      req.maxWidth,
      req.rotation,
      req.crop,
    );

    const sourceSize = { width: hiddenVideo.videoWidth, height: hiddenVideo.videoHeight };
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('瀏覽器無法處理影片畫面，請重新整理頁面，或改用其他瀏覽器');

    const timeline = new Timeline(req.kept ?? [trim]);
    const outputDuration = Math.max(0.2, timeline.length / req.speed);
    const frameCount = Math.min(MAX_GIF_FRAMES, Math.max(1, Math.round(outputDuration * req.fps)));
    /** 每一格都結束在最接近的時間，誤差才不會累積。 */
    const timeOf = (index: number) => Math.round((index * outputDuration * 1000) / frameCount);

    const overlays = overlayPainter(req, sourceSize, canvas);
    const gauge = gaugePainter(req.gauge, outputDuration, canvas);
    saver = await openMovingSaver({ type: 'write', wasmUrl: currentWasmUrl(), output: { target: req.target, quality: FINE_QUALITY, size: { width, height }, plays: 0 } });
    for (let i = 0; i < frameCount; i++) {
      if (cancelled) return null;
      // 取每一格中間的畫面。剛好落在兩格交界時，播放器有時給前一格，有時給後一格。
      const sampleTime = Math.min(Math.max(0, duration - 0.02), timeline.toSource(((i + 0.5) / frameCount) * timeline.length));
      await seekVideo(hiddenVideo, sampleTime);
      if (cancelled) return null;

      drawTransformedFrame(ctx, hiddenVideo, sourceSize, req);
      overlays?.paint(ctx, sampleTime);
      gauge?.paint(ctx, timeOf(i) / 1000, timeOf(i + 1) / 1000);
      await saver.add(ctx.getImageData(0, 0, width, height).data.buffer, timeOf(i + 1) - timeOf(i));
      req.onProgress(Math.min(99, Math.round(((i + 1) / frameCount) * 99)));
    }

    if (cancelled) return null;
    const { buffer } = await saver.finish();
    const mimeType = `image/${req.target}`;
    const blob = new Blob([buffer], { type: mimeType });
    req.onProgress(100);

    return {
      blob,
      url: URL.createObjectURL(blob),
      fileName: `${req.baseName}-craft.${req.target}`,
      byteLength: blob.size,
      mimeType,
      durationMs: Math.max(1, Math.round(performance.now() - startTime)),
      outputWidth: width,
      outputHeight: height,
    };
  } catch (failure) {
    if (cancelled) return null;
    throw failure;
  } finally {
    cleanup();
  }
}

export async function runExtractAudio(req: ExtractAudioRequest): Promise<VideoRunResult | null> {
  const startTime = performance.now();
  let cancelled = false;
  req.registerAbort(() => {
    cancelled = true;
  });
  const audioCtx = new AudioContext();
  try {
    req.onProgress(10);
    const arrayBuf = await req.file.arrayBuffer();
    req.onProgress(20);
    const audioBuf = await audioCtx.decodeAudioData(arrayBuf)
      // 瀏覽器不會解的格式（例如 AC-3），先自己解開再讀。
      .catch(async () => audioCtx.decodeAudioData(await (await import('./video-audio')).readAsWav(req.file)))
      .catch(() => {
        throw new Error('這部影片沒有聲音，或瀏覽器不支援它的聲音格式');
      });
    if (cancelled) return null;

    const totalSec = req.durationSec > 0 ? req.durationSec : audioBuf.duration;
    const trim = normalizeTrimRange(req.trimStartSec, req.trimEndSec, totalSec);
    // 聲音可能比畫面早結束。
    const spans = (req.kept ?? [trim]).filter(({ startSec }) => startSec < audioBuf.duration);
    if (spans.length === 0) throw new Error('選取的這段沒有聲音');
    let sound = spans.length > 1 ? joinSpans(audioBuf, spans) : audioBuf;
    let { startSec, endSec } = spans.length > 1 ? { startSec: 0, endSec: sound.duration } : spans[0]!;
    if (req.denoise) {
      const { reduceNoise } = await import('./audio-speed');
      const quiet = await reduceNoise(audioBuf, sound, startSec, endSec, req.denoise, (percent) => {
        if (cancelled) throw new Error('已取消');
        req.onProgress(20 + Math.floor(percent * 0.3));
      }).catch((error: unknown) => {
        if (cancelled) return null;
        throw error;
      });
      if (!quiet) return null;
      sound = quiet;
      [startSec, endSec] = [0, quiet.duration];
    }
    const clip = createAudioClip(sound, String(startSec), String(Math.min(endSec, sound.duration)), { ...NO_AUDIO_EFFECTS, volume: req.volume ?? 'original' });

    const { extension, mimeType, name } = AUDIO_FORMATS.find(({ id }) => id === req.formatId)!;
    const encode = async (formatId: CompressedFormatId) => {
      // 壓縮格式的元件較大，用到時才載入。
      const { encodeCompressedAudio } = await import('./audio-encode');
      return encodeCompressedAudio(clip, formatId, req.bitrate, (percent) => {
        if (cancelled) throw new Error('已取消');
        req.onProgress(50 + Math.floor(percent / 2));
      }).catch(() => {
        if (cancelled) return null;
        throw new Error(`無法輸出 ${name}，請改用其他格式再試一次`);
      });
    };
    req.onProgress(50);
    const buffer = req.formatId === 'wav'
      ? await req.encodeWav(clip.read(0, clip.frames).buffer, clip.sampleRate, clip.channels)
      : await encode(req.formatId);
    if (cancelled || !buffer) return null;
    const blob = new Blob([buffer], { type: mimeType });
    req.onProgress(100);

    return {
      blob,
      url: URL.createObjectURL(blob),
      fileName: `${req.baseName}-audio.${extension}`,
      byteLength: blob.size,
      mimeType,
      durationMs: Math.max(1, Math.round(performance.now() - startTime)),
    };
  } finally {
    void audioCtx.close();
  }
}

export async function runSnapshot(req: SnapshotRequest): Promise<VideoRunResult> {
  const startTime = performance.now();
  const srcW = req.videoEl.videoWidth;
  const srcH = req.videoEl.videoHeight;
  if (!srcW || !srcH) {
    throw new Error('請等待影片載入完成後再擷取畫面');
  }

  const { width, height } = computeOutputDimensions(srcW, srcH, 0, req.rotation, req.crop);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('瀏覽器無法處理影片畫面，請重新整理頁面，或改用其他瀏覽器');

  drawTransformedFrame(ctx, req.videoEl, { width: srcW, height: srcH }, req);
  overlayPainter(req, { width: srcW, height: srcH }, canvas)?.paint(ctx, req.videoEl.currentTime);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('無法擷取畫面，請重試'))),
      req.format,
      req.format === 'image/png' ? undefined : 0.92,
    );
  });
  // 以實際編出來的格式命名：瀏覽器不支援指定格式時會改給 PNG。
  const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/jpeg' ? 'jpg' : 'webp';

  return {
    blob,
    url: URL.createObjectURL(blob),
    fileName: `${req.baseName}-frame.${ext}`,
    byteLength: blob.size,
    mimeType: blob.type,
    durationMs: Math.max(1, Math.round(performance.now() - startTime)),
    outputWidth: width,
    outputHeight: height,
  };
}
