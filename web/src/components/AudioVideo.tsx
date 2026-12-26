import { useEffect, useMemo, useRef, useState } from 'react';
import { AUDIO_INPUT_ACCEPT } from '../lib/audio-format';
import type { AudioInfo } from '../lib/audio-merge-plan';
import { AudioVideoPainter, type AudioVideoLook } from '../lib/audio-video-draw';
import { AUDIO_VIDEO_FPS, AUDIO_VIDEO_MAX_BYTES, AUDIO_VIDEO_MAX_SEC, BARS_MAX_SEC, type Bars } from '../lib/audio-video-plan';
import { errorMessage } from '../lib/error-message';
import { matchesAccept, sortFiles } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { SLIDE_FORMATS, SLIDE_SIZES, type SlideSize } from '../lib/slideshow-plan';
import { guessFromName, readSong } from '../lib/song-tags';
import { detectFastFormats, formatDuration, type VideoOutputFormatId } from '../lib/video-compress';
import type { VideoRunResult } from '../lib/video-runner';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { useEntry, usePresets } from './ToolPane';

interface Sound {
  file: File;
  info: AudioInfo;
  url: string;
  /** 歌名與演出者；沒有寫在檔案裡時用檔名。 */
  title: string;
}

const PICTURES = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp';
const PICTURE_MAX_BYTES = 50 * 1024 * 1024;
const PREVIEW_SIDE = 960;
const FITS: ReadonlyArray<{ id: AudioVideoLook['fit']; label: string; short: string }> = [
  { id: 'blur', label: '完整放入，周圍模糊', short: '周圍模糊' },
  { id: 'color', label: '完整放入，周圍單色', short: '周圍單色' },
  { id: 'cover', label: '填滿，裁掉超出的部分', short: '填滿' },
];

async function readTitle(file: File): Promise<{ title: string; cover: File | null }> {
  const guessed = guessFromName(file.name);
  try {
    const { texts, cover } = await readSong(file);
    const title = texts.title || guessed.title || '';
    const artist = texts.title ? texts.artist : texts.artist || guessed.artist;
    return { title: [title, artist].filter(Boolean).join('\n'), cover: cover && new File([cover.data], '歌曲封面', { type: cover.mimeType }) };
  } catch {
    return { title: [guessed.title, guessed.artist].filter(Boolean).join('\n'), cover: null };
  }
}

/** 一段聲音配上一張圖片或單色背景，做成影片。 */
export default function AudioVideo() {
  const [sound, setSound] = useState<Sound | null>(null);
  const [picture, setPicture] = useState<File | null>(null);
  const [pictureNote, setPictureNote] = useState('');
  /** null 是還沒改過：有圖片時不放字，沒有圖片時放歌名。 */
  const [ownText, setOwnText] = useState<string | null>(null);
  const [fit, setFit] = useState<AudioVideoLook['fit']>('blur');
  const [color, setColor] = useState('#1f2937');
  const [sizeId, setSizeId] = useState<SlideSize>('landscape');
  const [withBars, setWithBars] = useState(false);
  const [bars, setBars] = useState<Bars | null>(null);
  /** 還在偵測時是 null。 */
  const [formats, setFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [work, setWork] = useState<{ name: string; percent: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<VideoRunResult | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<HTMLAudioElement>(null);
  const pictureInput = useRef<HTMLInputElement>(null);
  /** 取消或離開後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const busy = work !== null || loading;
  const soundUrl = sound?.url;
  const resultUrl = result?.url;

  useEffect(() => void detectFastFormats().then(setFormats), []);
  useEffect(() => () => {
    run.current++;
    abort.current?.();
  }, []);
  useEffect(() => () => {
    if (soundUrl) URL.revokeObjectURL(soundUrl);
  }, [soundUrl]);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  const size = SLIDE_SIZES.find(({ id }) => id === sizeId)!;
  const format = SLIDE_FORMATS.find(({ id }) => formats?.has(id));
  const unsupported = formats !== null && !format;
  const text = ownText ?? (picture ? '' : sound?.title ?? '');
  const longBars = (sound?.info.durationSec ?? 0) > BARS_MAX_SEC;
  const shownBars = withBars ? bars : null;
  const look = useMemo<AudioVideoLook>(() => ({ picture, fit, color, text, bars: shownBars }), [picture, fit, color, text, shownBars]);
  const shrink = PREVIEW_SIDE / Math.max(size.width, size.height);
  const [shownWidth, shownHeight] = [Math.round(size.width * shrink), Math.round(size.height * shrink)];
  const painter = useMemo(() => (sound ? new AudioVideoPainter(look, shownWidth, shownHeight) : null), [sound, look, shownWidth, shownHeight]);

  function outdate() {
    setResult(null);
    setError('');
    setMessage('');
  }

  // 播放時長條跟著動；其他時候畫目前的位置。
  useEffect(() => {
    if (!painter || result) return;
    let active = true;
    let frame = 0;
    const draw = () => {
      const context = canvas.current?.getContext('2d');
      if (active && context) painter.draw(context, player.current?.currentTime ?? 0);
    };
    const follow = () => {
      cancelAnimationFrame(frame);
      draw();
      if (active && shownBars && player.current && !player.current.paused) frame = requestAnimationFrame(follow);
    };
    painter.prepare().then(follow, (failure) => active && setError(errorMessage(failure, '無法讀取圖片')));
    const audio = player.current;
    for (const name of ['play', 'seeked', 'pause'] as const) audio?.addEventListener(name, follow);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      for (const name of ['play', 'seeked', 'pause'] as const) audio?.removeEventListener(name, follow);
    };
  }, [painter, result, shownBars]);

  useEntry(busy, usePresets({ bars: (on) => {
    if (on === withBars || (on && longBars)) return;
    if (sound) toggleBars(on);
    else setWithBars(on);
  } }, sound !== null));

  async function openSound(file: File) {
    const current = ++run.current;
    setLoading(true);
    outdate();
    try {
      const { inspectSound } = await import('../lib/audio-video');
      const info = await inspectSound(file).catch((failure: unknown) => {
        throw new Error(`${file.name}：${errorMessage(failure, '無法讀取，檔案可能損壞')}`);
      });
      if (info.durationSec > AUDIO_VIDEO_MAX_SEC) throw new Error(`聲音最長 ${AUDIO_VIDEO_MAX_SEC / 3600} 小時，請先切成幾段`);
      const { title, cover } = await readTitle(file);
      if (run.current !== current) return;
      const keepBars = withBars && info.durationSec <= BARS_MAX_SEC;
      const next = { file, info, title, url: URL.createObjectURL(file) };
      setSound(next);
      setBars(null);
      setWithBars(keepBars);
      setOwnText(null);
      if (cover && (!picture || picture.name === '歌曲封面')) setPicture(cover);
      else if (picture?.name === '歌曲封面') setPicture(null);
      if (keepBars) void measure(next);
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, '無法讀取聲音，請重試'));
    } finally {
      setLoading(false);
    }
  }

  /** 一次只做一件事；取消後回到做之前的樣子。 */
  async function perform<T>(name: string, failed: string, job: (onProgress: (percent: number) => void) => Promise<T>): Promise<T | null> {
    const current = ++run.current;
    outdate();
    setWork({ name, percent: 0 });
    try {
      const done = await job((percent) => { if (run.current === current) setWork({ name, percent }); });
      return run.current === current ? done : null;
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, failed));
      return null;
    } finally {
      if (run.current === current) {
        abort.current = null;
        setWork(null);
      }
    }
  }

  async function measure({ file, info }: Sound) {
    const controller = new AbortController();
    const found = await perform('正在分析聲音', '讀不出聲音的內容，不能加上長條', async (onProgress) => {
      abort.current = () => controller.abort();
      const { measureBars } = await import('../lib/audio-video');
      return measureBars(file, info, onProgress, controller.signal);
    });
    if (found) setBars(found);
    else setWithBars(false);
  }

  function toggleBars(wanted: boolean) {
    outdate();
    setWithBars(wanted);
    if (wanted && !bars) void measure(sound!);
  }

  function choosePicture(files: File[]) {
    const { accepted: [file], notice } = sortFiles(files, {
      accepts: (candidate) => matchesAccept(candidate, PICTURES), formats: 'JPEG、PNG、WebP', multiple: false, maxBytes: PICTURE_MAX_BYTES,
    });
    setPictureNote(notice);
    if (!file) return;
    setPicture(file);
    outdate();
  }

  async function build() {
    player.current?.pause();
    const built = await perform('處理中', '無法產生影片，請重試，或改選較小的尺寸', async (onProgress) => {
      const { buildAudioVideo } = await import('../lib/audio-video');
      return buildAudioVideo({
        file: sound!.file, info: sound!.info, look, formatId: format!.id, width: size.width, height: size.height,
        // 畫面不動時幾乎不占空間，所以給到最清楚。
        videoBitsPerSecond: Math.round(size.width * size.height * AUDIO_VIDEO_FPS * (shownBars ? 0.07 : 0.15)), audioBitsPerSecond: 192_000,
        onProgress, registerAbort: (stop) => { abort.current = stop; },
      });
    });
    if (built) setResult(built);
  }

  function cancel() {
    run.current++;
    abort.current?.();
    abort.current = null;
    setWork(null);
    if (withBars && !bars) setWithBars(false);
    setMessage('已取消');
  }

  const seconds = sound?.info.durationSec ?? 0;
  const status = loading ? '正在讀取聲音…'
    : work ? `${work.name} ${work.percent}%`
    : result ? `完成，${formatBytes(result.byteLength)}`
    : message || `影片長度 ${formatDuration(seconds)}`;
  return (
    <>
      <Hero tool="audio-video">選一段聲音，配上圖片或單色背景做成影片。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法製作影片，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="音訊" accept={AUDIO_INPUT_ACCEPT} formats="MP3、WAV、M4A、OGG、FLAC、AAC" limits={`最大 500 MB、${AUDIO_VIDEO_MAX_SEC / 3600} 小時`}
        maxBytes={AUDIO_VIDEO_MAX_BYTES} disabled={busy || unsupported} current={sound ? `${sound.file.name}（${formatDuration(seconds)}）` : undefined}
        onFiles={([file]) => void openSound(file!)} />
      <section className="panel slideshow" aria-label="影片設定" aria-busy={busy} hidden={!sound}>
        {sound && <>
          {result ? (
            <figure className="merge-result">
              <video controls playsInline preload="metadata" src={result.url} aria-label="完成的影片" />
              <figcaption className="muted">{result.outputWidth} × {result.outputHeight} · {formatDuration(seconds)} · {formatBytes(result.byteLength)}</figcaption>
            </figure>
          ) : (
            <div className="slide-preview">
              <canvas ref={canvas} width={shownWidth} height={shownHeight} role="img" aria-label="影片預覽" />
              <audio ref={player} className="sound-player" controls preload="metadata" src={sound.url} aria-label="試聽" />
            </div>
          )}
          <input ref={pictureInput} type="file" hidden accept={PICTURES} aria-label="圖片檔案" onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            choosePicture(files);
          }} />
          <div className="music-file">
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => pictureInput.current?.click()}>{picture ? '更換' : '選取'}圖片</button>
            {picture && <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => {
              setPicture(null);
              outdate();
            }}>移除</button>}
            <p className="field__hint">{picture ? picture.name : '沒有圖片時用單色背景。JPEG、PNG、WebP，最大 50 MB'}</p>
          </div>
          {pictureNote && <p role="alert" className="alert alert--error">{pictureNote}</p>}
          <fieldset className="field-grid" disabled={busy}>
            <label className="field">
              <span className="field__label">影片尺寸</span>
              <select className="field__input" value={sizeId} onChange={(event) => {
                setSizeId(event.currentTarget.value as SlideSize);
                outdate();
              }}>
                {SLIDE_SIZES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            {!picture && <ColorField id="audio-video-color" label="背景顏色" value={color} onChange={(value) => {
              setColor(value);
              outdate();
            }} />}
          </fieldset>
          <label className="field audio-video__text">
            <span className="field__label">畫面上的字</span>
            <textarea className="field__input" rows={2} maxLength={200} value={text} disabled={busy} placeholder="例如歌名、節目名稱；留白就不放字"
              onChange={(event) => {
                setOwnText(event.currentTarget.value);
                outdate();
              }} />
            <span className="field__hint">第一行的字比較大。</span>
          </label>
          <label className="checkbox-row">
            <input type="checkbox" checked={withBars} disabled={busy || longBars} onChange={(event) => toggleBars(event.currentTarget.checked)} />
            加上跟著聲音跳動的長條
          </label>
          <p className="field__hint">{longBars ? `超過 ${BARS_MAX_SEC / 60} 分鐘的聲音不能加長條。` : '畫面要一格一格做，時間會比較久。'}</p>
          {picture && (
            <Fold title="其他調整" value={FITS.find(({ id }) => id === fit)!.short}>
              <fieldset className="field-grid" disabled={busy}>
                <label className="field">
                  <span className="field__label">比例和影片不同時</span>
                  <select className="field__input" value={fit} onChange={(event) => {
                    setFit(event.currentTarget.value as AudioVideoLook['fit']);
                    outdate();
                  }}>
                    {FITS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
                {fit === 'color' && <ColorField id="audio-video-around" label="周圍的顏色" value={color} onChange={(value) => {
                  setColor(value);
                  outdate();
                }} />}
              </fieldset>
            </Fold>
          )}
        </>}
      </section>
      {sound || loading ? (
        <ActionBar error={error} progress={work?.percent ?? null} status={status}>
          {sound && <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || !format} onClick={() => void build()}>產生影片</button>}
          {work && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(new File([result.blob], result.fileName, { type: result.blob.type }))} />}
          {result && <a className="btn btn--primary" href={result.url} download={result.fileName}>下載 {result.mimeType === 'video/mp4' ? 'MP4' : 'WebM'}</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
