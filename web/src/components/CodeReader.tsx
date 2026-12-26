import { useEffect, useRef, useState } from 'react';
import type { FoundCode } from '../lib/code-read';
import { kindName, readContent, type CodeContent } from '../lib/code-content';
import { PHOTO_ACCEPT, PHOTO_FORMATS } from '../lib/file-accept';
import { infoCsv } from '../lib/file-info';
import { PHOTO_LIMITS, PHOTO_MAX_BYTES } from '../lib/photo-limits';
import { saveFile } from '../lib/save-file';
import { currentWasmUrl } from '../lib/wasm-url';
import type { CodeRequest, CodeResponse } from '../workers/code.worker';
import { ActionBar } from './ActionBar';
import { FilePicker } from './FilePicker';
import { Hero } from './Hero';
import { ListTools } from './SortableCards';

const MAX_FILES = 50;
const BROKEN = '記憶體不足，請重新整理頁面後再試';

type ReadCode = FoundCode & { content: CodeContent };
type Entry = { id: number; file: File; codes: ReadCode[]; done?: boolean; error?: string };

/** 照片與找到的碼。一張裡有好幾個時標上號碼，才知道哪一個是哪一個。 */
function MarkedPhoto({ file, codes }: { file: File; codes: readonly ReadCode[] }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return (
    <div className="code-photo">
      {url && <img src={url} alt={file.name} />}
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        {codes.map(({ corners }, index) => <polygon key={index} points={corners.map(({ x, y }) => `${x},${y}`).join(' ')} />)}
      </svg>
      {codes.length > 1 && codes.map(({ corners: [a, , c] }, index) => (
        <span key={index} aria-hidden="true" style={{ left: `${(a.x + c.x) * 50}%`, top: `${(a.y + c.y) * 50}%` }}>{index + 1}</span>
      ))}
    </div>
  );
}

/** 讀出圖片裡的 QR Code 與一維條碼。 */
export default function CodeReader() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const worker = useRef<Worker | null>(null);
  const nextId = useRef(0);
  const unread = entries.find(({ done }) => !done);
  const readCount = entries.filter(({ done }) => done).length;
  const all = entries.flatMap(({ file, codes }) => codes.map((code) => ({ file, ...code })));
  const only = all.length === 1 ? all[0]! : null;

  useEffect(() => () => {
    worker.current?.terminate();
    worker.current = null;
  }, []);

  useEffect(() => {
    if (!unread) return;
    const { id, file } = unread;
    const reader = worker.current ??= new Worker(new URL('../workers/code.worker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    const update = (result: Partial<Entry>) => {
      settled = !!result.done;
      setEntries((previous) => previous.map((entry) => (entry.id === id ? { ...entry, ...result } : entry)));
    };
    reader.onmessage = ({ data }: MessageEvent<CodeResponse>) => update(
      'error' in data ? { error: data.error, done: true } : { codes: data.codes.map((code) => ({ ...code, content: readContent(code) })), done: data.done },
    );
    reader.onerror = () => {
      reader.terminate();
      worker.current = null;
      update({ error: BROKEN, done: true });
    };
    const request: CodeRequest = { file, wasmUrl: currentWasmUrl() };
    reader.postMessage(request);
    return () => {
      if (settled) return;
      // 還沒讀完就移除了，不等它。
      reader.terminate();
      worker.current = null;
    };
  }, [unread?.id]);

  function addFiles(files: File[]) {
    if (entries.length + files.length > MAX_FILES) return setError(`一次最多 ${MAX_FILES} 張圖片`);
    setError('');
    setNote('');
    setEntries([...entries, ...files.map((file) => ({ id: ++nextId.current, file, codes: [] }))]);
  }

  async function copy(text: string, done: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNote(done);
    } catch {
      setNote('瀏覽器不允許複製，請直接選取文字');
    }
  }

  function download() {
    const csv = infoCsv(all.map(({ file, kind, text, content }) => ({
      name: file.name, rows: [{ label: '種類', value: kindName(kind) }, { label: '類型', value: content.name }, { label: '內容', value: text }],
    })));
    // 開頭加上標記，Excel 才會用正確的編碼打開中文。
    saveFile(new File(['\ufeff', csv], 'codes.csv', { type: 'text/csv' }));
  }

  const copyLabel = ({ copy: { what } }: CodeContent) => `複製${what ?? '內容'}`;
  const copyOne = ({ content }: ReadCode) => copy(content.copy.text, `已複製${content.copy.what ?? '內容'}`);
  const status = unread ? `讀取中 ${readCount + 1}／${entries.length}` : note || (all.length ? `找到 ${all.length} 個` : '沒有找到 QR Code 或條碼');

  return (
    <>
      <Hero tool="code-reader">從截圖或照片讀出 QR Code 與條碼的內容，可以複製或開啟網址。</Hero>
      <FilePicker what="圖片" accept={PHOTO_ACCEPT} formats={PHOTO_FORMATS} multiple maxBytes={PHOTO_MAX_BYTES} limits={`一次最多 ${MAX_FILES} 張，單張${PHOTO_LIMITS}`}
        current={entries.length ? `已加入 ${entries.length} 張圖片` : undefined} onFiles={addFiles} />
      {entries.length > 0 ? (
        <>
          <section className="panel" aria-label="讀到的內容">
            <ListTools count={`${entries.length} 張圖片`} disabled={false} onClear={() => { setEntries([]); setNote(''); }} />
            <ul className="info-list">
              {entries.map(({ id, file, codes, done, error: failed }) => (
                <li key={id}>
                  <div className="code-entry__head">
                    <h2 className="info-list__name">{file.name}</h2>
                    <button type="button" className="btn btn--ghost" aria-label={`移除 ${file.name}`} onClick={() => setEntries(entries.filter((entry) => entry.id !== id))}>移除</button>
                  </div>
                  <div className="code-entry">
                    <MarkedPhoto file={file} codes={codes} />
                    <div>
                      {failed && <p className="alert alert--error">{failed}</p>}
                      {done && !failed && codes.length === 0 && <p className="alert alert--note">這張沒有找到 QR Code 或條碼。請拍近一點、對準焦距，並讓整個碼都在畫面裡，四周留一點空白。</p>}
                      {codes.map((code, index) => (
                        <section key={index} className="code-result" aria-label={codes.length > 1 ? `第 ${index + 1} 個：${code.content.name}` : code.content.name}>
                          <h3>{codes.length > 1 && <span className="code-result__number">{index + 1}</span>}{code.content.name}<small>{kindName(code.kind)}</small></h3>
                          <dl>
                            {code.content.rows.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
                          </dl>
                          {code.content.note && <p className="alert alert--note">{code.content.note}</p>}
                          <div className="code-result__buttons">
                            {code.content.link && (
                              <a className="btn btn--secondary" href={code.content.link.url} target="_blank" rel="noopener noreferrer nofollow">開啟 {code.content.link.site}</a>
                            )}
                            {!only && <button type="button" className="btn btn--secondary" onClick={() => void copyOne(code)}>{copyLabel(code.content)}</button>}
                          </div>
                        </section>
                      ))}
                      {!done && <p className="field__hint" role="status">{codes.length ? '還在找其他的…' : '讀取中…'}</p>}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <ActionBar error={error} status={status}>
            {all.length > 1 && <button type="button" className="btn btn--secondary" disabled={!!unread} onClick={download}>下載 CSV</button>}
            {only
              ? <button type="button" className="btn btn--primary" onClick={() => void copyOne(only)}>{copyLabel(only.content)}</button>
              : (
                <button type="button" className="btn btn--primary" disabled={!!unread || !all.length}
                  onClick={() => void copy(all.map(({ content }) => content.copy.text).join('\n'), `已複製 ${all.length} 個內容`)}>全部複製</button>
              )}
          </ActionBar>
        </>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
