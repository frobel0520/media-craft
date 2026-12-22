import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_FAVICON_OPTIONS, buildHtmlSnippet, normalizePath, type FaviconOptions } from '../lib/favicon-kit';
import { formatBytes } from '../lib/format';
import { isSvgFile, rasterizeSvg } from '../lib/rasterize-svg';
import type { FaviconBundle } from '../types';
import { FilePicker } from './FilePicker';

interface FaviconWorkbenchProps {
  wasmReady: boolean;
  generate: (buffer: ArrayBuffer, options: FaviconOptions) => Promise<FaviconBundle>;
}

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const LARGEST_ICON = 512;
const REGENERATE_DELAY_MS = 300;

const PADDING_CHOICES = [
  { value: 0, label: '不留白' },
  { value: 0.1, label: '留一點（建議）' },
  { value: 0.2, label: '留多一點' },
];

function download(data: BlobPart, type: string, name: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** 圖示預覽用的 blob 網址，圖示更新或離開頁面時釋放。 */
function useIconUrls(bundle: FaviconBundle | null): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    const created = Object.fromEntries(
      (bundle?.files ?? []).map(({ name, type, buffer }) => [name, URL.createObjectURL(new Blob([buffer], { type }))]),
    );
    setUrls(created);
    return () => Object.values(created).forEach((url) => URL.revokeObjectURL(url));
  }, [bundle]);
  return urls;
}

export function FaviconWorkbench({ wasmReady, generate }: FaviconWorkbenchProps) {
  const snippetRef = useRef<HTMLTextAreaElement>(null);
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const [source, setSource] = useState<File | null>(null);
  const [options, setOptions] = useState<FaviconOptions>(DEFAULT_FAVICON_OPTIONS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bundle, setBundle] = useState<FaviconBundle | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const urls = useIconUrls(bundle);
  const snippet = useMemo(() => buildHtmlSnippet(options), [options]);
  const siteName = options.siteName.trim() || DEFAULT_FAVICON_OPTIONS.siteName;

  useEffect(
    () => () => {
      generation.current++;
      window.clearTimeout(timer.current);
    },
    [],
  );

  async function build(file: File, nextOptions: FaviconOptions): Promise<void> {
    const current = ++generation.current;
    window.clearTimeout(timer.current);
    setBusy(true);
    setError(null);
    try {
      const input = isSvgFile(file) ? await rasterizeSvg(file, ({ width, height }) => LARGEST_ICON / Math.max(width, height)) : await file.arrayBuffer();
      const result = await generate(input, nextOptions);
      if (generation.current === current) setBundle(result);
    } catch (failure) {
      if (generation.current === current) {
        setBundle(null);
        setError(failure instanceof Error ? failure.message : '無法產生圖示組');
      }
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }

  const updateOptions = (change: Partial<FaviconOptions>) => {
    const next = { ...options, ...change };
    setOptions(next);
    setCopyState('idle');
    if (!source) return;
    // 打字或拖曳選色時會連續觸發，停下來才重新產生；這段期間先不讓人下載舊檔。
    generation.current++;
    setBusy(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void build(source, next), REGENERATE_DELAY_MS);
  };

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopyState('copied');
    } catch {
      snippetRef.current?.select();
      setCopyState('manual');
    }
  };

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">Favicon 與 PWA 圖示</h1>
        <p className="hero__desc">
          用一張圖片產生網站需要的整組圖示、設定檔與 HTML，可以先看各平台的顯示效果。原圖等比例置中，網頁圖示保留透明。
        </p>
      </section>
      <FilePicker what="圖片" accept="image/png,image/jpeg,image/webp,image/avif,image/bmp,image/x-icon,image/gif,image/svg+xml,.ico,.avif,.svg"
        formats="SVG、PNG、JPEG、WebP、AVIF、BMP、ICO、GIF" limits="最大 32 MB，建議用 SVG，或 512 × 512 以上的正方形圖片" maxBytes={MAX_FILE_BYTES}
        disabled={!wasmReady || (busy && !bundle)} current={source?.name}
        onFiles={([file]) => {
          setSource(file);
          setBundle(null);
          void build(file, options);
        }} />
      {(busy || !wasmReady) && <p role="status">{busy ? '正在產生圖示…' : '正在載入工具…'}</p>}
      {error && <p className="alert alert--error" role="alert">{error}</p>}
      <section className="panel" aria-label="圖示設定" aria-busy={busy}>
        <div className="controls-grid">
          <div className="field">
            <label className="field__label" htmlFor="favicon-name">網站名稱</label>
            <input id="favicon-name" className="field__input" type="text" maxLength={45} value={options.siteName}
              onChange={(event) => updateOptions({ siteName: event.target.value })} />
            <p className="field__hint">加到手機主畫面時顯示的名稱</p>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="favicon-background">主畫面圖示底色</label>
            <input id="favicon-background" className="field__input field__input--color" type="color" value={options.background}
              onChange={(event) => updateOptions({ background: event.target.value })} />
            <p className="field__hint">手機主畫面圖示不支援透明</p>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="favicon-padding">主畫面圖示留白</label>
            <select id="favicon-padding" className="field__input" value={options.padding}
              onChange={(event) => updateOptions({ padding: Number(event.target.value) })}>
              {PADDING_CHOICES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="favicon-path">圖示在網站上的資料夾</label>
            <input id="favicon-path" className="field__input" type="text" value={options.path} placeholder="/"
              onChange={(event) => updateOptions({ path: event.target.value })} />
            <p className="field__hint">放在網站根目錄就填 /</p>
          </div>
        </div>
      </section>
      {bundle && (
        <>
          <section className="panel" aria-label="圖示預覽">
            <h2>各平台預覽</h2>
            <div className="icon-previews">
              {(['light', 'dark'] as const).map((tone) => (
                <figure key={tone}>
                  <div className={`tab-preview tab-preview--${tone}`}>
                    <img src={urls['favicon.ico']} alt="" width={16} height={16} />
                    <span>{siteName}</span>
                  </div>
                  <figcaption>瀏覽器分頁（{tone === 'light' ? '淺色' : '深色'}）</figcaption>
                </figure>
              ))}
              <figure>
                <img className="home-icon home-icon--rounded" src={urls['apple-touch-icon.png']} alt="iPhone 主畫面圖示預覽" />
                <figcaption>iPhone 主畫面</figcaption>
              </figure>
              <figure>
                <img className="home-icon home-icon--circle" src={urls['icon-maskable-512.png']} alt="Android 主畫面圖示預覽" />
                <figcaption>Android 主畫面</figcaption>
              </figure>
            </div>
            <p className="muted">示意圖；實際外框形狀依手機品牌與系統版本而定。</p>
          </section>
          <section className="panel" aria-label="圖示組下載">
            <h2>圖示組下載</h2>
            <ul className="icon-files">
              {bundle.files.map(({ name, size, type, buffer }) => (
                <li key={name}>
                  <button className="btn btn--secondary" type="button" disabled={busy} onClick={() => download(buffer, type, name)}>
                    下載 {name}
                  </button>
                  {' '}{size} × {size} · {formatBytes(buffer.byteLength)}
                </li>
              ))}
              <li>
                <button className="btn btn--secondary" type="button" disabled={busy}
                  onClick={() => download(bundle.manifest, 'application/manifest+json', 'site.webmanifest')}>
                  下載 site.webmanifest
                </button>
                {' '}網站設定檔
              </li>
            </ul>
            <button className="btn btn--primary" type="button" disabled={busy}
              onClick={() => download(bundle.zip, 'application/zip', 'favicon-pwa.zip')}>
              下載全部（ZIP）
            </button>
          </section>
          <section className="panel" aria-label="HTML 片段">
            <h2>貼到網頁的 HTML</h2>
            <p>把檔案放進網站的 <code>{normalizePath(options.path)}</code> 資料夾，再把這段貼到每一頁的 &lt;head&gt; 裡。</p>
            <textarea ref={snippetRef} className="field__input html-snippet" readOnly rows={5} value={snippet} aria-label="HTML 片段內容" />
            <button className="btn btn--secondary" type="button" onClick={() => void copySnippet()}>複製 HTML</button>
            <p role="status">
              {copyState === 'copied' && '已複製'}
              {copyState === 'manual' && '瀏覽器不允許自動複製，文字已選取，請按 Ctrl+C 或 ⌘C'}
            </p>
          </section>
        </>
      )}
    </>
  );
}
