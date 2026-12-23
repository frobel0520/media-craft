import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import {
  GIF_BUILD_MAX_BYTES, GIF_BUILD_MAX_FILES, GIF_BUILD_MAX_SIDE, type GifBuildOptions,
} from '../lib/gif-build';
import { startGifJob, type GifJob } from '../lib/gif-job';
import type { GifInfo } from '../lib/gif-target';
import { createThumbnail } from '../lib/image-thumbnail';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { NumberField } from './NumberField';
import { LazyThumbnail, ListTools, SortableCards, sortByName } from './SortableCards';

interface GifMakerProps {
  wasmReady: boolean;
  wasmUrl: string;
}

/** `seconds` 是 null 時用共用的時間。 */
type Entry = { id: number; file: File; seconds: number | null };
type Result = { url: string; name: string; byteLength: number; info: GifInfo };

const MIN_SECONDS = 0.02;
const MAX_SECONDS = 60;

/** 把多張圖片依序做成一個 GIF。 */
export function GifMaker({ wasmReady, wasmUrl }: GifMakerProps) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [seconds, setSeconds] = useState(1);
  const [options, setOptions] = useState<GifBuildOptions>({ side: 640, fit: 'contain', background: '#ffffff', dither: true, repeat: true });
  /** 改成透明再改回來時，保留原本選的顏色。 */
  const [color, setColor] = useState('#ffffff');
  const [done, setDone] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nextId = useRef(0);
  const job = useRef<GifJob | null>(null);
  const thumbnails = useRef(new Map<number, string>());
  const busy = done !== null;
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

  function change(patch: Partial<GifBuildOptions>) {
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

  function addFiles(files: File[]) {
    const next = [...entries, ...files.map((file) => ({ id: ++nextId.current, file, seconds: null }))];
    if (next.length > GIF_BUILD_MAX_FILES || next.reduce((sum, { file }) => sum + file.size, 0) > GIF_BUILD_MAX_BYTES) {
      setError(`最多 ${GIF_BUILD_MAX_FILES} 張，合計不得超過 200 MB`);
      return;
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

  async function build() {
    outdate();
    setDone(0);
    const current = startGifJob({
      type: 'build', wasmUrl, options, frames: entries.map((entry) => ({ file: entry.file, seconds: entry.seconds ?? seconds })),
    }, setDone);
    job.current = current;
    try {
      const built = await current.result;
      if (built.type !== 'built') throw new Error('無法產生 GIF');
      setResult({
        url: URL.createObjectURL(new Blob([built.buffer], { type: 'image/gif' })),
        name: `${entries[0].file.name.replace(/\.[^.]+$/, '') || 'image'}-animation.gif`,
        byteLength: built.buffer.byteLength,
        info: built.info,
      });
    } catch (failure) {
      setError(errorMessage(failure, '無法產生 GIF'));
    } finally {
      setDone(null);
    }
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">圖片合成 GIF</h1>
        <p className="hero__desc">把多張圖片依序做成會動的 GIF。可以調整順序、每張停留的時間與尺寸，檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP" multiple
        limits={`最多 ${GIF_BUILD_MAX_FILES} 張、合計 200 MB`} disabled={busy}
        current={entries.length ? `已加入 ${entries.length} 張圖片` : undefined} onFiles={addFiles} />
      <section className="panel" aria-label="GIF 設定" aria-busy={busy} hidden={!entries.length}>
        {entries.length > 0 && (
          <>
            <fieldset className="field-grid" disabled={busy}>
              <SecondsField className="field" label="每張停留（秒）" value={seconds} onChange={(value) => {
                setSeconds(value ?? 1);
                outdate();
              }} />
              <NumberField id="gif-maker-side" label="最長邊（px）" min={16} max={GIF_BUILD_MAX_SIDE} value={options.side}
                suggestions={[320, 480, 640, 800, 1080]} hint="比例以第一張為準，原圖較小時不放大" onChange={(side) => change({ side })} />
              <label className="field">
                <span className="field__label">比例不同的圖片</span>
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
          </>
        )}
        {result && (
          <figure className={`gif-result ${options.background === null ? 'gif-result--clear' : ''}`}>
            <img src={result.url} alt="合成的 GIF" />
            <figcaption>
              <strong>{formatBytes(result.byteLength)}</strong>
              <span>
                {result.info.width} × {result.info.height} · {result.info.frames} 張 · {(result.info.durationMs / 1000).toFixed(1)} 秒
              </span>
              <span>檔案太大時可以縮小尺寸，或用 <a href="#gif">GIF 壓縮</a> 指定大小。</span>
            </figcaption>
          </figure>
        )}
        {entries.length > 0 && <>
          <ListTools count={`${entries.length} 張圖片`} disabled={busy}
            onSort={entries.length > 1 ? () => replaceEntries(sortByName(entries), '已依檔名排序') : undefined} onClear={() => replaceEntries([])} />
          <SortableCards items={entries} label="圖片順序" unit="張" disabled={busy} nameOf={({ file }) => file.name}
            onChange={replaceEntries}
            renderThumbnail={(entry) => <LazyThumbnail name={entry.file.name} load={(isWanted) => thumbnail(entry, isWanted)} />}
            renderDetails={(entry, position) => (
              <>
                <p className="pdf-page__name" title={entry.file.name}><span>{entry.file.name}</span></p>
                <SecondsField className="gif-seconds" label="秒數" ariaLabel={`第 ${position} 張停留秒數，留白就用共用的時間`}
                  value={entry.seconds} placeholder={String(seconds)} disabled={busy} onChange={(value) => replaceEntries(
                    entries.map((item) => (item.id === entry.id ? { ...item, seconds: value } : item)))} />
              </>
            )} />
        </>}
      </section>
      {entries.length > 0 ? (
        <ActionBar error={error} progress={busy ? Math.round((done / entries.length) * 100) : null}
          status={busy ? `正在處理 ${done}／${entries.length} 張…`
            : result ? `完成，${formatBytes(result.byteLength)}` : message || (entries.length === 1 ? '請再加入至少一張圖片' : `${entries.length} 張圖片`)}>
          <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || !wasmReady || entries.length < 2}
            onClick={() => void build()}>產生 GIF</button>
          {busy && <button type="button" className="btn btn--secondary" onClick={() => {
            job.current?.cancel();
            setDone(null);
            setMessage('已取消');
          }}>取消</button>}
          {result && <a className="btn btn--primary" href={result.url} download={result.name}>下載 GIF</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}

/** 可以有小數的秒數。離開欄位時才修正超出範圍的數字；有 placeholder 時可以留白。 */
function SecondsField({ className, label, ariaLabel, value, placeholder, disabled, onChange }: {
  className: string; label: string; ariaLabel?: string; value: number | null; placeholder?: string; disabled?: boolean;
  onChange: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? (value === null ? '' : String(value));
  const optional = placeholder !== undefined;
  const valid = text.trim() ? Number(text) >= MIN_SECONDS && Number(text) <= MAX_SECONDS : optional;
  return (
    <label className={className}>
      <span className="field__label">{label}</span>
      <input className="field__input" type="number" inputMode="decimal" min={MIN_SECONDS} max={MAX_SECONDS} step={0.1} value={text}
        placeholder={placeholder} disabled={disabled} aria-label={ariaLabel} aria-invalid={!valid}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setDraft(next);
          if (!next.trim()) {
            if (optional) onChange(null);
          } else if (Number(next) >= MIN_SECONDS && Number(next) <= MAX_SECONDS) onChange(Number(next));
        }}
        onBlur={() => {
          setDraft(null);
          if (draft?.trim() && !valid) onChange(Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Number(draft))));
        }} />
    </label>
  );
}
