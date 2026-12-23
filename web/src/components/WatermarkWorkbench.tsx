import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { sortFiles, matchesAccept } from '../lib/file-accept';
import { formatBytes, uniqueNames } from '../lib/format';
import { formatName } from '../lib/image-encoders';
import { isSvgFile } from '../lib/rasterize-svg';
import {
  LOGO_ACCEPT, LOGO_MAX_BYTES, WATERMARK_MAX_FILES, WATERMARK_MAX_TEXT,
  decodeLogo, decodeWatermarkSource, drawWatermark, normalizeWatermarkText, renderWatermark, validateWatermarkFiles,
  type WatermarkOptions, type WatermarkOutput, type WatermarkPosition,
} from '../lib/watermark';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { DownloadList } from './DownloadList';
import { FilePicker } from './FilePicker';
import { ModeSwitch } from './ModeSwitch';
import { ListTools } from './SortableCards';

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

const KINDS = [
  { id: 'text', title: '文字', desc: '輸入姓名、網址或版權聲明' },
  { id: 'image', title: '圖片或商標', desc: '放上自己的 PNG、SVG、JPEG 或 WebP' },
] as const;

type Entry = { id: number; file: File };
type Logo = { name: string; detail: string; bitmap: ImageBitmap };
type Settings = {
  kind: (typeof KINDS)[number]['id'];
  text: string;
  color: string;
  textScale: number;
  logoScale: number;
  opacity: number;
  position: WatermarkPosition;
};

const DEFAULT_SETTINGS: Settings = {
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
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [logo, setLogo] = useState<Logo | null>(null);
  const [logoLoading, setLogoLoading] = useState(false);
  const [logoError, setLogoError] = useState('');
  /** 縮小後的預覽底圖；調整設定時不必重新解碼照片。 */
  const [base, setBase] = useState<OffscreenCanvas | null>(null);
  const [outputs, setOutputs] = useState<WatermarkOutput[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const preview = useRef<HTMLCanvasElement>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  const nextId = useRef(0);
  const run = useRef(0);
  const busy = progress !== null;
  const current = entries[Math.min(selected, entries.length - 1)];
  const options = useMemo<WatermarkOptions | null>(() => {
    const { kind, text, color, textScale, logoScale, opacity, position } = settings;
    if (kind === 'text') {
      return normalizeWatermarkText(text) ? { mark: { kind, text, color, scale: textScale }, opacity, position } : null;
    }
    return logo ? { mark: { kind, image: logo.bitmap, scale: logoScale }, opacity, position } : null;
  }, [settings, logo]);

  useEffect(() => () => { run.current++; }, []);
  useEffect(() => () => logo?.bitmap.close(), [logo]);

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

  function change(patch: Partial<Settings>) {
    setSettings((previous) => ({ ...previous, ...patch }));
    setOutputs([]);
  }

  async function chooseLogo(files: File[]) {
    const { accepted: [file], notice } = sortFiles(files, {
      accepts: (candidate) => matchesAccept(candidate, LOGO_ACCEPT), formats: 'PNG、SVG、JPEG、WebP', multiple: false, maxBytes: LOGO_MAX_BYTES,
    });
    setLogoError(notice);
    if (!file) return;
    setLogoLoading(true);
    try {
      const bitmap = await decodeLogo(file);
      setLogo({ name: file.name, detail: isSvgFile(file) ? '向量圖，放大也清晰' : `${bitmap.width} × ${bitmap.height}`, bitmap });
      setOutputs([]);
    } catch (failure) {
      setLogoError(`${file.name}：${errorMessage(failure, '無法讀取圖片')}`);
    } finally {
      setLogoLoading(false);
    }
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
        <ModeSwitch label="浮水印類型" modes={KINDS} value={settings.kind} disabled={busy} onChange={(kind) => change({ kind })} />
        <div className="field-grid">
          {settings.kind === 'text' ? (
            <>
              <label className="field">
                <span className="field__label">浮水印文字</span>
                <input className="field__input" value={settings.text} maxLength={WATERMARK_MAX_TEXT} disabled={busy}
                  placeholder="例如：© 你的名字"
                  onChange={(event) => change({ text: event.currentTarget.value })} />
              </label>
              <ColorField id="watermark-color" label="顏色" value={settings.color} disabled={busy} onChange={(color) => change({ color })} />
            </>
          ) : (
            <div className="field watermark-logo">
              <span className="field__label">圖片或商標</span>
              <input ref={logoInput} type="file" hidden accept={LOGO_ACCEPT} aria-label="圖片或商標檔案" onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = '';
                void chooseLogo(files);
              }} />
              <button type="button" className="btn btn--secondary" disabled={busy || logoLoading} onClick={() => logoInput.current?.click()}>
                {logo ? '更換' : '選取'}圖片或商標
              </button>
              <p className="field__hint" role="status">
                {logoLoading ? '正在讀取…' : logo
                  ? `${logo.name} · ${logo.detail}`
                  : '建議用透明背景的 PNG 或 SVG'}
              </p>
            </div>
          )}
          <label className="field">
            <span className="field__label">位置</span>
            <select className="field__input" value={settings.position} disabled={busy}
              onChange={(event) => change({ position: event.currentTarget.value as WatermarkPosition })}>
              {POSITIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {settings.kind === 'text' ? (
            <label className="field">
              <span className="field__label">文字大小：短邊的 {settings.textScale}%</span>
              <input type="range" min={1} max={20} value={settings.textScale} disabled={busy}
                onChange={(event) => change({ textScale: Number(event.currentTarget.value) })} />
            </label>
          ) : (
            <label className="field">
              <span className="field__label">圖片大小：短邊的 {settings.logoScale}%</span>
              <input type="range" min={5} max={80} value={settings.logoScale} disabled={busy}
                onChange={(event) => change({ logoScale: Number(event.currentTarget.value) })} />
            </label>
          )}
          <label className="field">
            <span className="field__label">不透明度：{settings.opacity}%</span>
            <input type="range" min={5} max={100} step={5} value={settings.opacity} disabled={busy}
              onChange={(event) => change({ opacity: Number(event.currentTarget.value) })} />
          </label>
        </div>
        {settings.kind === 'image' && (
          <>
            {logoError && <p role="alert" className="alert alert--error">{logoError}</p>}
            <p className="field__hint watermark-tip">商標有白色背景時，可以先用 <a href="#cutout">圖片去背</a> 處理。</p>
          </>
        )}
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
            : options ? `${entries.length} 張圖片` : settings.kind === 'text' ? '請輸入浮水印文字' : '請選取圖片或商標'}>
          <button type="button" className={`btn ${outputs.length ? 'btn--secondary' : 'btn--primary'}`}
            disabled={busy || !options || (settings.kind === 'image' && logoLoading)} onClick={() => void apply()}>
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
