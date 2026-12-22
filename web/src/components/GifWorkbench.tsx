import { useEffect, useRef, useState } from 'react';
import { formatBytes, formatSavings } from '../lib/format';
import { startGifJob, type GifJob } from '../lib/gif-job';
import type { GifInfo, GifSettings } from '../lib/gif-target';

interface GifWorkbenchProps {
  wasmReady: boolean;
  wasmUrl: string;
  optimize: (buffer: ArrayBuffer) => Promise<ArrayBuffer>;
}

type Mode = 'lossless' | 'target' | 'custom';

interface Source {
  file: File;
  url: string;
  info: GifInfo | null;
}

interface Output {
  blob: Blob;
  url: string;
  fileName: string;
  info: GifInfo | null;
  /** 有損壓縮才有：實際採用的設定，以及是否壓到目標大小。 */
  applied: { settings: GifSettings; reached: boolean } | null;
}

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MIB = 1024 * 1024;

const MODES: ReadonlyArray<{ id: Mode; title: string; desc: string }> = [
  { id: 'lossless', title: '無損精簡', desc: '只整理資料區塊與註解，畫面完全不變' },
  { id: 'target', title: '指定大小', desc: '輸入上限，自動調整畫質與尺寸' },
  { id: 'custom', title: '自訂設定', desc: '自己選寬度、顏色數、影格與強度' },
];

const FRAME_CHOICES = [
  { value: 1, label: '保留全部影格' },
  { value: 2, label: '每 2 張留 1 張' },
  { value: 3, label: '每 3 張留 1 張' },
];

const STRENGTH_CHOICES = [
  { value: 0, label: '關閉' },
  { value: 6, label: '輕度' },
  { value: 12, label: '中度' },
  { value: 24, label: '強（可能出現色塊）' },
];

function saveFile(url: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
}

function describe(info: GifInfo): string {
  return `${info.width} × ${info.height} · ${info.frames} 張影格 · ${(info.durationMs / 1000).toFixed(1)} 秒`;
}

export function GifWorkbench({ wasmReady, wasmUrl, optimize }: GifWorkbenchProps) {
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const compressJob = useRef<GifJob | null>(null);
  const inspectJob = useRef<GifJob | null>(null);
  const urls = useRef(new Set<string>());
  const [source, setSource] = useState<Source | null>(null);
  const [output, setOutput] = useState<Output | null>(null);
  const [mode, setMode] = useState<Mode>('lossless');
  const [targetMb, setTargetMb] = useState('2');
  const [settings, setSettings] = useState<GifSettings>({ maxWidth: 480, colors: 128, frameStep: 1, tolerance: 6 });
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const createUrl = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    urls.current.add(url);
    return url;
  };

  const releaseUrl = (url: string | undefined) => {
    if (!url) return;
    URL.revokeObjectURL(url);
    urls.current.delete(url);
  };

  const stopCompressing = () => {
    generation.current++;
    compressJob.current?.cancel();
    compressJob.current = null;
  };

  useEffect(
    () => () => {
      stopCompressing();
      inspectJob.current?.cancel();
      for (const url of urls.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const replaceOutput = (next: Output | null) => {
    releaseUrl(output?.url);
    setOutput(next);
  };

  async function run(target: Source, nextMode: Mode): Promise<void> {
    stopCompressing();
    const current = generation.current;
    replaceOutput(null);
    setError(null);
    setAttempt(0);
    setBusy(true);
    try {
      const buffer = await target.file.arrayBuffer();
      let result: { buffer: ArrayBuffer; info: GifInfo | null; applied: Output['applied'] };
      if (nextMode === 'lossless') {
        result = { buffer: await optimize(buffer), info: target.info, applied: null };
      } else {
        const targetBytes = Math.round(Number(targetMb) * MIB);
        if (nextMode === 'target' && !(targetBytes >= 1024)) throw new Error('請輸入大於 0 的目標大小');
        const job = startGifJob(
          nextMode === 'target'
            ? { type: 'target', wasmUrl, buffer, targetBytes, frameStep: settings.frameStep }
            : { type: 'compress', wasmUrl, buffer, settings },
          (count) => {
            if (current === generation.current) setAttempt(count);
          },
        );
        compressJob.current = job;
        const finished = await job.result;
        if (finished.type !== 'compressed') throw new Error('無法壓縮這個 GIF');
        result = {
          buffer: finished.buffer,
          info: finished.info,
          applied: { settings: finished.settings, reached: finished.reached },
        };
      }
      if (current !== generation.current) return;
      const blob = new Blob([result.buffer], { type: 'image/gif' });
      const suffix = nextMode === 'lossless' ? 'optimized' : 'small';
      setOutput({
        blob,
        url: createUrl(blob),
        fileName: `${target.file.name.replace(/\.gif$/i, '')}-${suffix}.gif`,
        info: result.info,
        applied: result.applied,
      });
    } catch (failure) {
      if (current === generation.current) setError(failure instanceof Error ? failure.message : '無法最佳化 GIF');
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }

  async function openFile(file: File): Promise<void> {
    stopCompressing();
    inspectJob.current?.cancel();
    releaseUrl(source?.url);
    replaceOutput(null);
    if (!file.size || file.size > MAX_FILE_BYTES) {
      setSource(null);
      setBusy(false);
      setError('請選擇 32 MiB 以內的 GIF');
      return;
    }
    const opened: Source = { file, url: createUrl(file), info: null };
    setSource(opened);
    if (mode === 'lossless') {
      void run(opened, mode);
    } else {
      setError(null);
      setBusy(false);
    }
    try {
      const job = startGifJob({ type: 'inspect', wasmUrl, buffer: await file.arrayBuffer() });
      inspectJob.current = job;
      const inspected = await job.result;
      if (inspected.type === 'inspected') {
        setSource((latest) => (latest?.url === opened.url ? { ...latest, info: inspected.info } : latest));
      }
    } catch {
      // 只影響尺寸與影格數的顯示；真正無法處理時，壓縮步驟會顯示原因。
    }
  }

  const changeMode = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    stopCompressing();
    replaceOutput(null);
    setError(null);
    setBusy(false);
    if (next === 'lossless' && source) void run(source, next);
  };

  const cancel = () => {
    stopCompressing();
    setBusy(false);
  };

  const smaller = Boolean(source && output && output.blob.size < source.file.size);

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">GIF 最佳化</h1>
        <p className="hero__desc">
          可以不動畫面只精簡檔案，也可以指定大小上限，或自己調整寬度、顏色數與影格數。播放速度與循環設定不變。
        </p>
      </section>

      <section className="panel gif-controls" aria-label="GIF 最佳化" aria-busy={busy}>
        <div className="mode-switch mode-switch--three" role="radiogroup" aria-label="壓縮方式">
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={mode === item.id}
              className={`mode-card ${mode === item.id ? 'mode-card--active' : ''}`}
              onClick={() => changeMode(item.id)}
            >
              <strong>{item.title}</strong>
              <span>{item.desc}</span>
            </button>
          ))}
        </div>

        {mode !== 'lossless' && (
          <div className="controls-grid gif-controls__grid">
            {mode === 'target' && (
              <div className="field">
                <label className="field__label" htmlFor="gif-target">
                  檔案大小上限（MB）
                </label>
                <input
                  id="gif-target"
                  className="field__input"
                  type="number"
                  inputMode="decimal"
                  min={0.1}
                  max={32}
                  step={0.1}
                  value={targetMb}
                  onChange={(event) => setTargetMb(event.target.value)}
                />
              </div>
            )}
            {mode === 'custom' && (
              <>
                <div className="field">
                  <label className="field__label" htmlFor="gif-width">
                    最大寬度（像素，0 為不縮小）
                  </label>
                  <input
                    id="gif-width"
                    className="field__input"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={4096}
                    value={settings.maxWidth}
                    onChange={(event) =>
                      setSettings((prev) => ({ ...prev, maxWidth: Math.max(0, Math.round(Number(event.target.value)) || 0) }))
                    }
                  />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="gif-colors">
                    顏色數
                  </label>
                  <select
                    id="gif-colors"
                    className="field__input"
                    value={settings.colors}
                    onChange={(event) => setSettings((prev) => ({ ...prev, colors: Number(event.target.value) }))}
                  >
                    {[256, 128, 64, 32, 16].map((count) => (
                      <option key={count} value={count}>
                        {count} 色
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="gif-strength">
                    合併相近顏色
                  </label>
                  <select
                    id="gif-strength"
                    className="field__input"
                    value={settings.tolerance}
                    onChange={(event) => setSettings((prev) => ({ ...prev, tolerance: Number(event.target.value) }))}
                  >
                    {STRENGTH_CHOICES.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}
            <div className="field">
              <label className="field__label" htmlFor="gif-frames">
                影格
              </label>
              <select
                id="gif-frames"
                className="field__input"
                value={settings.frameStep}
                onChange={(event) => setSettings((prev) => ({ ...prev, frameStep: Number(event.target.value) }))}
              >
                {FRAME_CHOICES.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <input
          ref={input}
          type="file"
          hidden
          accept="image/gif,.gif"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void openFile(file);
          }}
        />
        <div className="gif-controls__actions">
          <button
            className={`btn ${mode === 'lossless' || !source ? 'btn--primary' : 'btn--secondary'}`}
            type="button"
            disabled={!wasmReady || busy}
            onClick={() => input.current?.click()}
          >
            選擇 GIF
          </button>
          {mode !== 'lossless' && source && !busy && (
            <button className="btn btn--primary" type="button" disabled={!wasmReady} onClick={() => void run(source, mode)}>
              開始壓縮
            </button>
          )}
          {mode !== 'lossless' && busy && (
            <button className="btn btn--secondary" type="button" onClick={cancel}>
              取消
            </button>
          )}
        </div>
        <p role="status">
          {busy ? (attempt > 1 ? `正在最佳化…（第 ${attempt} 次嘗試）` : '正在最佳化…') : source?.file.name}
        </p>
        {error && (
          <p className="alert alert--error" role="alert">
            {error}
          </p>
        )}
      </section>

      {source && (
        <section className="panel" aria-label="GIF 輸出">
          <div className="gif-compare">
            <figure>
              <img src={source.url} alt="原始 GIF" />
              <figcaption>
                <strong>原始 {formatBytes(source.file.size)}</strong>
                {source.info && <span>{describe(source.info)}</span>}
              </figcaption>
            </figure>
            {output && (
              <figure>
                <img src={output.url} alt="最佳化後 GIF" />
                <figcaption>
                  <strong>
                    最佳化後 {formatBytes(output.blob.size)}（{formatSavings(source.file.size, output.blob.size).label}）
                  </strong>
                  {(output.info ?? source.info) && <span>{describe((output.info ?? source.info)!)}</span>}
                  {output.applied && <span>{output.applied.settings.colors} 色以內</span>}
                </figcaption>
              </figure>
            )}
          </div>
          {output?.applied && !output.applied.reached && (
            <p className="alert alert--error" role="alert">
              這個 GIF 無法壓到指定大小，這是能做到的最小版本。可以改選「每 2 張留 1 張」再試一次。
            </p>
          )}
          {output && !smaller && <p>這次沒有變小，建議直接使用原檔。</p>}
          <div className="gif-controls__actions">
            {output && smaller && (
              <button className="btn btn--primary" type="button" onClick={() => saveFile(output.url, output.fileName)}>
                下載最佳化 GIF
              </button>
            )}
            <button className="btn btn--secondary" type="button" onClick={() => saveFile(source.url, source.file.name)}>
              下載原檔
            </button>
          </div>
        </section>
      )}
    </>
  );
}
