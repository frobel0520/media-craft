import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes, uniqueNames } from '../lib/format';
import { formatName } from '../lib/image-encoders';
import {
  WATERMARK_MAX_FILES, decodeWatermarkSource, drawWatermark, renderWatermark, validateWatermarkFiles, type WatermarkOutput,
} from '../lib/watermark';
import { ActionBar } from './ActionBar';
import { DownloadList } from './DownloadList';
import { FilePicker } from './FilePicker';
import { ListTools } from './SortableCards';
import { useWatermark, WatermarkFields, type WatermarkSettings } from './WatermarkFields';

interface WatermarkWorkbenchProps {
  wasmReady: boolean;
  buildZip: (files: Array<{ name: string; buffer: ArrayBuffer }>) => Promise<ArrayBuffer>;
}

const PREVIEW_MAX_SIDE = 1200;
type Entry = { id: number; file: File };

const DEFAULT_SETTINGS: WatermarkSettings = {
  kind: 'text', text: '', color: '#ffffff', textScale: 5, logoScale: 25, opacity: 60, position: 'bottom-right',
};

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
  /** 縮小後的預覽底圖；調整設定時不必重新解碼照片。 */
  const [base, setBase] = useState<OffscreenCanvas | null>(null);
  const [outputs, setOutputs] = useState<WatermarkOutput[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const preview = useRef<HTMLCanvasElement>(null);
  const nextId = useRef(0);
  const run = useRef(0);
  const busy = progress !== null;
  const current = entries[Math.min(selected, entries.length - 1)];
  const watermark = useWatermark(DEFAULT_SETTINGS, true, () => setOutputs([]));
  const { options } = watermark;

  useEffect(() => () => { run.current++; }, []);

  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    void decodeWatermarkSource(current.file).then((bitmap) => {
      try {
        if (cancelled) return;
        const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
        canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        setBase(canvas);
      } finally {
        bitmap.close();
      }
    }).catch((failure: unknown) => {
      if (!cancelled) setError(`${current.file.name}：${errorMessage(failure, '無法讀取圖片')}`);
    });
    return () => {
      cancelled = true;
      setBase(null);
    };
  }, [current]);

  useEffect(() => {
    const canvas = preview.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || !base) return;
    canvas.width = base.width;
    canvas.height = base.height;
    context.drawImage(base, 0, 0);
    if (options) drawWatermark(context, canvas.width, canvas.height, options);
  }, [base, options]);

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
    if (!options) return;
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
          throw new Error(`${file.name}：${errorMessage(failure, '無法加上浮水印')}`);
        }
        setProgress({ done: results.length, total: entries.length });
      }
      if (run.current !== token) return;
      const names = uniqueNames(results.map(({ name }) => name));
      setOutputs(results.map((output, index) => ({ ...output, name: names[index] })));
    } catch (failure) {
      if (run.current === token) setError(errorMessage(failure, '無法加上浮水印'));
    } finally {
      if (run.current === token) setProgress(null);
    }
  }

  async function downloadZip() {
    try {
      const zip = await buildZip(outputs.map(({ name, buffer }) => ({ name, buffer: buffer.slice(0) })));
      save(zip, 'application/zip', 'watermarked-images.zip');
    } catch (failure) {
      setError(errorMessage(failure, '無法打包 ZIP'));
    }
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">圖片浮水印</h1>
        <p className="hero__desc">一次替多張圖片加上文字、圖片或商標，並清除照片裡的拍攝地點與相機資訊。檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP" multiple
        limits={`最多 ${WATERMARK_MAX_FILES} 張、合計 32 MB；單張最多 2,400 萬像素，任一邊最多 8,192 px`}
        disabled={busy} current={entries.length ? `已加入 ${entries.length} 張圖片` : undefined} onFiles={addFiles} />
      <section className="panel" aria-label="浮水印設定" aria-busy={busy}>
        <WatermarkFields watermark={watermark} id="watermark" placeholder="例如：© 你的名字" disabled={busy} />
      </section>
      {entries.length > 0 && (
        <section className="panel" aria-label="浮水印預覽與輸出">
          <canvas ref={preview} className="watermark-preview" role="img"
            aria-label={current ? `${current.file.name} 的浮水印預覽` : '浮水印預覽'} />
          <ListTools count={`${entries.length} 張圖片`} disabled={busy} onClear={() => {
            setEntries([]);
            setOutputs([]);
            setError('');
          }} />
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
          {outputs.length > 1 && (
            <DownloadList label="浮水印輸出" files={outputs.map(({ name, type, buffer }) => ({
              name, detail: formatBytes(buffer.byteLength), onDownload: () => save(buffer, type, name),
            }))} />
          )}
        </section>
      )}
      {entries.length > 0 ? (
        <ActionBar error={error} progress={progress && Math.round((progress.done / progress.total) * 100)}
          status={progress ? `處理中 ${progress.done}／${progress.total} 張` : outputs.length ? `完成 ${outputs.length} 張`
            : watermark.missing || `${entries.length} 張圖片`}>
          <button type="button" className={`btn ${outputs.length ? 'btn--secondary' : 'btn--primary'}`}
            disabled={busy || !watermark.ready} onClick={() => void apply()}>
            套用到 {entries.length} 張
          </button>
          {busy && <button type="button" className="btn btn--secondary" onClick={() => {
            run.current++;
            setProgress(null);
          }}>取消</button>}
          {outputs.length > 0 && (
            <button type="button" className="btn btn--primary" disabled={outputs.length > 1 && !wasmReady} onClick={() => {
              if (outputs.length > 1) void downloadZip();
              else save(outputs[0].buffer, outputs[0].type, outputs[0].name);
            }}>{outputs.length > 1 ? '下載全部（ZIP）' : `下載 ${formatName(outputs[0].type)}`}</button>
          )}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
