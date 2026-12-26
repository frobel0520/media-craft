import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { describeMoment } from '../lib/file-info';
import { formatBytes, uniqueNames } from '../lib/format';
import {
  editPhotoFile, fromField, isLocked, PHOTO_NOTES_MAX_BYTES, planMoments, printedSize, readPhoto, suggestWay, toField, type MomentPlan, type MomentWay, type PhotoFile,
} from '../lib/photo-notes';
import { saveFile } from '../lib/save-file';
import type { MediaWasmEngine, PhotoNotes } from '../lib/wasm-client';
import { currentWasmUrl } from '../lib/wasm-url';
import { ZIP_MAX_BYTES, zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { FileThumbnail } from './FileThumbnail';
import { Hero } from './Hero';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import { ListTools, sortByName } from './SortableCards';
import { useEntryMode } from './ToolPane';

const MAX_FILES = 500;
const MAX_BYTES = ZIP_MAX_BYTES - 1024 * 1024;
const ACCEPT = '.jpg,.jpeg,.png,.webp,.tif,.tiff,.heic,.heif,.avif,image/jpeg,image/png,image/webp,image/tiff,image/heic,image/heif,image/avif';

type Mode = 'date' | 'dpi';
const MODES: ReadonlyArray<{ id: Mode; title: string; desc: string }> = [
  { id: 'date', title: '拍攝日期', desc: '相簿照這個日期排順序' }, { id: 'dpi', title: 'DPI', desc: '送印或報名規定的數字' },
];
const WAYS: ReadonlyArray<{ id: MomentWay; label: string }> = [
  { id: 'typed', label: '自己填' }, { id: 'shift', label: '整批提前或延後' }, { id: 'name', label: '用檔名裡的日期' }, { id: 'file', label: '用檔案的修改日期' },
];
const DPIS = [
  { dpi: 300, label: '300（一般印刷、證件照）' }, { dpi: 600, label: '600（線稿與精細印刷）' }, { dpi: 150, label: '150（海報）' }, { dpi: 96, label: '96（Windows 螢幕）' }, { dpi: 72, label: '72（網頁）' },
];
const NO_SHIFT = { later: true, days: 0, hours: 0, minutes: 0 };

type Entry = PhotoFile & { id: number; failed?: string };
type Work = { label: string; percent: number };

/** 只改照片裡記錄的拍攝日期或 dpi，畫面不重新壓縮。 */
export default function PhotoNotesWorkbench() {
  const [mode, setMode] = useState<Mode>('date');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [way, setWay] = useState<MomentWay>('typed');
  const [typed, setTyped] = useState('');
  const [spread, setSpread] = useState(true);
  const [shift, setShift] = useState(NO_SHIFT);
  /** 個別填的日期。 */
  const [own, setOwn] = useState<ReadonlyMap<number, string>>(new Map());
  const [dpi, setDpi] = useState(300);
  const [custom, setCustom] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const engine = useRef<Promise<MediaWasmEngine>>(undefined);
  const running = useRef<AbortController | null>(null);
  const nextId = useRef(0);
  const busy = work !== null;

  useEntryMode(MODES, busy, setMode);
  useEffect(() => () => running.current?.abort(), []);

  const plan: MomentPlan = {
    way, typed: fromField(typed), spread, shift: (shift.later ? 1 : -1) * (shift.days * 1440 + shift.hours * 60 + shift.minutes),
  };
  const moments = planMoments(entries, plan, new Map([...own].map(([id, text]) => [id, fromField(text)])));
  const notesOf = (index: number): PhotoNotes | null => {
    if (isLocked(entries[index]!, mode)) return null;
    if (mode === 'date') return moments[index] ? { moment: moments[index] } : null;
    return entries[index]!.dpi === dpi ? null : { dpi };
  };
  const changed = entries.filter((_, index) => notesOf(index)).length;
  const locked = entries.filter((entry) => isLocked(entry, mode)).length;
  const undated = entries.length - locked - changed;
  const bytes = entries.reduce((sum, { file }) => sum + file.size, 0);
  const problem = bytes > MAX_BYTES && entries.length > 1 ? `合計 ${formatBytes(bytes)}，超過 ZIP 的上限 4 GB，請分次處理` : '';
  const weak = mode === 'date' && entries.some(({ format }) => format === 'png' || format === 'webp');

  function touch() {
    setNote('');
    setError('');
    setEntries((current) => (current.some(({ failed }) => failed) ? current.map(({ failed: _, ...entry }) => entry) : current));
  }

  async function run<T>(label: string, task: (signal: AbortSignal, report: (percent: number) => void) => Promise<T>): Promise<T | null> {
    const controller = running.current = new AbortController();
    setWork({ label, percent: 0 });
    try {
      return await task(controller.signal, (percent) => { if (!controller.signal.aborted) setWork({ label, percent: Math.round(percent) }); });
    } catch (failure) {
      if (controller.signal.aborted) setNote('已取消');
      else setError(errorMessage(failure, '無法完成，請重試'));
      return null;
    } finally {
      if (running.current === controller) setWork(null);
    }
  }

  const openEngine = () => (engine.current ??= import('../lib/wasm-client').then(({ MediaWasmEngine: Engine }) => Engine.load(currentWasmUrl())));

  async function addFiles(files: File[]) {
    touch();
    if (entries.length + files.length > MAX_FILES) return setError(`一次最多 ${MAX_FILES} 張`);
    await run('正在讀取照片…', async (signal, report) => {
      const wasm = await openEngine();
      const added: Entry[] = [];
      const problems: string[] = [];
      for (const [index, { file }] of sortByName(files.map((each) => ({ file: each }))).entries()) {
        signal.throwIfAborted();
        try {
          added.push({ id: ++nextId.current, ...await readPhoto(file, (part) => wasm.inspectImage(part)) });
        } catch (failure) {
          problems.push(`${file.name}：${errorMessage(failure, '讀不出這張照片')}`);
        }
        report((100 * (index + 1)) / files.length);
      }
      if (!entries.length && added.length) {
        setWay(suggestWay(added));
        const first = added.find(({ taken }) => taken)?.taken ?? new Date(new Date().setSeconds(0, 0));
        setTyped(toField(first));
      }
      setEntries((current) => [...current, ...added]);
      setError(problems.join('\n'));
    });
  }

  /** 改好的照片；改不了的留在清單上並寫明原因。 */
  const makeFiles = () => run('正在修改…', async (signal, report) => {
    const wasm = await openEngine();
    const files: File[] = [];
    const failures = new Map<number, string>();
    for (const [index, { id, file }] of entries.entries()) {
      signal.throwIfAborted();
      const notes = notesOf(index);
      if (notes) {
        try {
          files.push(await editPhotoFile(file, notes, (part, each) => wasm.editPhoto(part, each)));
        } catch (failure) {
          failures.set(id, errorMessage(failure, '無法修改這張照片'));
        }
      }
      report((100 * (index + 1)) / entries.length);
    }
    if (failures.size) setEntries(entries.map((entry) => ({ ...entry, failed: failures.get(entry.id) })));
    if (!files.length) throw new Error(failures.size > 1 ? '這些照片都改不了，原因寫在清單上' : [...failures.values()][0]);
    return { files, failed: failures.size };
  });

  async function download() {
    touch();
    const made = await makeFiles();
    if (!made) return;
    const { files, failed } = made;
    if (files.length === 1) saveFile(files[0]!);
    else {
      const names = uniqueNames(files.map(({ name }) => name));
      const zip = await run('正在打包 ZIP…', (signal, onProgress) => (
        zipBlobs(files.map((file, index) => ({ name: names[index]!, blob: file, modified: file.lastModified })), { signal, onProgress })));
      if (!zip) return;
      saveFile(new File([zip], mode === 'date' ? 'dated-photos.zip' : `photos-${dpi}dpi.zip`, { type: 'application/zip' }));
    }
    setNote(`已下載 ${files.length} 張${failed ? `，有 ${failed} 張改不了，沒有放進去` : ''}`);
  }

  function setOwnDate(id: number, text: string | null) {
    const next = new Map(own);
    if (text === null) next.delete(id);
    else next.set(id, text);
    setOwn(next);
    touch();
  }

  const describe = (entry: Entry, index: number) => {
    if (isLocked(entry, mode)) return <span className="muted">這個 {entry.format.toUpperCase()} 檔裡沒有{mode === 'date' ? '日期' : ' DPI '}欄位，不能修改</span>;
    if (mode === 'date') {
      const before = entry.taken ? ` ${describeMoment(entry.taken)}` : '沒有日期';
      return <span className="muted">原本{before}{way !== 'typed' && (moments[index] ? <> → <strong>{describeMoment(moments[index])}</strong></> : '，不修改')}</span>;
    }
    const size = entry.width && entry.height ? `，印出來 ${printedSize(entry.width, dpi)} × ${printedSize(entry.height, dpi)} 公分` : '';
    return <span className="muted">原本{entry.dpi ? ` ${entry.dpi} dpi` : '沒有寫'}{entry.dpi === dpi ? '，不用改' : ` → ${dpi} dpi`}{size}</span>;
  };

  return (
    <>
      <Hero tool="photo-notes" mode={mode}>只改照片裡記錄的拍攝日期或 DPI，畫面不重新壓縮，畫質完全不變。</Hero>
      <FilePicker what="照片" asIs accept={ACCEPT} formats="JPEG、PNG、WebP、TIFF、HEIC、AVIF" multiple limits={`一次最多 ${MAX_FILES} 張，單檔最大 100 MB`} maxBytes={PHOTO_NOTES_MAX_BYTES}
        disabled={busy} current={entries.length ? `已加入 ${entries.length} 張照片（${formatBytes(bytes)}）` : undefined} onFiles={(files) => void addFiles(files)} />
      {entries.length > 0 && (
        <>
          <section className="panel photo-notes" aria-label="要改成什麼">
            <ModeSwitch label="要改什麼" modes={MODES} value={mode} disabled={busy} onChange={(next) => { setMode(next); touch(); }} />
            {mode === 'date' ? (
              <>
                <div className="field-grid">
                  <label className="field">
                    <span className="field__label">新的日期</span>
                    <select className="field__input" value={way} disabled={busy} onChange={(event) => { setWay(event.currentTarget.value as MomentWay); touch(); }}>
                      {WAYS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                    </select>
                  </label>
                  {way === 'typed' && (
                    <label className="field">
                      <span className="field__label">日期與時間</span>
                      <input className="field__input" type="datetime-local" step={1} min="1826-01-01T00:00:00" max="9999-12-31T23:59:59" value={typed} disabled={busy}
                        onChange={(event) => { setTyped(event.currentTarget.value); touch(); }} />
                    </label>
                  )}
                  {way === 'shift' && (
                    <label className="field">
                      <span className="field__label">方向</span>
                      <select className="field__input" value={shift.later ? 'later' : 'earlier'} disabled={busy}
                        onChange={(event) => { setShift({ ...shift, later: event.currentTarget.value === 'later' }); touch(); }}>
                        <option value="later">延後</option>
                        <option value="earlier">提前</option>
                      </select>
                    </label>
                  )}
                </div>
                {way === 'shift' && (
                  <div className="photo-notes__shift">
                    <NumberField id="shift-days" label="天" value={shift.days} min={0} max={36500} disabled={busy} onChange={(days) => { setShift({ ...shift, days }); touch(); }} />
                    <NumberField id="shift-hours" label="小時" value={shift.hours} min={0} max={23} disabled={busy} onChange={(hours) => { setShift({ ...shift, hours }); touch(); }} />
                    <NumberField id="shift-minutes" label="分鐘" value={shift.minutes} min={0} max={59} disabled={busy} onChange={(minutes) => { setShift({ ...shift, minutes }); touch(); }} />
                  </div>
                )}
                {way === 'typed' && entries.length > 1 && (
                  <label className="checkbox-row">
                    <input type="checkbox" checked={spread} disabled={busy} onChange={(event) => { setSpread(event.currentTarget.checked); touch(); }} />
                    照下面的順序，每張晚 1 秒，相簿才不會排亂
                  </label>
                )}
                <p className="field__hint">
                  {way === 'shift' ? '相機的時間設錯，或出國沒有調時區時用。' : way === 'name' ? '例如 IMG_20261225_140322.jpg。' : way === 'file' ? '下載或傳送過的檔案，修改日期可能是下載的那天。' : ''}
                  拍攝地點與相機等紀錄都會保留。已經在雲端相簿裡的照片要重新上傳才會更新。
                </p>
                {undated > 0 && way !== 'typed' && !(way === 'shift' && !plan.shift) && (
                  <p className="alert alert--note">有 {undated} 張{way === 'shift' ? '沒有拍攝日期' : '的檔名看不出日期'}，不會修改，也不會放進下載的檔案。</p>
                )}
                {weak && <p className="alert alert--note">PNG 與 WebP 裡的日期，有些相簿不會讀。要最保險，請先轉成 JPEG 再改。</p>}
              </>
            ) : (
              <>
                <div className="field-grid">
                  <label className="field">
                    <span className="field__label">DPI</span>
                    <select className="field__input" value={custom ? 'custom' : dpi} disabled={busy} onChange={(event) => {
                      const { value } = event.currentTarget;
                      setCustom(value === 'custom');
                      if (value !== 'custom') setDpi(Number(value));
                      touch();
                    }}>
                      {DPIS.map((each) => <option key={each.dpi} value={each.dpi}>{each.label}</option>)}
                      <option value="custom">自訂</option>
                    </select>
                  </label>
                  {custom && <NumberField id="photo-dpi" label="自訂 DPI" value={dpi} min={1} max={9600} disabled={busy} onChange={(next) => { setDpi(next); touch(); }} />}
                </div>
                <p className="field__hint">DPI 決定印出來多大，不會讓照片變清楚。規定的是「幾乘幾像素」時，請用<a href="#image/resize">調整圖片尺寸</a>。</p>
              </>
            )}
          </section>
          <section className="panel" aria-label="照片" aria-busy={busy}>
            <ListTools count={`${entries.length} 張照片`} disabled={busy} onClear={() => { setEntries([]); setOwn(new Map()); touch(); }} />
            <ol className="download-list photo-notes__list">
              {entries.map((entry, index) => (
                <li key={entry.id}>
                  <span className="photo-notes__thumb"><FileThumbnail file={entry.file} /></span>
                  <span className="download-list__file">
                    <strong>{entry.file.name}</strong>
                    {describe(entry, index)}
                    {entry.failed && <span className="crop-notes__warn">{entry.failed}</span>}
                  </span>
                  <button type="button" className="btn btn--ghost" disabled={busy} aria-label={`移除 ${entry.file.name}`}
                    onClick={() => { setEntries(entries.filter(({ id }) => id !== entry.id)); setOwnDate(entry.id, null); }}>移除</button>
                  {mode === 'date' && way === 'typed' && entries.length > 1 && !isLocked(entry, mode) && (
                    <span className="photo-notes__own">
                      <input className="field__input" type="datetime-local" step={1} min="1826-01-01T00:00:00" max="9999-12-31T23:59:59" disabled={busy} aria-label={`${entry.file.name} 的新日期`}
                        value={own.get(entry.id) ?? (moments[index] ? toField(moments[index]) : '')} onChange={(event) => setOwnDate(entry.id, event.currentTarget.value)} />
                      {own.has(entry.id) && <button type="button" className="btn btn--ghost" disabled={busy} aria-label={`${entry.file.name} 用回上面的日期`} onClick={() => setOwnDate(entry.id, null)}>用回上面的</button>}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
      {entries.length > 0 || busy ? (
        <ActionBar error={error || problem} progress={work && work.percent} status={work?.label || note || (changed ? `會修改 ${changed} 張` : locked === entries.length ? '沒有可以修改的照片' : mode === 'dpi' ? `已經都是 ${dpi} dpi` : '還沒有新的日期')}>
          {busy && <button type="button" className="btn btn--secondary" onClick={() => running.current?.abort()}>取消</button>}
          {!busy && !problem && changed > 0 && <ContinueButton onUse={(deliver) => void makeFiles().then((made) => made && deliver(...made.files))} />}
          <button type="button" className="btn btn--primary" disabled={busy || problem !== '' || !changed} onClick={() => void download()}>
            {changed > 1 ? `下載 ${changed} 張（ZIP）` : '下載'}
          </button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
