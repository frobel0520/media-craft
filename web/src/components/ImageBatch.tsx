import { useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes, uniqueNames } from '../lib/format';
import { BATCH_IMAGE_ACCEPT, BATCH_MAX_FILES, decodeBatchImage, validateBatchImages } from '../lib/image-batch';
import { formatName } from '../lib/image-encoders';
import { saveFile } from '../lib/save-file';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { DownloadList } from './DownloadList';
import { FilePicker } from './FilePicker';
import { ListTools } from './SortableCards';

const PREVIEW_MAX_SIDE = 1200;
type Entry = { id: number; file: File };

interface ImageBatchProps<Options extends object> {
  title: string;
  desc: string;
  /** 套用的東西叫什麼，例如「浮水印」。 */
  what: string;
  fields: (busy: boolean) => ReactNode;
  /** 設定改了就要是新的物件，舊的結果才會跟著失效；還不能套用時是 null。 */
  options: Options | null;
  ready?: boolean;
  /** 還不能套用的原因。 */
  missing?: string;
  preview: (canvas: HTMLCanvasElement, base: OffscreenCanvas, options: Options | null, file: File) => void;
  render: (file: File, options: Options) => Promise<File>;
  zipName: string;
  /** 圖片清單變動時通知。 */
  onFiles?: (files: readonly File[]) => void;
  /** 清單上每張圖片的補充說明。 */
  detail?: (file: File) => string;
  onBusy?: (busy: boolean) => void;
}

/** 替多張圖片套用同一組設定：選檔、預覽、逐張處理與下載。 */
export function ImageBatch<Options extends object>({
  title, desc, what, fields, options, ready = !!options, missing = '', preview, render, zipName, onFiles, detail, onBusy,
}: ImageBatchProps<Options>) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selected, setSelected] = useState(0);
  /** 縮小後的預覽底圖；調整設定時不必重新解碼照片。 */
  const [base, setBase] = useState<OffscreenCanvas | null>(null);
  const [result, setResult] = useState<{ options: Options; files: File[] } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const nextId = useRef(0);
  const run = useRef(0);
  const busy = progress !== null;
  const current = entries[Math.min(selected, entries.length - 1)];
  const outputs = result && result.options === options ? result.files : [];
  const failure = `無法加上${what}`;

  useEffect(() => () => { run.current++; }, []);
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  useEffect(() => onFiles?.(entries.map(({ file }) => file)), [entries, onFiles]);

  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    void decodeBatchImage(current.file).then((bitmap) => {
      try {
        if (cancelled) return;
        const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        const small = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
        const context = small.getContext('2d');
        if (context) {
          context.imageSmoothingQuality = 'high';
          context.drawImage(bitmap, 0, 0, small.width, small.height);
        }
        setBase(small);
      } finally {
        bitmap.close();
      }
    }).catch((reason: unknown) => {
      if (!cancelled) setError(`${current.file.name}：${errorMessage(reason, '無法讀取圖片')}`);
    });
    return () => {
      cancelled = true;
      setBase(null);
    };
  }, [current]);

  useEffect(() => {
    if (canvas.current && base && current) preview(canvas.current, base, options, current.file);
  }, [base, options, preview, current]);

  function addFiles(files: File[]) {
    if (!files.length) return;
    const problem = validateBatchImages([...entries.map(({ file }) => file), ...files]);
    if (problem) {
      setError(problem);
      return;
    }
    setEntries([...entries, ...files.map((file) => ({ id: ++nextId.current, file }))]);
    setResult(null);
    setError('');
  }

  function replaceEntries(next: Entry[]) {
    setEntries(next);
    setSelected(0);
    setResult(null);
    setError('');
  }

  async function apply() {
    if (!options) return;
    const job = ++run.current;
    setResult(null);
    setError('');
    setProgress({ done: 0, total: entries.length });
    const files: File[] = [];
    try {
      for (const { file } of entries) {
        if (run.current !== job) return;
        try {
          files.push(await render(file, options));
        } catch (reason) {
          throw new Error(`${file.name}：${errorMessage(reason, failure)}`);
        }
        if (run.current === job) setProgress({ done: files.length, total: entries.length });
      }
      if (run.current !== job) return;
      const names = uniqueNames(files.map(({ name }) => name));
      setResult({ options, files: files.map((file, index) => new File([file], names[index]!, { type: file.type })) });
    } catch (reason) {
      if (run.current === job) setError(errorMessage(reason, failure));
    } finally {
      if (run.current === job) setProgress(null);
    }
  }

  async function download() {
    try {
      if (outputs.length === 1) saveFile(outputs[0]!);
      else saveFile(new File([await zipBlobs(outputs.map((file) => ({ name: file.name, blob: file })))], zipName, { type: 'application/zip' }));
    } catch (reason) {
      setError(errorMessage(reason, '無法打包 ZIP'));
    }
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">{title}</h1>
        <p className="hero__desc">{desc}檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="圖片" accept={BATCH_IMAGE_ACCEPT} formats="JPEG、PNG、WebP" multiple
        limits={`最多 ${BATCH_MAX_FILES} 張、合計 200 MB；單張最多 2,400 萬像素，任一邊最多 8,192 px`}
        disabled={busy} current={entries.length ? `已加入 ${entries.length} 張圖片` : undefined} onFiles={addFiles} />
      <section className="panel" aria-label={`${what}設定`} aria-busy={busy}>
        {entries.length > 0 && (
          <canvas ref={canvas} className="batch-image-preview" role="img" aria-label={`${current!.file.name} 的${what}預覽`} />
        )}
        {fields(busy)}
      </section>
      {entries.length > 0 && (
        <section className="panel" aria-label="圖片與輸出">
          <ListTools count={`${entries.length} 張圖片`} disabled={busy} onClear={() => replaceEntries([])} />
          <ol className="pdf-file-list" aria-label="圖片清單">
            {entries.map(({ id, file }, index) => (
              <li key={id}>
                <strong>{file.name}</strong> · {formatBytes(file.size)}{detail && ` · ${detail(file)}`}
                <div className="pdf-file-actions">
                  <button type="button" className={`btn btn--secondary${current?.id === id ? ' btn--active' : ''}`}
                    disabled={busy} aria-pressed={current?.id === id} onClick={() => setSelected(index)}>預覽</button>
                  <button type="button" className="btn btn--ghost" disabled={busy}
                    aria-label={`移除 ${file.name}`} onClick={() => replaceEntries(entries.filter((entry) => entry.id !== id))}>移除</button>
                </div>
              </li>
            ))}
          </ol>
          {outputs.length > 1 && (
            <DownloadList label="處理好的圖片" files={outputs.map((file) => ({
              name: file.name, detail: formatBytes(file.size), onDownload: () => saveFile(file),
            }))} />
          )}
        </section>
      )}
      {entries.length > 0 ? (
        <ActionBar error={error} progress={progress && Math.round((progress.done / progress.total) * 100)}
          status={progress ? `處理中 ${progress.done}／${progress.total} 張` : outputs.length ? `完成 ${outputs.length} 張`
            : missing || `${entries.length} 張圖片`}>
          <button type="button" className={`btn ${outputs.length ? 'btn--secondary' : 'btn--primary'}`}
            disabled={busy || !ready} onClick={() => void apply()}>
            套用到 {entries.length} 張
          </button>
          {busy && <button type="button" className="btn btn--secondary" onClick={() => {
            run.current++;
            setProgress(null);
          }}>取消</button>}
          {outputs.length > 0 && <ContinueButton onUse={(deliver) => deliver(...outputs)} />}
          {outputs.length > 0 && (
            <button type="button" className="btn btn--primary" onClick={() => void download()}>
              {outputs.length > 1 ? '下載全部（ZIP）' : `下載 ${formatName(outputs[0]!.type)}`}
            </button>
          )}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
