import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { RAW_ACCEPT, RAW_MAX_BYTES } from '../lib/file-accept';
import { formatBytes, uniqueNames } from '../lib/format';
import { openRaw, RAW_FAILED, type OpenedRaw } from '../lib/raw-files';
import { saveFile } from '../lib/save-file';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { FileThumbnail } from './FileThumbnail';
import { Hero } from './Hero';
import { ListTools, sortByName } from './SortableCards';
import { useEntry } from './ToolPane';

const MAX_FILES = 500;

type Entry = OpenedRaw & { id: number };
type Work = { label: string; percent: number };

const pixels = ({ width, height }: { width: number; height: number }) => `${width.toLocaleString()} × ${height.toLocaleString()}`;

/** 取出相機拍照時存在 RAW 裡的 JPEG，一次可以處理很多張。 */
export default function RawWorkbench() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [keepInfo, setKeepInfo] = useState(true);
  const [work, setWork] = useState<Work | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const running = useRef<AbortController | null>(null);
  const nextId = useRef(0);
  const busy = work !== null;
  useEntry(busy, () => setNote(''));
  useEffect(() => () => running.current?.abort(), []);

  const photoOf = ({ photo, clean }: Entry) => (keepInfo ? photo : clean);
  const bytes = entries.reduce((sum, entry) => sum + photoOf(entry).size, 0);
  const smaller = entries.filter(({ full }) => full).length;

  async function addFiles(files: File[]) {
    setNote('');
    if (entries.length + files.length > MAX_FILES) return setError(`一次最多 ${MAX_FILES} 個檔案`);
    setError('');
    const { signal } = running.current = new AbortController();
    const added: Entry[] = [];
    const problems: string[] = [];
    for (const [index, { file }] of sortByName(files.map((each) => ({ file: each }))).entries()) {
      setWork({ label: `正在取出第 ${index + 1}／${files.length} 張…`, percent: (100 * index) / files.length });
      try {
        added.push({ ...await openRaw(file), id: ++nextId.current });
      } catch (failure) {
        problems.push(`${file.name}：${errorMessage(failure, RAW_FAILED)}`);
      }
      if (signal.aborted) break;
    }
    setWork(null);
    setEntries([...entries, ...added]);
    if (signal.aborted) setNote('已取消');
    else setError(problems.join('\n'));
  }

  async function download() {
    if (entries.length === 1) return saveFile(photoOf(entries[0]!));
    const { signal } = running.current = new AbortController();
    const label = '正在打包 ZIP…';
    setWork({ label, percent: 0 });
    setError('');
    try {
      const names = uniqueNames(entries.map(({ photo }) => photo.name));
      const files = entries.map((entry, index) => ({ name: names[index]!, blob: photoOf(entry), modified: entry.source.lastModified }));
      const zip = await zipBlobs(files, { signal, onProgress: (percent) => setWork({ label, percent }) });
      saveFile(new File([zip], 'raw-photos.zip', { type: 'application/zip' }));
      setNote(`已下載 ${files.length} 張照片`);
    } catch (failure) {
      if (signal.aborted) setNote('已取消');
      else setError(errorMessage(failure, '無法打包 ZIP，請分批加入再試'));
    } finally {
      setWork(null);
    }
  }

  return (
    <>
      <Hero tool="raw">取出相機拍照時存在 RAW 裡的 JPEG，顏色和相機螢幕上看到的一樣，畫質不變。</Hero>
      <FilePicker what="RAW 檔" asIs accept={RAW_ACCEPT} formats="Canon、Nikon、Sony、Fujifilm、Panasonic、Olympus、Pentax 等相機的 RAW 與 DNG" multiple
        limits={`一次最多 ${MAX_FILES} 張，單檔最大 ${RAW_MAX_BYTES / 1024 / 1024} MB`} maxBytes={RAW_MAX_BYTES} disabled={busy}
        current={entries.length ? `已加入 ${entries.length} 張照片` : undefined} onFiles={(files) => void addFiles(files)} />
      {entries.length > 0 && (
        <>
          <section className="panel" aria-label="設定">
            <label className="checkbox-row">
              <input type="checkbox" checked={keepInfo} disabled={busy} onChange={(event) => { setKeepInfo(event.currentTarget.checked); setNote(''); }} />
              保留拍攝時間、相機與曝光資訊
            </label>
            <p className="field__hint">拍攝地點、相機序號與擁有者不會留在照片裡。</p>
          </section>
          <section className="panel" aria-label="照片" aria-busy={busy}>
            <ListTools count={`${entries.length} 張照片`} disabled={busy} onClear={() => { setEntries([]); setNote(''); setError(''); }} />
            {smaller > 0 && (
              <p className="alert alert--note">
                {entries.length > 1 ? `有 ${smaller} 張照片比 RAW 小` : `這張照片比 RAW（大約 ${pixels(entries[0]!.full!)}）小`}，因為相機只在裡面存了較小的照片。要完整的大小，請用相機附的軟體從 RAW 匯出。
              </p>
            )}
            <ul className="pdf-pages" aria-label="照片">
              {entries.map((entry) => (
                <li key={entry.id} className="pdf-page">
                  <button type="button" className="pdf-page__remove" disabled={busy} title="移除" aria-label={`移除 ${entry.source.name}`}
                    onClick={() => { setEntries(entries.filter(({ id }) => id !== entry.id)); setNote(''); }}>✕</button>
                  <span className="pdf-page__thumb"><FileThumbnail file={entry.small} /></span>
                  <span className="pdf-page__name">
                    <span title={entry.source.name}>{entry.source.name}</span>
                    <span>{pixels(entry)} px</span>
                    <span>{formatBytes(photoOf(entry).size)}</span>
                    {entry.full && <span className="crop-notes__warn" title={`RAW 大約 ${pixels(entry.full)}`}>比 RAW 小</span>}
                  </span>
                  {entries.length > 1 && <button type="button" className="btn btn--secondary" disabled={busy} aria-label={`下載 ${entry.photo.name}`}
                    onClick={() => saveFile(photoOf(entry))}>下載</button>}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      {entries.length > 0 || busy ? (
        <ActionBar error={error} progress={work && work.percent} status={work?.label || note || `${entries.length} 張，合計 ${formatBytes(bytes)}`}>
          {busy && <button type="button" className="btn btn--secondary" onClick={() => running.current?.abort()}>取消</button>}
          {entries.length > 0 && <ContinueButton disabled={busy} onUse={(deliver) => deliver(...entries.map(photoOf))} />}
          {entries.length > 0 && (
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void download()}>
              {entries.length > 1 ? `下載 ${entries.length} 張（ZIP）` : '下載 JPEG'}
            </button>
          )}
        </ActionBar>
      ) : (note || error) && <p role={error ? 'alert' : 'status'} className={`alert ${error ? 'alert--error' : 'alert--note'}`}>{error || note}</p>}
    </>
  );
}
