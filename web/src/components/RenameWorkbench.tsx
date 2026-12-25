import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { describeMoment } from '../lib/file-info';
import { DATE_FORMATS, readMoment, writeDate, type DateFormat, type MomentSource } from '../lib/file-moment';
import { formatBytes } from '../lib/format';
import { DEFAULT_RULE, planNames, sortItems, TOKENS, type RenameItem, type RenameOrder, type RenameRule, type Token } from '../lib/rename';
import { saveFile } from '../lib/save-file';
import type { MediaWasmEngine } from '../lib/wasm-client';
import { currentWasmUrl } from '../lib/wasm-url';
import { ZIP_MAX_BYTES, zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { NumberField } from './NumberField';
import { ListTools } from './SortableCards';
import { useEntry, usePresets } from './ToolPane';

const MAX_FILES = 500;
/** 檔案清單以外還要留一點空間記錄檔名。 */
const MAX_BYTES = ZIP_MAX_BYTES - 1024 * 1024;
const ORDERS: ReadonlyArray<{ id: RenameOrder; label: string }> = [
  { id: 'name', label: '依原檔名' }, { id: 'oldest', label: '依日期，舊的在前' }, { id: 'newest', label: '依日期，新的在前' }, { id: 'added', label: '依加入的順序' },
];
const SOURCES: Record<MomentSource, string> = { taken: '拍攝時間', name: '檔名裡的日期', file: '修改時間' };
const DIGITS = [2, 3, 4, 5];

type Entry = RenameItem & { id: number };
type Work = { label: string; percent: number };

/** 依日期、編號或自訂文字，一次改好很多檔案的名稱。 */
export default function RenameWorkbench() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [rule, setRule] = useState<RenameRule>(DEFAULT_RULE);
  const [order, setOrder] = useState<RenameOrder>('name');
  const [work, setWork] = useState<Work | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const engine = useRef<Promise<MediaWasmEngine>>(undefined);
  const running = useRef<AbortController | null>(null);
  const nextId = useRef(0);
  const busy = work !== null;

  useEffect(() => () => running.current?.abort(), []);

  useEntry(busy, usePresets({
    number: (on) => change({ pattern: on ? '{原檔名}_{編號}' : DEFAULT_RULE.pattern }), date: () => change({ pattern: DEFAULT_RULE.pattern }),
  }, entries.length > 0));

  const sorted = useMemo(() => sortItems(entries, order), [entries, order]);
  const plans = useMemo(() => planNames(sorted, rule), [sorted, rule]);
  const repeated = plans.filter((plan) => plan.repeated).length;
  const changed = sorted.filter(({ file }, index) => plans[index]!.name !== file.name).length;
  const undated = entries.filter(({ moment }) => moment.from === 'file').length;
  const usesDate = /\{(日期|時間)\}/.test(rule.pattern);
  const usesNumber = rule.pattern.includes('{編號}');
  const totalBytes = entries.reduce((sum, { file }) => sum + file.size, 0);
  const problem = !rule.pattern.trim() ? '請輸入新檔名的格式'
    : totalBytes > MAX_BYTES && entries.length > 1 ? `合計 ${formatBytes(totalBytes)}，超過 ZIP 的上限 4 GB，請分次處理` : '';

  function change(patch: Partial<RenameRule>) {
    setRule({ ...rule, ...patch });
    setMessage('');
    setError('');
  }

  /** 把代號放到游標的位置；緊接在另一個代號後面時，中間加底線才分得開。 */
  function insert(token: Token) {
    const input = field.current!;
    const [from, to] = [input.selectionStart ?? rule.pattern.length, input.selectionEnd ?? rule.pattern.length];
    const text = `${rule.pattern[from - 1] === '}' ? '_' : ''}{${token}}`;
    change({ pattern: rule.pattern.slice(0, from) + text + rule.pattern.slice(to) });
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(from + text.length, from + text.length);
    });
  }

  /** 做一件可以取消的事；取消時回傳 null。 */
  async function run<T>(label: string, task: (signal: AbortSignal, report: (percent: number) => void) => Promise<T>): Promise<T | null> {
    const controller = running.current = new AbortController();
    setWork({ label, percent: 0 });
    setError('');
    setMessage('');
    try {
      return await task(controller.signal, (percent) => {
        if (!controller.signal.aborted) setWork({ label, percent: Math.round(percent) });
      });
    } catch (failure) {
      if (controller.signal.aborted) setMessage('已取消');
      else setError(errorMessage(failure, '無法完成，請重試'));
      return null;
    } finally {
      if (running.current === controller) setWork(null);
    }
  }

  async function addFiles(files: File[]) {
    if (entries.length + files.length > MAX_FILES) return setError(`一次最多 ${MAX_FILES} 個檔案`);
    const added = await run('正在讀取日期…', async (signal, report) => {
      engine.current ??= import('../lib/wasm-client').then(({ MediaWasmEngine: Engine }) => Engine.load(currentWasmUrl()));
      const wasm = await engine.current;
      const found: Entry[] = [];
      for (const file of files) {
        signal.throwIfAborted();
        found.push({ id: ++nextId.current, file, moment: await readMoment(file, (bytes) => wasm.inspectImage(bytes)) });
        report((100 * found.length) / files.length);
      }
      return found;
    });
    if (added) setEntries((current) => [...current, ...added]);
  }

  /** 內容沒有動，只是換了名稱；修改時間也保留。 */
  const renamed = () => sorted.map(({ file }, index) => new File([file], plans[index]!.name, { type: file.type, lastModified: file.lastModified }));

  async function download() {
    const files = renamed();
    if (files.length === 1) {
      saveFile(files[0]!);
      return setMessage('已下載');
    }
    const zip = await run('正在打包…', (signal, onProgress) => (
      zipBlobs(files.map((file) => ({ name: file.name, blob: file, modified: file.lastModified })), { onProgress, signal })));
    if (!zip) return;
    saveFile(new File([zip], 'renamed.zip', { type: 'application/zip' }));
    setMessage(`已下載 ${files.length} 個檔案`);
  }

  const example = sorted[0]?.moment.date ?? new Date();

  return (
    <>
      <Hero tool="rename">依拍攝日期、編號或自訂文字，一次改好很多檔案的名稱。內容完全不變。</Hero>
      <FilePicker what="檔案" asIs accept="" accepts={() => true} formats="照片、影片、聲音、PDF 與其他檔案" limits={`一次最多 ${MAX_FILES} 個`} multiple disabled={busy}
        current={entries.length ? `已加入 ${entries.length} 個檔案（${formatBytes(totalBytes)}）` : undefined} onFiles={(files) => void addFiles(files)} />
      {entries.length > 0 && (
        <>
          <section className="panel rename-rule" aria-label="新檔名">
            <label className="field">
              <span className="field__label">新檔名</span>
              <input ref={field} className="field__input" type="text" value={rule.pattern} disabled={busy} autoComplete="off" autoCapitalize="none" spellCheck={false}
                aria-invalid={!rule.pattern.trim()} onChange={(event) => change({ pattern: event.currentTarget.value })} />
            </label>
            <div className="rename-tokens" role="group" aria-label="放入代號">
              {TOKENS.map((token) => (
                <button key={token} type="button" className="btn btn--secondary" disabled={busy} aria-label={`放入${token}`} onClick={() => insert(token)}>＋{token}</button>
              ))}
            </div>
            <p className="field__hint">直接打字就是固定的文字，例如「京都旅行_{'{'}編號{'}'}」。</p>
            {(usesNumber || usesDate) && <div className="field-grid">
              {usesNumber && (
                <label className="field">
                  <span className="field__label">編號順序</span>
                  <select className="field__input" value={order} disabled={busy} onChange={(event) => {
                    setOrder(event.currentTarget.value as RenameOrder);
                    change({});
                  }}>
                    {ORDERS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
              )}
              {usesDate && (
                <label className="field">
                  <span className="field__label">日期寫法</span>
                  <select className="field__input" value={rule.dateFormat} disabled={busy} onChange={(event) => change({ dateFormat: event.currentTarget.value as DateFormat })}>
                    {DATE_FORMATS.map(({ id }) => <option key={id} value={id}>{writeDate(example, id)}{id === 'roc' ? '（民國）' : ''}</option>)}
                  </select>
                </label>
              )}
            </div>}
            <Fold title="更多設定" value={[
              usesNumber && `從 ${rule.start} 號開始`, rule.find && `換掉「${rule.find}」`, rule.lowerExtension && '副檔名改成小寫',
            ].filter(Boolean).join('、') || '不使用'}>
              <div className="field-grid">
                {usesNumber && (
                  <>
                    <NumberField id="rename-start" label="從幾號開始" value={rule.start} min={0} max={99999} disabled={busy} onChange={(start) => change({ start })} />
                    <label className="field">
                      <span className="field__label">編號位數</span>
                      <select className="field__input" value={rule.digits} disabled={busy} onChange={(event) => change({ digits: Number(event.currentTarget.value) })}>
                        <option value={0}>自動</option>
                        {DIGITS.map((digits) => <option key={digits} value={digits}>{'1'.padStart(digits, '0')}</option>)}
                      </select>
                    </label>
                  </>
                )}
                <label className="field">
                  <span className="field__label">把原檔名裡的</span>
                  <input className="field__input" type="text" value={rule.find} disabled={busy} autoComplete="off" placeholder="例如 IMG_"
                    onChange={(event) => change({ find: event.currentTarget.value })} />
                </label>
                <label className="field">
                  <span className="field__label">換成</span>
                  <input className="field__input" type="text" value={rule.replacement} disabled={busy} autoComplete="off" placeholder="空白就是刪掉"
                    onChange={(event) => change({ replacement: event.currentTarget.value })} />
                </label>
              </div>
              {rule.find && !rule.pattern.includes('{原檔名}') && <p className="field__hint">新檔名要放入「原檔名」才看得到替換的結果。</p>}
              <label className="checkbox-row">
                <input type="checkbox" checked={rule.lowerExtension} disabled={busy} onChange={(event) => change({ lowerExtension: event.currentTarget.checked })} />
                副檔名改成小寫（JPG 變 jpg）
              </label>
            </Fold>
            {usesDate && undated > 0 && <p className="alert alert--note">有 {undated} 個檔案沒有拍攝時間，改用檔案的修改時間，可能是下載或傳送的那天。</p>}
            {repeated > 0 && <p className="alert alert--note">有 {repeated} 個檔案會同名，後面加上了 (2)、(3)。放入「編號」就不會重複。</p>}
          </section>
          <section className="panel" aria-label="檔案">
            <ListTools count={`${entries.length} 個檔案`} disabled={busy} onClear={() => { setEntries([]); change({}); }} />
            <ol className="download-list rename-list">
              {sorted.map(({ id, file, moment }, index) => (
                <li key={id}>
                  <span className="download-list__file">
                    <strong>{plans[index]!.name}</strong>
                    <span className="muted">{file.name}</span>
                    {usesDate && <span className="muted">{SOURCES[moment.from]} {describeMoment(moment.date)}</span>}
                  </span>
                  <button type="button" className="btn btn--ghost" disabled={busy} aria-label={`移除 ${file.name}`}
                    onClick={() => { setEntries(entries.filter((entry) => entry.id !== id)); setMessage(''); }}>移除</button>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
      {entries.length > 0 || busy ? (
        <ActionBar error={error || problem} progress={work && work.percent}
          status={work ? work.label : message || (changed ? `會改 ${changed} 個檔案的名稱` : '名稱都和原本一樣')}>
          {work && <button type="button" className="btn btn--secondary" onClick={() => running.current?.abort()}>取消</button>}
          {!busy && !problem && changed > 0 && <ContinueButton onUse={(deliver) => deliver(...renamed())} />}
          <button type="button" className="btn btn--primary" disabled={busy || problem !== '' || !changed} onClick={() => void download()}>
            {entries.length > 1 ? `下載 ${entries.length} 個檔案（ZIP）` : '下載'}
          </button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
