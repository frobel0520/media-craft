import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { GIF_SPEEDS, GIF_VIDEO_FORMATS, type GifEdit } from '../lib/gif-edit';
import type { GifImage, GifImageType } from '../lib/gif-frames';
import { startGifJob, type GifJob } from '../lib/gif-job';
import { describeGif, type GifInfo } from '../lib/gif-target';
import { PLAY_ORDERS, PLAY_TIMES, timesLabel, type PlayOrder } from '../lib/play-order';
import { saveFile } from '../lib/save-file';
import { detectFastFormats, type VideoOutputFormatId } from '../lib/video-compress';
import { exactCrop, type VideoCrop } from '../lib/video-crop';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { ColorField } from './ColorField';
import { CropBox, CropChoices, CropShade } from './CropFields';
import { FilePicker } from './FilePicker';
import { GifImageList } from './GifImageList';
import { ModeSwitch } from './ModeSwitch';
import { useEntryMode } from './ToolPane';

type Mode = 'gif' | 'video' | 'frames';

interface Source {
  file: File;
  url: string;
  info: GifInfo;
}

interface Result {
  url: string;
  file: File;
  /** 影片才有。 */
  format?: string;
  summary: string;
}

const MAX_FILE_BYTES = 32 * 1024 * 1024;

const MODES: ReadonlyArray<{ id: Mode; title: string; desc: string }> = [
  { id: 'gif', title: '存成 GIF', desc: '裁切、變速或倒著播，顏色不變' },
  { id: 'video', title: '轉成影片', desc: 'MP4 或 WebM，也能同時裁切與變速' },
  { id: 'frames', title: '拆成圖片', desc: '每一格存成 PNG 或 JPEG' },
];

const inspect = (wasmUrl: string, buffer: ArrayBuffer) => startGifJob({ type: 'inspect', wasmUrl, buffer });

/** GIF 裁切、變速、倒著播，或轉成影片與圖片。 */
export default function GifEditWorkbench({ wasmReady, wasmUrl }: { wasmReady: boolean; wasmUrl: string }) {
  const [mode, setMode] = useState<Mode>('gif');
  const [source, setSource] = useState<Source | null>(null);
  const [crop, setCrop] = useState<VideoCrop | null>(null);
  const [speed, setSpeed] = useState(1);
  const [order, setOrder] = useState<PlayOrder>('forward');
  const [formatId, setFormatId] = useState<VideoOutputFormatId>('mp4-h264');
  const [times, setTimes] = useState(1);
  const [imageType, setImageType] = useState<GifImageType>('image/png');
  /** 影片與 JPEG 不能透明。 */
  const [background, setBackground] = useState('#ffffff');
  /** 還在偵測時是 null。 */
  const [formats, setFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [images, setImages] = useState<GifImage[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [zipping, setZipping] = useState(false);
  const [error, setError] = useState('');
  /** 取消或換檔後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const stop = useRef<(() => void) | null>(null);

  useEffect(() => {
    void detectFastFormats().then((supported) => {
      setFormats(supported);
      const usable = GIF_VIDEO_FORMATS.find(({ id }) => supported.has(id));
      if (usable) setFormatId((current) => (supported.has(current) ? current : usable.id));
    });
  }, []);
  useEffect(() => () => {
    run.current++;
    stop.current?.();
  }, []);
  const [sourceUrl, resultUrl] = [source?.url, result?.url];
  useEffect(() => () => { if (sourceUrl) URL.revokeObjectURL(sourceUrl); }, [sourceUrl]);
  useEffect(() => () => { if (resultUrl) URL.revokeObjectURL(resultUrl); }, [resultUrl]);

  /** 停下目前的工作並清掉結果；回傳新工作的編號。 */
  function restart(): number {
    stop.current?.();
    stop.current = null;
    setResult(null);
    setImages([]);
    setError('');
    setBusy(false);
    setProgress(null);
    return ++run.current;
  }

  useEntryMode(MODES, busy, changeMode);
  function changeMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    restart();
  }

  async function open(file: File) {
    const current = restart();
    setSource(null);
    setCrop(null);
    setBusy(true);
    try {
      const job = inspect(wasmUrl, await file.arrayBuffer());
      if (run.current !== current) return job.cancel();
      stop.current = job.cancel;
      const inspected = await job.result;
      if (run.current === current && inspected.type === 'inspected') setSource({ file, url: URL.createObjectURL(file), info: inspected.info });
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, '無法讀取這個 GIF'));
    } finally {
      if (run.current === current) setBusy(false);
    }
  }

  const area = source && exactCrop(crop, source.info);
  const edit: GifEdit = { area: area ?? null, order, speed };
  const unchanged = mode === 'gif' && !area && order === 'forward' && speed === 1;
  const noVideo = mode === 'video' && formats !== null && !GIF_VIDEO_FORMATS.some(({ id }) => formats.has(id));

  async function build() {
    if (!source) return;
    const current = restart();
    setBusy(true);
    const baseName = source.file.name.replace(/\.gif$/i, '');
    try {
      const buffer = await source.file.arrayBuffer();
      if (run.current !== current) return;
      if (mode === 'frames') {
        const abort = new AbortController();
        stop.current = () => abort.abort();
        const { gifToImages } = await import('../lib/gif-frames');
        const made = await gifToImages({
          wasmUrl, buffer, baseName, area: area ?? null, type: imageType, background, onProgress: (percent) => { if (run.current === current) setProgress(percent); },
        }, abort.signal);
        if (run.current !== current) return;
        setImages(made);
        setPicked(new Set(made.keys()));
        return;
      }
      let made: Result;
      if (mode === 'gif') {
        const job: GifJob = startGifJob({ type: 'edit', wasmUrl, buffer, edit });
        stop.current = job.cancel;
        const edited = await job.result;
        if (edited.type !== 'edited') throw new Error('無法處理這個 GIF');
        const blob = new Blob([edited.buffer], { type: 'image/gif' });
        made = { url: URL.createObjectURL(blob), file: new File([blob], `${baseName}-edited.gif`, { type: blob.type }), summary: describeGif(edited.info) };
      } else {
        const abort = new AbortController();
        stop.current = () => abort.abort();
        // 影片元件較大，用到時才載入。
        const { gifToVideo } = await import('../lib/gif-video');
        const { blob, width, height, durationMs } = await gifToVideo({
          wasmUrl, buffer, edit, formatId, times, background, onProgress: (percent) => { if (run.current === current) setProgress(percent); },
        }, abort.signal);
        const format = GIF_VIDEO_FORMATS.find(({ id }) => id === formatId)!;
        made = {
          url: URL.createObjectURL(blob), file: new File([blob], `${baseName}.${format.extension}`, { type: blob.type }), format: format.shortLabel,
          summary: `${width} × ${height} · ${(durationMs / 1000).toFixed(1)} 秒`,
        };
      }
      if (run.current === current) setResult(made);
      else URL.revokeObjectURL(made.url);
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, mode === 'video' ? '無法轉成影片，請重試，或改用其他格式' : '無法處理這個 GIF，請重試'));
    } finally {
      if (run.current === current) {
        stop.current = null;
        setBusy(false);
        setProgress(null);
      }
    }
  }

  const chosen = images.filter((_, index) => picked.has(index)).map(({ file }) => file);
  const chosenBytes = chosen.reduce((sum, { size }) => sum + size, 0);

  async function downloadImages() {
    if (chosen.length === 1) return saveFile(chosen[0]!);
    setZipping(true);
    setError('');
    try {
      const zip = await zipBlobs(chosen.map((file) => ({ name: file.name, blob: file })));
      saveFile(new File([zip], `${source!.file.name.replace(/\.gif$/i, '')}-images.zip`, { type: zip.type }));
    } catch {
      setError('無法打包 ZIP，請逐張下載');
    } finally {
      setZipping(false);
    }
  }

  /** 換了設定，先前的結果就不能再當成新的。 */
  const changing = <T,>(change: (value: T) => void) => (value: T) => {
    change(value);
    restart();
  };
  const changeCrop = changing(setCrop);

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">GIF 編輯與轉檔</h1>
        <p className="hero__desc">裁切畫面、調整速度、倒著播，或把 GIF 轉成 MP4、拆成一張張圖片。檔案不會離開你的裝置。</p>
      </section>
      <ModeSwitch label="輸出成" modes={MODES} value={mode} disabled={busy} onChange={changeMode} />
      {noVideo && <p role="alert" className="alert alert--error">這個瀏覽器無法輸出影片，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="GIF" accept="image/gif,.gif" formats="GIF" limits="最大 32 MB" maxBytes={MAX_FILE_BYTES}
        disabled={busy} loading={!wasmReady} current={source?.file.name} onFiles={([file]) => void open(file!)} />

      {source && (
        <section className="panel gif-edit" aria-label="GIF 設定" aria-busy={busy}>
          <div className="gif-compare">
            <figure>
              <div className="gif-stage" style={{
                aspectRatio: `${source.info.width} / ${source.info.height}`,
                width: `min(100%, ${Math.max(source.info.width, 280)}px, calc(min(46vh, 420px) * ${source.info.width / source.info.height}))`,
              }}>
                <img src={source.url} alt="原始 GIF" draggable={false} />
                {crop && <CropShade frame={source.info} crop={crop} />}
                {crop && !busy && <CropBox frame={source.info} crop={crop} onChange={changeCrop} />}
              </div>
              <figcaption>
                <strong>原始 {formatBytes(source.file.size)}</strong>
                <span>{describeGif(source.info)}</span>
              </figcaption>
            </figure>
            {result && (
              <figure>
                {result.format ? <video src={result.url} controls loop playsInline aria-label="完成的影片" /> : <img src={result.url} alt="完成的 GIF" />}
                <figcaption>
                  <strong>完成 {formatBytes(result.file.size)}</strong>
                  <span>{result.summary}</span>
                </figcaption>
              </figure>
            )}
          </div>

          <div className="field">
            <span className="field__label">裁切畫面{area ? `：留下 ${area.width} × ${area.height}` : ''}</span>
            <CropChoices frame={source.info} crop={crop} disabled={busy} onChange={changeCrop} />
            {crop && <p className="field__hint">拖曳原始 GIF 上的方框，選擇要留下的部分。</p>}
          </div>

          <fieldset className="field-grid" disabled={busy}>
            {mode !== 'frames' && <>
              <label className="field">
                <span className="field__label">播放速度</span>
                <select className="field__input" value={speed} onChange={(event) => changing(setSpeed)(Number(event.currentTarget.value))}>
                  {GIF_SPEEDS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">播放順序</span>
                <select className="field__input" value={order} onChange={(event) => changing(setOrder)(event.currentTarget.value as PlayOrder)}>
                  {PLAY_ORDERS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
            </>}
            {mode === 'frames' && (
              <label className="field">
                <span className="field__label">圖片格式</span>
                <select className="field__input" value={imageType} onChange={(event) => changing(setImageType)(event.currentTarget.value as GifImageType)}>
                  <option value="image/png">PNG（和 GIF 一模一樣）</option>
                  <option value="image/jpeg">JPEG（不能透明）</option>
                </select>
              </label>
            )}
            {mode === 'video' && <>
              <label className="field">
                <span className="field__label">重複播放</span>
                <select className="field__input" value={times} onChange={(event) => changing(setTimes)(Number(event.currentTarget.value))}>
                  {PLAY_TIMES.map((count) => <option key={count} value={count}>{timesLabel(count)}</option>)}
                </select>
                <span className="field__hint">影片不會像 GIF 自己重播</span>
              </label>
              <label className="field">
                <span className="field__label">影片格式</span>
                <select className="field__input" value={formatId} onChange={(event) => changing(setFormatId)(event.currentTarget.value as VideoOutputFormatId)}>
                  {GIF_VIDEO_FORMATS.map(({ id, label }) => <option key={id} value={id} disabled={formats !== null && !formats.has(id)}>{label}</option>)}
                </select>
              </label>
            </>}
            {source.info.transparent && (mode === 'video' || (mode === 'frames' && imageType === 'image/jpeg'))
              && <ColorField id="gif-video-background" label="透明處的顏色" value={background} onChange={changing(setBackground)} />}
          </fieldset>
        </section>
      )}

      {images.length > 0 && <GifImageList images={images} picked={picked} disabled={zipping} onPick={setPicked} />}

      {source ? (
        <ActionBar error={error} progress={progress} status={
          busy ? (progress === null ? '處理中…' : `處理中 ${progress}%`) : result ? `完成，${formatBytes(source.file.size)} → ${formatBytes(result.file.size)}`
            : zipping ? '正在打包 ZIP…' : images.length > 0 ? `完成 ${images.length} 張。${chosen.length ? `已選 ${chosen.length} 張，合計 ${formatBytes(chosenBytes)}` : '請勾選要下載的圖片'}`
            : unchanged ? '先選裁切、速度或播放順序' : describeGif(source.info)
        }>
          <button type="button" className={`btn ${result || images.length > 0 ? 'btn--secondary' : 'btn--primary'}`}
            disabled={busy || zipping || unchanged || noVideo || (mode === 'video' && formats === null)} onClick={() => void build()}>
            {{ gif: '產生 GIF', video: '轉成影片', frames: '拆成圖片' }[mode]}
          </button>
          {busy && <button type="button" className="btn btn--secondary" onClick={restart}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(result.file)} />}
          {chosen.length > 0 && <ContinueButton disabled={zipping} onUse={(deliver) => deliver(...chosen)} />}
          {images.length > 0 && (
            <button type="button" className="btn btn--primary" disabled={zipping || chosen.length === 0} onClick={() => void downloadImages()}>
              {chosen.length < 2 ? '下載圖片' : `下載 ${chosen.length} 張（ZIP）`}
            </button>
          )}
          {result && <a className="btn btn--primary" href={result.url} download={result.file.name}>下載 {result.format ?? 'GIF'}</a>}
        </ActionBar>
      ) : busy ? <p role="status">正在讀取…</p> : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
