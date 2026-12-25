import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeImage } from '../lib/decode-image';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { createThumbnail } from '../lib/image-thumbnail';
import type { SlideLook } from '../lib/slideshow-draw';
import {
  secondsForMusic, SLIDE_FORMATS, SLIDE_FPS, SLIDE_MAX_BYTES, SLIDE_MAX_FILES, SLIDE_MAX_SEC, SLIDE_MIN_SEC, SLIDE_QUALITIES, SLIDE_SIZES, SLIDESHOW_MAX_SEC,
  type SlideQuality, type SlideSize,
} from '../lib/slideshow-plan';
import { detectFastFormats, formatDuration, type VideoOutputFormatId } from '../lib/video-compress';
import type { VideoRunResult } from '../lib/video-runner';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { SecondsField } from './SecondsField';
import { SlidePreview } from './SlidePreview';
import { LazyThumbnail, ListTools, SortableCards, sortByName } from './SortableCards';
import { useVideoMusic, VideoMusicFields } from './VideoMusicFields';

/** `seconds` 是 null 時用共用的時間。 */
type Entry = { id: number; file: File; seconds: number | null };

const FADE_SEC = 0.6;
const PHOTOS = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp';

/** 把多張照片依序做成影片，可以配上音樂。 */
export default function PhotoVideo() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [seconds, setSeconds] = useState(3);
  const [look, setLook] = useState<SlideLook>({ fit: 'blur', color: '#000000', zoom: false, fadeSec: FADE_SEC });
  /** 沒選過時，照第一張照片的方向決定。 */
  const [chosenSize, setChosenSize] = useState<SlideSize | null>(null);
  const [suggestedSize, setSuggestedSize] = useState<SlideSize>('landscape');
  const [quality, setQuality] = useState<SlideQuality>('medium');
  const [formatId, setFormatId] = useState<VideoOutputFormatId>('mp4-h264');
  /** 還在偵測時是 null。 */
  const [formats, setFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<VideoRunResult | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const music = useVideoMusic(100);
  const nextId = useRef(0);
  /** 取消或離開後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const thumbnails = useRef(new Map<number, string>());
  const busy = progress !== null;
  const resultUrl = result?.url;

  useEffect(() => {
    void detectFastFormats().then((supported) => {
      setFormats(supported);
      const usable = SLIDE_FORMATS.find(({ id }) => supported.has(id));
      if (usable) setFormatId((current) => (supported.has(current) ? current : usable.id));
    });
  }, []);
  useEffect(() => () => {
    run.current++;
    abort.current?.();
    for (const url of thumbnails.current.values()) URL.revokeObjectURL(url);
    thumbnails.current.clear();
  }, []);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  const size = SLIDE_SIZES.find(({ id }) => id === (chosenSize ?? suggestedSize))!;
  const slides = useMemo(() => entries.map((entry) => ({ file: entry.file, seconds: entry.seconds ?? seconds })), [entries, seconds]);
  const totalSec = slides.reduce((sum, slide) => sum + slide.seconds, 0);
  const unsupported = formats !== null && !SLIDE_FORMATS.some(({ id }) => formats.has(id));
  const tooLong = totalSec > SLIDESHOW_MAX_SEC;

  function outdate(note = '') {
    setResult(null);
    setError('');
    setMessage(note);
  }

  // 換音樂或調音量後，先前的結果也不能再當成新的。
  const musicKey = JSON.stringify(music.key);
  useEffect(() => outdate(), [musicKey]);

  function change(patch: Partial<SlideLook>) {
    setLook((current) => ({ ...current, ...patch }));
    outdate();
  }

  function replaceEntries(next: Entry[], note = '') {
    const kept = new Set(next.map(({ id }) => id));
    for (const [id, url] of thumbnails.current) {
      if (kept.has(id)) continue;
      URL.revokeObjectURL(url);
      thumbnails.current.delete(id);
    }
    setEntries(next);
    outdate(note);
  }

  function addFiles(files: File[]) {
    const next = [...entries, ...files.map((file) => ({ id: ++nextId.current, file, seconds: null }))];
    if (next.length > SLIDE_MAX_FILES || next.reduce((sum, { file }) => sum + file.size, 0) > SLIDE_MAX_BYTES) {
      setError(`最多 ${SLIDE_MAX_FILES} 張，合計不得超過 500 MB`);
      return;
    }
    if (!entries.length) {
      // 讀不到時由預覽說明原因。
      void decodeImage(files[0]!).then((image) => {
        setSuggestedSize(image.height > image.width ? 'portrait' : 'landscape');
        image.close();
      }, () => undefined);
    }
    replaceEntries(next);
  }

  async function thumbnail({ id, file }: Entry, isWanted: () => boolean) {
    const ready = thumbnails.current.get(id);
    if (ready) return ready;
    const url = await createThumbnail(file, isWanted);
    if (url) thumbnails.current.set(id, url);
    return url;
  }

  function matchMusic() {
    const each = secondsForMusic(music.song!.buffer.duration - music.settings.startSec, entries.length);
    setSeconds(each);
    replaceEntries(entries.map((entry) => ({ ...entry, seconds: null })), `每張改成 ${each} 秒`);
  }

  async function build() {
    const current = ++run.current;
    outdate();
    setProgress(0);
    try {
      // 影片元件較大，用到時才載入。
      const { buildSlideshow } = await import('../lib/slideshow-render');
      if (run.current !== current) return;
      const { bitsPerPixel, audioBps } = SLIDE_QUALITIES.find(({ id }) => id === quality)!;
      const built = await buildSlideshow({
        slides, look, music: music.music, formatId, width: size.width, height: size.height,
        videoBitsPerSecond: Math.round(size.width * size.height * SLIDE_FPS * bitsPerPixel), audioBitsPerSecond: audioBps,
        onProgress: (percent) => { if (run.current === current) setProgress(percent); },
        registerAbort: (stop) => { abort.current = stop; },
      });
      if (run.current === current) setResult(built);
      else if (built) URL.revokeObjectURL(built.url);
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, '無法產生影片，請重試，或改選較小的尺寸或其他格式'));
    } finally {
      if (run.current === current) {
        abort.current = null;
        setProgress(null);
      }
    }
  }

  function cancel() {
    run.current++;
    abort.current?.();
    abort.current = null;
    setProgress(null);
    setMessage('已取消');
  }

  const summary = `${entries.length} 張照片，共 ${formatDuration(totalSec)}`;
  const shownError = error || (tooLong ? `影片最長 ${SLIDESHOW_MAX_SEC / 60} 分鐘，請縮短每張停留的時間或減少照片。` : '');
  return (
    <>
      <Hero tool="photo-video">把照片依序做成影片，可以加上音樂、淡入淡出與慢慢放大的效果。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法製作影片，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="照片" accept={PHOTOS} formats="JPEG、PNG、WebP" multiple limits={`最多 ${SLIDE_MAX_FILES} 張、合計 500 MB`}
        disabled={busy || unsupported} current={entries.length ? `已加入 ${entries.length} 張照片` : undefined} onFiles={addFiles} />
      <section className="panel slideshow" aria-label="影片設定" aria-busy={busy} hidden={!entries.length}>
        {entries.length > 0 && <>
          {result ? (
            <figure className="merge-result">
              <video controls playsInline preload="metadata" src={result.url} aria-label="完成的影片" />
              <figcaption className="muted">{result.outputWidth} × {result.outputHeight} · {formatDuration(totalSec)} · {formatBytes(result.byteLength)}</figcaption>
            </figure>
          ) : <SlidePreview slides={slides} look={look} width={size.width} height={size.height} music={music.music} disabled={busy} />}
          <fieldset className="field-grid field-grid--pair" disabled={busy}>
            <SecondsField className="field" label="每張停留（秒）" min={SLIDE_MIN_SEC} max={SLIDE_MAX_SEC} value={seconds} onChange={(value) => {
              setSeconds(value ?? 3);
              outdate();
            }} />
            <label className="field">
              <span className="field__label">影片尺寸</span>
              <select className="field__input" value={size.id} onChange={(event) => {
                setChosenSize(event.currentTarget.value as SlideSize);
                outdate();
              }}>
                {SLIDE_SIZES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </fieldset>
          <Fold title="轉場與填滿方式" value={[look.fadeSec ? '淡入淡出' : '直接換', { blur: '周圍模糊', color: '周圍單色', cover: '填滿' }[look.fit], look.zoom && '慢慢放大'].filter(Boolean).join(' · ')}>
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">換下一張時</span>
                <select className="field__input" value={look.fadeSec ? 'fade' : 'cut'} onChange={(event) => change({ fadeSec: event.currentTarget.value === 'fade' ? FADE_SEC : 0 })}>
                  <option value="fade">淡入淡出</option>
                  <option value="cut">直接換</option>
                </select>
              </label>
              <label className="field">
                <span className="field__label">比例不同的照片</span>
                <select className="field__input" value={look.fit} onChange={(event) => change({ fit: event.currentTarget.value as SlideLook['fit'] })}>
                  <option value="blur">完整放入，周圍模糊</option>
                  <option value="color">完整放入，周圍單色</option>
                  <option value="cover">填滿，裁掉超出的部分</option>
                </select>
              </label>
              {look.fit === 'color' && <ColorField id="slideshow-color" label="周圍的顏色" value={look.color} onChange={(color) => change({ color })} />}
            </fieldset>
            <label className="checkbox-row">
              <input type="checkbox" checked={look.zoom} disabled={busy} onChange={(event) => change({ zoom: event.currentTarget.checked })} />
              照片慢慢放大或縮小
            </label>
          </Fold>
          <Fold title="配樂" value={music.summary}>
            <VideoMusicFields videoMusic={music} disabled={busy} />
            {music.song && <button type="button" className="btn btn--secondary slideshow__match" disabled={busy} onClick={matchMusic}>讓照片剛好放完音樂</button>}
          </Fold>
          <Fold title="輸出格式與畫質" value={`${SLIDE_FORMATS.find(({ id }) => id === formatId)?.shortLabel} · ${SLIDE_QUALITIES.find(({ id }) => id === quality)!.label}`}>
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">畫質</span>
                <select className="field__input" value={quality} onChange={(event) => {
                  setQuality(event.currentTarget.value as SlideQuality);
                  outdate();
                }}>
                  {SLIDE_QUALITIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">輸出格式</span>
                <select className="field__input" value={formatId} onChange={(event) => {
                  setFormatId(event.currentTarget.value as VideoOutputFormatId);
                  outdate();
                }}>
                  {SLIDE_FORMATS.map(({ id, label }) => <option key={id} value={id} disabled={formats !== null && !formats.has(id)}>{label}</option>)}
                </select>
              </label>
            </fieldset>
          </Fold>
          <ListTools count={summary} disabled={busy}
            onSort={entries.length > 1 ? () => replaceEntries(sortByName(entries), '已依檔名排序') : undefined} onClear={() => replaceEntries([])} />
          <SortableCards items={entries} label="照片順序" unit="張" disabled={busy} nameOf={({ file }) => file.name} onChange={replaceEntries}
            renderThumbnail={(entry) => <LazyThumbnail name={entry.file.name} load={(isWanted) => thumbnail(entry, isWanted)} />}
            renderDetails={(entry, position) => (
              <>
                <p className="pdf-page__name" title={entry.file.name}><span>{entry.file.name}</span></p>
                <SecondsField className="gif-seconds" label="秒數" ariaLabel={`第 ${position} 張停留秒數，留白就用共用的時間`} min={SLIDE_MIN_SEC} max={SLIDE_MAX_SEC}
                  value={entry.seconds} placeholder={String(seconds)} disabled={busy} onChange={(value) => replaceEntries(
                    entries.map((item) => (item.id === entry.id ? { ...item, seconds: value } : item)))} />
              </>
            )} />
        </>}
      </section>
      {entries.length > 0 ? (
        <ActionBar error={shownError} progress={progress}
          status={busy ? `處理中 ${progress}%` : result ? `完成，${formatBytes(result.byteLength)}` : message || summary}>
          <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`}
            disabled={busy || formats === null || unsupported || tooLong || music.loading} onClick={() => void build()}>產生影片</button>
          {busy && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(new File([result.blob], result.fileName, { type: result.blob.type }))} />}
          {result && <a className="btn btn--primary" href={result.url} download={result.fileName}>下載 {result.mimeType === 'video/mp4' ? 'MP4' : 'WebM'}</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
