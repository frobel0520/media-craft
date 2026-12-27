import { useEffect, useId, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes, uniqueNames } from '../lib/format';
import { readLock, runPdf } from '../lib/pdf-job';
import { PDF_STAMP_MAX_BYTES, PDF_UNLOCK_MAX_FILES, type PdfLock } from '../lib/pdf-limits';
import { saveFile } from '../lib/save-file';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { ListTools } from './SortableCards';

interface Entry {
  id: number;
  file: File;
  lock: Exclude<PdfLock, 'none'>;
  result: { file: File; pages: number; signed: boolean; limited: boolean } | null;
  error: string;
}
type Work = { label: string; percent: number | null };

const LOCKS: Record<Entry['lock'], string> = { password: '打開要密碼', limits: '限制列印或編輯', free: '不用密碼就能解除' };
/** 清單已經有檔名，說明就不用再寫一次。 */
const withoutName = (message: string, { name }: File) => (message.startsWith(`${name}：`) ? message.slice(name.length + 1) : message);

/** 知道密碼時，把 PDF 存成不用密碼的檔案。帳單常常好幾個月用同一個密碼，所以可以一次選好幾份。 */
export function PdfUnlock() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nextId = useRef(0);
  const running = useRef<AbortController | null>(null);
  const formId = useId();
  const busy = work !== null;
  useEffect(() => () => running.current?.abort(), []);

  const waiting = entries.filter(({ result }) => !result);
  const ready = entries.flatMap(({ result }) => result ?? []);
  const asks = waiting.some(({ lock }) => lock !== 'free');
  const missing = asks && !password;

  function begin() {
    running.current?.abort();
    setMessage('');
    setError('');
    return (running.current = new AbortController()).signal;
  }

  function cancel() {
    running.current?.abort();
    setWork(null);
    setMessage('已取消');
  }

  async function addFiles(files: File[]) {
    if (entries.length + files.length > PDF_UNLOCK_MAX_FILES) {
      setError(`一次最多 ${PDF_UNLOCK_MAX_FILES} 份`);
      return;
    }
    const signal = begin();
    const problems: string[] = [];
    for (const [index, file] of files.entries()) {
      setWork({ label: files.length > 1 ? `正在讀取 ${index + 1}／${files.length} 份…` : '正在讀取 PDF…', percent: null });
      try {
        const lock = await readLock(file, signal);
        if (lock === 'none') problems.push(`${file.name}：沒有密碼，不用解除`);
        else setEntries((current) => [...current, { id: ++nextId.current, file, lock, result: null, error: '' }]);
      } catch (failure) {
        if (signal.aborted) return;
        problems.push(errorMessage(failure, `${file.name}：無法讀取`));
      }
    }
    setWork(null);
    setError(problems.join('\n'));
  }

  async function unlock() {
    const signal = begin();
    let done = 0;
    let wrong = 0;
    for (const [index, { id, file }] of waiting.entries()) {
      const show = (percent: number) => {
        if (!signal.aborted) setWork({ label: waiting.length > 1 ? `正在解除 ${index + 1}／${waiting.length} 份…` : '正在解除密碼…', percent: Math.round(((index + percent / 100) / waiting.length) * 100) });
      };
      show(0);
      let patch: Partial<Entry>;
      try {
        const { buffer, pageCount, signed = false, limited = false } = await runPdf({ type: 'unlock', file, password }, signal, show);
        const output = new File([buffer], file.name.replace(/(\.pdf)?$/i, '-unlocked.pdf'), { type: 'application/pdf' });
        patch = { result: { file: output, pages: pageCount, signed, limited }, error: '' };
        done++;
      } catch (failure) {
        // 一份打不開，不影響其他的。
        if (signal.aborted) return;
        patch = { error: withoutName(errorMessage(failure, '無法解除密碼'), file) };
        wrong++;
      }
      setEntries((current) => current.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
    }
    setWork(null);
    setMessage([done && `已解除 ${done} 份`, wrong && `${wrong} 份沒有成功，可以換密碼再試`].filter(Boolean).join('，'));
  }

  function remove(removed: Entry[], note: string) {
    setEntries(entries.filter((entry) => !removed.includes(entry)));
    setMessage(note);
    setError('');
  }

  const results = () => {
    const names = uniqueNames(ready.map(({ file }) => file.name));
    return ready.map(({ file }, index) => new File([file], names[index]!, { type: file.type }));
  };

  async function download() {
    if (ready.length === 1) return saveFile(ready[0]!.file);
    setWork({ label: '正在打包 ZIP…', percent: null });
    setError('');
    try {
      const zip = await zipBlobs(results().map((file) => ({ name: file.name, blob: file })));
      saveFile(new File([zip], 'unlocked-pdf.zip', { type: zip.type }));
    } catch {
      setError('無法打包 ZIP，請逐份下載');
    } finally {
      setWork(null);
    }
  }

  const count = `${entries.length} 份 PDF，共 ${formatBytes(entries.reduce((sum, { file }) => sum + file.size, 0))}`;
  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits={`每份最大 100 MB，一次最多 ${PDF_UNLOCK_MAX_FILES} 份`} maxBytes={PDF_STAMP_MAX_BYTES} multiple
        disabled={busy} current={entries.length ? count : undefined} onFiles={(files) => void addFiles(files)} />
      {asks && (
        <section className="panel" aria-label="密碼">
          <form id={formId} className="pdf-protect" onSubmit={(event) => {
            event.preventDefault();
            if (!busy && !missing) void unlock();
          }}>
            <label className="field">
              <span className="field__label">{waiting.length > 1 ? '密碼（每一份都用這個試）' : '密碼'}</span>
              <input className="field__input" type={shown ? 'text' : 'password'} value={password} disabled={busy}
                autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                onChange={(event) => {
                  setPassword(event.currentTarget.value);
                  setMessage('');
                }} />
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={shown} onChange={(event) => setShown(event.currentTarget.checked)} />
              顯示密碼
            </label>
            <p className="field__hint">
              {waiting.every(({ lock }) => lock !== 'password')
                ? '這份檔案不用密碼就能看，但限制了列印或編輯。要輸入設定限制的人用的密碼才能解除。'
                : '帳單與薪資單的密碼多半寫在寄來的信裡。要知道密碼才能解除，忘記密碼的檔案這裡也打不開。'}
            </p>
          </form>
        </section>
      )}
      {entries.length > 0 && (
        <section className="panel queue" aria-label="PDF 清單" aria-busy={busy}>
          <ListTools count={ready.length ? `已解除 ${ready.length}／${entries.length} 份` : `${entries.length} 份要解除`} disabled={busy} onClear={() => remove(entries, '')} />
          <ul className="task-list">
            {entries.map((entry) => {
              const { id, file, lock, result, error: problem } = entry;
              return (
                <li key={id} className="task-card task-card--plain">
                  <div className="task-card__body">
                    <div className="task-card__top">
                      <strong className="task-card__name" title={file.name}>{file.name}</strong>
                      <span className="task-card__dims">{[result?.pages && `${result.pages} 頁`, formatBytes(file.size)].filter(Boolean).join(' · ')}</span>
                    </div>
                    <div className="badges">
                      <span className={`badge ${result ? 'badge--ok' : 'badge--info'}`}>{result ? '已解除' : LOCKS[lock]}</span>
                      {result?.signed && <span className="badge badge--warn">數位簽章會失效</span>}
                    </div>
                    {problem && <p className="task-card__error">{problem}</p>}
                  </div>
                  <div className="task-card__actions">
                    {result && entries.length > 1 && (
                      <button type="button" className="btn btn--secondary" aria-label={`下載 ${result.file.name}`} onClick={() => saveFile(result.file)}>下載</button>
                    )}
                    <button type="button" className="btn btn--ghost" disabled={busy} aria-label={`移除 ${file.name}`}
                      onClick={() => remove([entry], `已移除 ${file.name}`)}>移除</button>
                  </div>
                </li>
              );
            })}
          </ul>
          {ready.some(({ limited }) => limited) && (
            <p className="alert alert--note">原本的檔案限制列印、複製或修改，解除後就沒有限制。請先確認你可以這樣做。</p>
          )}
        </section>
      )}
      {entries.length || work ? (
        <ActionBar error={error} progress={work?.percent} status={work?.label ?? (message || (missing ? '請輸入密碼' : waiting.length ? '按「解除密碼」開始' : '已解除，打開不用再輸入密碼'))}>
          {busy && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {!busy && ready.length > 0 && <ContinueButton onUse={(deliver) => deliver(...results())} />}
          {!busy && ready.length > 0 && (
            <button type="button" className={`btn ${waiting.length ? 'btn--secondary' : 'btn--primary'}`} onClick={() => void download()}>
              {ready.length === 1 ? '下載 PDF' : waiting.length ? `下載 ${ready.length} 份（ZIP）` : '下載全部（ZIP）'}
            </button>
          )}
          {waiting.length > 0 && (
            <button type={asks ? 'submit' : 'button'} form={asks ? formId : undefined} className="btn btn--primary" disabled={busy || missing}
              onClick={asks ? undefined : () => void unlock()}>
              {waiting.length > 1 ? `解除密碼（${waiting.length} 份）` : '解除密碼'}
            </button>
          )}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error merge-errors">{error}</p>}
    </>
  );
}
