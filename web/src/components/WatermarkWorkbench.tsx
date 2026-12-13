import { useEffect, useRef, useState } from 'react';
import { formatBytes } from '../lib/format';
import {
  DEFAULT_WATERMARK, WATERMARK_MAX_FILES, WATERMARK_MAX_TEXT,
  decodeWatermarkSource, drawWatermark, normalizeWatermarkText, renderWatermark, uniqueNames, validateWatermarkFiles,
  type WatermarkOptions, type WatermarkOutput, type WatermarkPosition,
} from '../lib/watermark';

interface WatermarkWorkbenchProps {
  wasmReady: boolean;
  buildZip: (files: Array<{ name: string; buffer: ArrayBuffer }>) => Promise<ArrayBuffer>;
}

const PREVIEW_MAX_SIDE = 1200;
const POSITIONS: Array<{ id: WatermarkPosition; label: string }> = [
  { id: 'top-left', label: '左上' }, { id: 'top', label: '上方' }, { id: 'top-right', label: '右上' },
  { id: 'left', label: '左側' }, { id: 'center', label: '置中' }, { id: 'right', label: '右側' },
  { id: 'bottom-left', label: '左下' }, { id: 'bottom', label: '下方' }, { id: 'bottom-right', label: '右下' },
  { id: 'tile', label: '斜向平鋪' },
];

type Entry = { id: number; file: File };

function save(buffer: ArrayBuffer, type: string, name: string): void {
  const url = URL.createObjectURL(new Blob([buffer], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function WatermarkWorkbench({ wasmReady, buildZip }: WatermarkWorkbenchProps) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selected, setSelected] = useState(0);
  const [options, setOptions] = useState<WatermarkOptions>(DEFAULT_WATERMARK);
  const [outputs, setOutputs] = useState<WatermarkOutput[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const preview = useRef<HTMLCanvasElement>(null);
  const nextId = useRef(0);
  const run = useRef(0);
  const busy = progress !== null;
  const current = entries[Math.min(selected, entries.length - 1)];
  const textReady = normalizeWatermarkText(options.text).length > 0;

  useEffect(() => () => { run.current++; }, []);

  useEffect(() => {
    const canvas = preview.current;
    if (!canvas || !current) return;
    let cancelled = false;
    void decodeWatermarkSource(current.file).then((bitmap) => {
      try {
        if (cancelled) return;
        const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        if (!context) return;
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        drawWatermark(context, canvas.width, canvas.height, options);
      } finally {
        bitmap.close();
      }
    }).catch((failure: unknown) => {
      if (!cancelled) setError(`${current.file.name}：${failure instanceof Error ? failure.message : '無法讀取圖片'}`);
    });
    return () => { cancelled = true; };
  }, [current, options]);

  function change(patch: Partial<WatermarkOptions>) {
    setOptions((previous) => ({ ...previous, ...patch }));
    setOutputs([]);
  }

  function addFiles(files: File[]) {
    if (!files.length) return;
    const total = [...entries.map(({ file }) => file), ...files];
    const problem = validateWatermarkFiles(total);
    if (problem) {
      setError(problem);
      return;
    }
    setEntries([...entries, ...files.map((file) => ({ id: ++nextId.current, file }))]);
    setOutputs([]);
    setError('');
  }

  function remove(id: number) {
    setEntries(entries.filter((entry) => entry.id !== id));
    setSelected(0);
    setOutputs([]);
    setError('');
  }

  async function apply() {
    const token = ++run.current;
    setOutputs([]);
    setError('');
    setProgress({ done: 0, total: entries.length });
    const results: WatermarkOutput[] = [];
    try {
      for (const { file } of entries) {
        if (run.current !== token) return;
        try {
          results.push(await renderWatermark(file, options));
        } catch (failure) {
          throw new Error(`${file.name}：${failure instanceof Error ? failure.message : '無法加上浮水印'}`);
        }
        setProgress({ done: results.length, total: entries.length });
      }
      if (run.current !== token) return;
      const names = uniqueNames(results.map(({ name }) => name));
      setOutputs(results.map((output, index) => ({ ...output, name: names[index] })));
    } catch (failure) {
      if (run.current === token) setError(failure instanceof Error ? failure.message : '無法加上浮水印');
    } finally {
      if (run.current === token) setProgress(null);
    }
  }

  async function downloadZip() {
    try {
      const zip = await buildZip(outputs.map(({ name, buffer }) => ({ name, buffer: buffer.slice(0) })));
      save(zip, 'application/zip', 'watermarked-images.zip');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '無法打包 ZIP');
    }
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">圖片浮水印</h1>
        <p className="hero__desc">批次替 JPEG、PNG、WebP 加上文字浮水印。圖片只在瀏覽器內處理，輸出會移除原始 EXIF 與 GPS。</p>
      </section>
      <section className="panel" aria-label="浮水印設定" aria-busy={busy}>
        <label className="field">
          <span className="field__label">選取圖片</span>
          <input type="file" multiple disabled={busy} accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            onChange={(event) => {
              addFiles(Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = '';
            }} />
        </label>
        <p className="muted">最多 {WATERMARK_MAX_FILES} 張、合計 32 MiB；單張最多 2,400 萬像素、任一邊最多 8,192 px。</p>
        <div className="watermark-grid">
          <label className="field">
            <span className="field__label">浮水印文字</span>
            <input className="field__input" value={options.text} maxLength={WATERMARK_MAX_TEXT} disabled={busy}
              onChange={(event) => change({ text: event.currentTarget.value })} />
          </label>
          <label className="field">
            <span className="field__label">位置</span>
            <select className="field__input" value={options.position} disabled={busy}
              onChange={(event) => change({ position: event.currentTarget.value as WatermarkPosition })}>
              {POSITIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="field">
            <span className="field__label">顏色</span>
            <input className="field__input watermark-color" type="color" value={options.color} disabled={busy}
              onChange={(event) => change({ color: event.currentTarget.value })} />
          </label>
          <label className="field">
            <span className="field__label">字級：短邊的 {options.scale}%</span>
            <input type="range" min={1} max={20} value={options.scale} disabled={busy}
              onChange={(event) => change({ scale: Number(event.currentTarget.value) })} />
          </label>
          <label className="field">
            <span className="field__label">不透明度：{options.opacity}%</span>
            <input type="range" min={5} max={100} step={5} value={options.opacity} disabled={busy}
              onChange={(event) => change({ opacity: Number(event.currentTarget.value) })} />
          </label>
        </div>
        {error && <p role="alert" className="alert alert--error">{error}</p>}
      </section>
      {entries.length > 0 && (
        <section className="panel" aria-label="浮水印預覽與輸出">
          <canvas ref={preview} className="watermark-preview" role="img"
            aria-label={current ? `${current.file.name} 的浮水印預覽` : '浮水印預覽'} />
          <ol className="pdf-file-list" aria-label="圖片清單">
            {entries.map(({ id, file }, index) => (
              <li key={id}>
                <strong>{file.name}</strong> · {formatBytes(file.size)}
                <div className="pdf-file-actions">
                  <button type="button" className={`btn btn--secondary${current?.id === id ? ' btn--active' : ''}`}
                    disabled={busy} aria-pressed={current?.id === id} onClick={() => setSelected(index)}>預覽</button>
                  <button type="button" className="btn btn--ghost" disabled={busy}
                    aria-label={`移除 ${file.name}`} onClick={() => remove(id)}>移除</button>
                </div>
              </li>
            ))}
          </ol>
          <div className="pdf-file-actions">
            <button type="button" className="btn btn--primary" disabled={busy || !textReady} onClick={() => void apply()}>
              套用到 {entries.length} 張
            </button>
            {busy && <button type="button" className="btn btn--secondary" onClick={() => {
              run.current++;
              setProgress(null);
            }}>中止</button>}
            {outputs.length > 1 && (
              <button type="button" className="btn btn--secondary" disabled={!wasmReady} onClick={() => void downloadZip()}>
                下載全部（ZIP）
              </button>
            )}
          </div>
          <p role="status">
            {busy ? `處理中 ${progress.done}／${progress.total}` : outputs.length ? `完成 ${outputs.length} 張` : (!textReady ? '請輸入浮水印文字' : '')}
          </p>
          {outputs.length > 0 && (
            <ul aria-label="浮水印輸出">
              {outputs.map(({ name, type, buffer }) => (
                <li key={name}>
                  <button type="button" className="btn" onClick={() => save(buffer, type, name)}>下載 {name}</button>
                  {' '}{formatBytes(buffer.byteLength)}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
