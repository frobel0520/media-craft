import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes, formatSavings, uniqueNames } from '../lib/format';
import { measureGzipSize } from '../lib/gzip-size';
import { DEFAULT_SVG_SETTINGS, SVG_DECIMAL_CHOICES, type SvgSettings } from '../lib/svg-settings';
import type { SvgCleanReport } from '../types';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { SvgPreviewModal } from './SvgPreviewModal';

interface SvgWorkbenchProps {
  wasmReady: boolean;
  cleanSvg: (buffer: ArrayBuffer, settings: SvgSettings) => Promise<{ buffer: ArrayBuffer; report: SvgCleanReport }>;
  buildZip: (files: Array<{ name: string; buffer: ArrayBuffer }>) => Promise<ArrayBuffer>;
}

interface SvgResult {
  blob: Blob;
  url: string;
  fileName: string;
  report: SvgCleanReport;
  gzipBytes: { input: number; output: number } | null;
}

interface SvgTask {
  id: string;
  file: File;
  status: 'processing' | 'done' | 'error';
  result: SvgResult | null;
  error: string | null;
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;

function cleanFileName(name: string): string {
  return `${name.replace(/\.svg$/i, '')}-clean.svg`;
}

function triggerDownload(url: string, fileName: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
}

export function SvgWorkbench({ wasmReady, cleanSvg, buildZip }: SvgWorkbenchProps) {
  const [settings, setSettings] = useState<SvgSettings>(DEFAULT_SVG_SETTINGS);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<SvgTask[]>([]);
  const [zipping, setZipping] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const tasksRef = useRef<SvgTask[]>([]);
  tasksRef.current = tasks;
  // 連續切換選項時，只採用最後一次設定的結果。
  const revisionRef = useRef(0);
  const closePreview = useCallback(() => setPreviewId(null), []);

  useEffect(() => {
    return () => {
      for (const task of tasksRef.current) {
        if (task.result) URL.revokeObjectURL(task.result.url);
      }
    };
  }, []);

  const runTask = async (task: SvgTask, nextSettings: SvgSettings) => {
    const revision = revisionRef.current;
    try {
      const input = await task.file.arrayBuffer();
      const inputGzip = await measureGzipSize(input);
      const { buffer, report } = await cleanSvg(input, nextSettings);
      const outputGzip = await measureGzipSize(buffer);
      if (revision !== revisionRef.current) return;
      const blob = new Blob([buffer], { type: 'image/svg+xml' });
      const result: SvgResult = {
        blob,
        url: URL.createObjectURL(blob),
        fileName: cleanFileName(task.file.name),
        report,
        gzipBytes: inputGzip === null || outputGzip === null ? null : { input: inputGzip, output: outputGzip },
      };
      setTasks((prev) =>
        prev.map((item) => {
          if (item.id !== task.id) return item;
          if (item.result) URL.revokeObjectURL(item.result.url);
          return { ...item, status: 'done', result, error: null };
        }),
      );
    } catch (err) {
      if (revision !== revisionRef.current) return;
      const message = errorMessage(err, '無法清理這個 SVG，請重試');
      setTasks((prev) => prev.map((item) => (item.id === task.id ? { ...item, status: 'error', error: message } : item)));
    }
  };

  const addFiles = (files: File[]) => {
    setNotice(null);
    const created: SvgTask[] = files.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      file,
      status: 'processing',
      result: null,
      error: null,
    }));
    setTasks((prev) => [...created, ...prev]);
    for (const task of created) void runTask(task, settings);
  };

  const updateSettings = (change: Partial<SvgSettings>) => {
    const next = { ...settings, ...change };
    setSettings(next);
    if (tasksRef.current.length === 0) return;
    revisionRef.current += 1;
    setTasks((prev) => prev.map((item) => ({ ...item, status: 'processing', error: null })));
    for (const task of tasksRef.current) void runTask(task, next);
  };

  const removeTask = (id: string) => {
    setTasks((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.result) URL.revokeObjectURL(target.result.url);
      return prev.filter((item) => item.id !== id);
    });
  };

  const clearAll = () => {
    for (const { result } of tasks) if (result) URL.revokeObjectURL(result.url);
    setTasks([]);
    setNotice(null);
  };

  const done = tasks.filter((task) => task.status === 'done' && task.result);
  const totalIn = done.reduce((sum, task) => sum + (task.result?.report.inputBytes ?? 0), 0);
  const totalOut = done.reduce((sum, task) => sum + (task.result?.report.outputBytes ?? 0), 0);
  const previewTask = tasks.find((task) => task.id === previewId && task.result);

  const downloadZip = async () => {
    if (done.length === 0) return;
    setZipping(true);
    try {
      const names = uniqueNames(done.map((task) => task.result!.fileName));
      const files = await Promise.all(
        done.map(async (task, index) => ({ name: names[index], buffer: await task.result!.blob.arrayBuffer() })),
      );
      const zip = await buildZip(files);
      const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
      triggerDownload(url, 'media-craft-svg.zip');
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setNotice(errorMessage(err, '無法打包 ZIP，請逐一下載'));
    } finally {
      setZipping(false);
    }
  };

  const failed = tasks.filter(({ status }) => status === 'error').length;

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">SVG 清理與壓縮</h1>
        <p className="hero__desc">
          移除 SVG 裡的腳本、外部連結、編輯器資料與註解，圖形保持不變，檔案也會變小。檔案不會離開你的裝置。
        </p>
      </section>

      <FilePicker what="SVG" accept="image/svg+xml,.svg" formats="SVG" limits="單檔最大 20 MB" maxBytes={MAX_FILE_BYTES} multiple
        inputId="svg-file-picker" loading={!wasmReady} current={tasks.length ? `已加入 ${tasks.length} 個 SVG` : undefined}
        onFiles={addFiles} />

      <section className="panel controls" aria-label="SVG 清理設定">
        <div className="svg-options">
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={settings.collapseWhitespace}
              onChange={(e) => updateSettings({ collapseWhitespace: e.target.checked })}
            />
            <span>移除標籤之間的空白與換行（文字內容不受影響）</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={settings.dropRootSize}
              onChange={(e) => updateSettings({ dropRootSize: e.target.checked })}
            />
            <span>移除固定寬高，改由網頁決定大小（有 viewBox 才會移除）</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={settings.dropDescriptions}
              onChange={(e) => updateSettings({ dropDescriptions: e.target.checked })}
            />
            <span>移除標題與說明（螢幕報讀軟體會讀不到圖片名稱）</span>
          </label>
          <div className="field svg-options__decimals">
            <label className="field__label" htmlFor="svg-decimals">
              小數位數
            </label>
            <select
              id="svg-decimals"
              className="field__input"
              value={settings.decimals ?? 'keep'}
              onChange={(e) => updateSettings({ decimals: e.target.value === 'keep' ? null : Number(e.target.value) })}
            >
              {SVG_DECIMAL_CHOICES.map(({ value, label }) => (
                <option key={label} value={value ?? 'keep'}>
                  {label}
                </option>
              ))}
            </select>
            <p className="field__hint">位數越少檔案越小，太少圖形會變形，請按「比較」確認。</p>
          </div>
        </div>
        <Fold title="一律移除的內容" value="腳本、外部連結、註解與編輯器資料">
          <p className="muted svg-policy">
            &lt;script&gt;、&lt;foreignObject&gt;、on* 事件、javascript: 連結、外部圖片與樣式（含 @import）、DOCTYPE 與實體、註解、&lt;metadata&gt;，以及 Inkscape、Sodipodi 等編輯器的資料。檔案內的 #id 引用與內嵌圖片（PNG、JPEG、GIF、WebP、AVIF）會保留。
          </p>
        </Fold>
      </section>

      {tasks.length > 0 && (
        <section className="panel queue" aria-label="SVG 清單">
          <div className="queue__bar">
            <strong>共 {tasks.length} 個 SVG</strong>
            <button type="button" className="btn btn--ghost" onClick={clearAll}>清空</button>
          </div>

          <ul className="task-list">
            {tasks.map((task) => {
              const report = task.result?.report;
              const savings = report ? formatSavings(report.inputBytes, report.outputBytes) : null;
              return (
                <li key={task.id} className="task-card" data-testid="svg-task">
                  {task.result ? (
                    <img
                      src={task.result.url}
                      alt={`${task.file.name} 清理後預覽`}
                      className="task-card__thumb task-card__thumb--contain"
                    />
                  ) : (
                    <div className="task-card__thumb" aria-hidden="true" />
                  )}
                  <div className="task-card__body">
                    <div className="task-card__top">
                      <strong className="task-card__name">{task.file.name}</strong>
                      <span className="task-card__dims">{formatBytes(task.file.size)}</span>
                    </div>
                    {report && savings && (
                      <div className="badges">
                        <span className={`badge ${savings.reduced ? 'badge--ok' : 'badge--info'}`}>
                          輸出 {formatBytes(report.outputBytes)}（{savings.label}）
                        </span>
                        {task.result?.gzipBytes && (
                          <span className="badge badge--info" title="網站以 gzip 傳送時的大小">
                            gzip {formatBytes(task.result.gzipBytes.input)} → {formatBytes(task.result.gzipBytes.output)}
                          </span>
                        )}
                        {report.removedActive > 0 && (
                          <span className="badge badge--warn">已移除腳本 {report.removedActive} 處</span>
                        )}
                        {report.removedExternal > 0 && (
                          <span className="badge badge--warn">已移除外部連結 {report.removedExternal} 處</span>
                        )}
                        {report.removedMetadata > 0 && (
                          <span className="badge badge--info">已移除多餘資料 {report.removedMetadata} 處</span>
                        )}
                        {report.removedActive + report.removedExternal === 0 && (
                          <span className="badge badge--ok">沒有腳本或外部連結</span>
                        )}
                        {!report.hasViewBox && <span className="badge badge--info">沒有 viewBox，縮放時可能被裁切</span>}
                      </div>
                    )}
                    {task.status === 'processing' && <span className="muted">清理中…</span>}
                    {task.error && (
                      <p className="task-card__error" role="alert">
                        {task.error}
                      </p>
                    )}
                  </div>
                  <div className="task-card__actions">
                    {task.result && (
                      <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={() => setPreviewId(task.id)}
                        aria-label={`比較 ${task.file.name}`}
                      >
                        比較
                      </button>
                    )}
                    {task.result && (
                      <button
                        type="button"
                        className="btn btn--primary"
                        onClick={() => triggerDownload(task.result!.url, task.result!.fileName)}
                      >
                        下載 SVG
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn--ghost"
                      onClick={() => removeTask(task.id)}
                      aria-label={`移除 ${task.file.name}`}
                    >
                      ✕
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {tasks.length > 0 && (
        <ActionBar error={notice} status={
          <>
            <strong>已完成 {done.length}／{tasks.length} 個{failed > 0 && `，${failed} 個無法處理`}</strong>
            {done.length > 0 && (
              <span className="muted">{formatBytes(totalIn)} → {formatBytes(totalOut)}（{formatSavings(totalIn, totalOut).label}）</span>
            )}
          </>
        }>
          {done.length > 0 && <ContinueButton onUse={(deliver) => {
            const names = uniqueNames(done.map(({ result }) => result!.fileName));
            deliver(...done.map(({ result }, index) => new File([result!.blob], names[index], { type: result!.blob.type })));
          }} />}
          {done.length > 0 && <button type="button" className="btn btn--primary" disabled={zipping}
            onClick={() => (done.length === 1 ? triggerDownload(done[0].result!.url, done[0].result!.fileName) : void downloadZip())}>
            {zipping ? '打包中…' : done.length > 1 ? '下載全部（ZIP）' : '下載 SVG'}
          </button>}
        </ActionBar>
      )}

      {previewTask?.result && (
        <SvgPreviewModal
          fileName={previewTask.file.name}
          original={previewTask.file}
          cleanedUrl={previewTask.result.url}
          cleanedBytes={previewTask.result.report.outputBytes}
          onClose={closePreview}
        />
      )}
    </>
  );
}
