import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PHOTO_ACCEPT, PHOTO_FORMATS } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import {
  GIF_BUILD_MAX_BYTES, GIF_BUILD_MAX_FILES, GIF_BUILD_MAX_SIDE, isGif, type GifBuildOptions,
} from '../lib/gif-build';
import { startGifJob, type GifJob } from '../lib/gif-job';
import type { GifInfo } from '../lib/gif-target';
import { createThumbnail } from '../lib/image-thumbnail';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { NumberField } from './NumberField';
import { SecondsField } from './SecondsField';
import { LazyThumbnail, ListTools, SortableCards, sortByName } from './SortableCards';

interface GifMakerProps {
  wasmReady: boolean;
  wasmUrl: string;
}

/** `seconds` 是 null 時用共用的時間；`gif` 只有 GIF 才有，每一格維持原本的時間。 */
type Entry = { id: number; file: File; seconds: number | null; gif?: GifInfo };
type Result = { url: string; file: File; info: GifInfo };

const MIN_SECONDS = 0.02;
const MAX_SECONDS = 60;
const DEFAULT_SIDE = 640;

/** 把多張圖片與 GIF 依序接成一個 GIF。 */
export function GifMaker({ wasmReady, wasmUrl }: GifMakerProps) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [seconds, setSeconds] = useState(1);
  const [options, setOptions] = useState<Omit<GifBuildOptions, 'side'>>({ fit: 'contain', background: '#ffffff', dither: true, repeat: true });
  /** null 是還沒改過：第一個是 GIF 就維持它的尺寸。 */
  const [chosenSide, setChosenSide] = useState<number | null>(null);
  /** 改成透明再改回來時，保留原本選的顏色。 */
  const [color, setColor] = useState('#ffffff');
  const [done, setDone] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nextId = useRef(0);
  const job = useRef<GifJob | null>(null);
  const thumbnails = useRef(new Map<number, string>());
  const [reading, setReading] = useState(false);
  const busy = reading || done !== null;
  const first = entries[0]?.gif;
  const side = chosenSide ?? (first ? Math.min(GIF_BUILD_MAX_SIDE, Math.max(16, first.width, first.height)) : DEFAULT_SIDE);
  const hasGif = entries.some(({ gif }) => gif);
  const unit = hasGif ? '個' : '張';
  const amount = hasGif ? `${entries.length} 個檔案` : `${entries.length} 張圖片`;
  const total = entries.reduce((sum, { gif }) => sum + (gif?.frames ?? 1), 0);
  const resultUrl = result?.url;

  useEffect(() => () => {
    job.current?.cancel();
    for (const url of thumbnails.current.values()) URL.revokeObjectURL(url);
    thumbnails.current.clear();
  }, []);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  function outdate(note = '') {
    setResult(null);
    setError('');
    setMessage(note);
  }

  function change(patch: Partial<typeof options>) {
    setOptions((current) => ({ ...current, ...patch }));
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

  async function addFiles(files: File[]) {
    const next: Entry[] = [...entries, ...files.map((file) => ({ id: ++nextId.current, file, seconds: null }))];
    if (next.length > GIF_BUILD_MAX_FILES || next.reduce((sum, { file }) => sum + file.size, 0) > GIF_BUILD_MAX_BYTES) {
      setError(`最多 ${GIF_BUILD_MAX_FILES} ${files.some(isGif) ? '個檔案' : '張'}，合計不得超過 200 MB`);
      return;
    }
    const unread = next.filter(({ file, gif }) => isGif(file) && !gif);
    if (unread.length) {
      setError('');
      setReading(true);
      try {
        for (const entry of unread) entry.gif = await inspect(entry.file);
      } catch (failure) {
        setError(errorMessage(failure, '無法讀取這個 GIF'));
        return;
      } finally {
        setReading(false);
      }
    }
    replaceEntries(next);
  }

  async function inspect(file: File): Promise<GifInfo> {
    try {
      const current = startGifJob({ type: 'inspect', wasmUrl, buffer: await file.arrayBuffer() });
      job.current = current;
      const read = await current.result;
      if (read.type === 'inspected') return read.info;
    } catch (failure) {
      throw new Error(`${file.name}：${errorMessage(failure, '無法讀取這個 GIF')}`);
    }
    throw new Error(`${file.name}：無法讀取這個 GIF`);
  }

  async function thumbnail({ id, file }: Entry, isWanted: () => boolean) {
    const ready = thumbnails.current.get(id);
    if (ready) return ready;
    const url = await createThumbnail(file, isWanted);
    if (url) thumbnails.current.set(id, url);
    return url;
  }

  async function build() {
    outdate();
    setDone(0);
    const current = startGifJob({
      type: 'build', wasmUrl, options: { ...options, side },
      frames: entries.map(({ file, gif, seconds: own }) => (gif ? { file, gif } : { file, seconds: own ?? seconds })),
    }, setDone);
    job.current = current;
    try {
      const built = await current.result;
      if (built.type !== 'built') throw new Error('無法產生 GIF');
      const file = new File([built.buffer], `${entries[0].file.name.replace(/\.[^.]+$/, '') || 'image'}-animation.gif`, { type: 'image/gif' });
      setResult({ url: URL.createObjectURL(file), file, info: built.info });
    } catch (failure) {
      setError(errorMessage(failure, '無法產生 GIF'));
    } finally {
      setDone(null);
    }
  }

  return (
    <>
      <Hero tool="gif-maker">把多張圖片做成會動的 GIF，或把好幾個 GIF 接成一個，兩種也可以混著接。順序、時間與尺寸都能調整。</Hero>
      <FilePicker what="圖片或 GIF" accept={`${PHOTO_ACCEPT},.gif,image/gif`} formats={`${PHOTO_FORMATS}、GIF`} multiple
        limits={`最多 ${GIF_BUILD_MAX_FILES} 個、合計 200 MB`} disabled={busy}
        current={entries.length ? `已加入 ${amount}` : undefined} onFiles={(files) => void addFiles(files)} />
      <section className="panel" aria-label="GIF 設定" aria-busy={busy} hidden={!entries.length}>
        {entries.length > 0 && (
          <>
            {entries.some(({ gif }) => !gif) && (
              <fieldset className="field-grid" disabled={busy}>
                <SecondsField className="field" label={hasGif ? '每張圖片停留（秒）' : '每張停留（秒）'} min={MIN_SECONDS} max={MAX_SECONDS} value={seconds} onChange={(value) => {
                  setSeconds(value ?? 1);
                  outdate();
                }} />
              </fieldset>
            )}
            <div className="fold-list">
              <Fold title="尺寸、顏色與重播" value={`${side} px · ${options.repeat ? '一直重播' : '只播一次'}`}>
                <fieldset className="field-grid" disabled={busy}>
                  <NumberField id="gif-maker-side" label="最長邊（px）" min={16} max={GIF_BUILD_MAX_SIDE} value={side}
                    suggestions={[320, 480, 640, 800, 1080]} hint={`比例以第一${unit}為準，原圖較小時不放大`} onChange={(value) => {
                      setChosenSide(value);
                      outdate();
                    }} />
                  <label className="field">
                    <span className="field__label">{hasGif ? '比例不同的檔案' : '比例不同的圖片'}</span>
                    <select className="field__input" value={options.fit}
                      onChange={(event) => change({ fit: event.currentTarget.value as GifBuildOptions['fit'] })}>
                      <option value="contain">完整放入，周圍留邊</option>
                      <option value="cover">填滿，裁掉超出的部分</option>
                    </select>
                  </label>
                  <label className="field">
                    <span className="field__label">顏色處理</span>
                    <select className="field__input" value={options.dither ? 'photo' : 'flat'}
                      onChange={(event) => change({ dither: event.currentTarget.value === 'photo' })}>
                      <option value="photo">照片（漸層較平順）</option>
                      <option value="flat">插圖、截圖（檔案較小）</option>
                    </select>
                  </label>
                  <label className="field">
                    <span className="field__label">重播</span>
                    <select className="field__input" value={options.repeat ? 'forever' : 'once'}
                      onChange={(event) => change({ repeat: event.currentTarget.value === 'forever' })}>
                      <option value="forever">一直重播</option>
                      <option value="once">只播一次</option>
                    </select>
                  </label>
                  <div>
                    <ColorField id="gif-maker-color" label="留邊與透明處的顏色" value={color} disabled={options.background === null}
                      onChange={(value) => {
                        setColor(value);
                        change({ background: value });
                      }} />
                    <label className="checkbox-row">
                      <input type="checkbox" checked={options.background === null}
                        onChange={(event) => change({ background: event.currentTarget.checked ? null : color })} />
                      保持透明
                    </label>
                  </div>
                </fieldset>
              </Fold>
            </div>
          </>
        )}
        {result && (
          <figure className={`gif-result ${options.background === null ? 'gif-result--clear' : ''}`}>
            <img src={result.url} alt="合成的 GIF" />
            <figcaption>
              <strong>{formatBytes(result.file.size)}</strong>
              <span>
                {result.info.width} × {result.info.height} · {result.info.frames} {hasGif ? '格' : '張'} · {(result.info.durationMs / 1000).toFixed(1)} 秒
              </span>
              <span>檔案太大時可以縮小尺寸，或用 <a href="#gif">壓縮 GIF</a> 指定大小。</span>
            </figcaption>
          </figure>
        )}
        {entries.length > 0 && <>
          <ListTools count={amount} disabled={busy}
            onSort={entries.length > 1 ? () => replaceEntries(sortByName(entries), '已依檔名排序') : undefined} onClear={() => replaceEntries([])} />
          <SortableCards items={entries} label={hasGif ? '檔案順序' : '圖片順序'} unit={unit} disabled={busy} nameOf={({ file }) => file.name}
            onChange={replaceEntries}
            renderThumbnail={(entry) => <LazyThumbnail name={entry.file.name} load={(isWanted) => thumbnail(entry, isWanted)} />}
            renderDetails={(entry, position) => (
              <>
                <p className="pdf-page__name" title={entry.file.name}><span>{entry.file.name}</span></p>
                {entry.gif ? <p className="merge-meta">{entry.gif.frames} 格 · {(entry.gif.durationMs / 1000).toFixed(1)} 秒</p> : (
                  <SecondsField className="gif-seconds" label="秒數" ariaLabel={`第 ${position} ${unit}停留秒數，留白就用共用的時間`}
                    min={MIN_SECONDS} max={MAX_SECONDS} value={entry.seconds} placeholder={String(seconds)} disabled={busy} onChange={(value) => replaceEntries(
                      entries.map((item) => (item.id === entry.id ? { ...item, seconds: value } : item)))} />
                )}
              </>
            )} />
        </>}
      </section>
      {entries.length > 0 || reading ? (
        <ActionBar error={error} progress={done !== null ? Math.round((done / total) * 100) : null}
          status={reading ? '正在讀取 GIF…' : done !== null ? `正在處理 ${done}／${total} ${hasGif ? '格' : '張'}…`
            : result ? `完成，${formatBytes(result.file.size)}` : message || (entries.length === 1 ? '請再加入至少一張圖片或一個 GIF' : amount)}>
          <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || !wasmReady || entries.length < 2}
            onClick={() => void build()}>產生 GIF</button>
          {done !== null && <button type="button" className="btn btn--secondary" onClick={() => {
            job.current?.cancel();
            setDone(null);
            setMessage('已取消');
          }}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(result.file)} />}
          {result && <a className="btn btn--primary" href={result.url} download={result.file.name}>下載 GIF</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
