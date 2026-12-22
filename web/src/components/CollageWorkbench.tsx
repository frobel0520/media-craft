import { useEffect, useMemo, useRef, useState } from 'react';
import {
  COLLAGE_MAX_BYTES, COLLAGE_MAX_COLUMNS, COLLAGE_MAX_FILES, layoutCollage, type CollageLayout, type CollageOptions,
} from '../lib/collage';
import { startCollageTask, type CollageTask } from '../lib/collage-job';
import { drawPlacement, type CollageType, type LoadedImage } from '../lib/collage-render';
import { formatBytes } from '../lib/format';
import { findOverlap, trimOverlaps, type RowSignature } from '../lib/screenshot-overlap';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { SortableCards } from './SortableCards';
import { useEntryMode } from './ToolPane';

const LAYOUTS: ReadonlyArray<{ id: CollageLayout; title: string; desc: string }> = [
  { id: 'column', title: '直向長圖', desc: '由上往下接，適合聊天與網頁截圖' },
  { id: 'row', title: '橫向並排', desc: '高度對齊，適合前後對照' },
  { id: 'grid', title: '格子拼貼', desc: '排成大小一致的格子' },
];
const SIZES = [1080, 1600, 2048, 3000, 4096];
const RATIOS = [
  { value: 1, label: '正方形（1:1）' },
  { value: 4 / 3, label: '橫式（4:3）' },
  { value: 3 / 4, label: '直式（3:4）' },
  { value: 16 / 9, label: '寬螢幕（16:9）' },
  { value: 9 / 16, label: '手機螢幕（9:16）' },
];

type Item = LoadedImage & { id: number; file: File };
type Result = { url: string; name: string; byteLength: number; width: number; height: number; reduced: boolean };
type Settings = Omit<CollageOptions, 'gap' | 'size'> & {
  /** 每種排法各自記住尺寸（寬或高）與間距。 */
  sizes: Record<CollageLayout, number | null>;
  gaps: Record<CollageLayout, number>;
  joinOverlaps: boolean;
  format: CollageType;
  quality: number;
};

const DEFAULTS: Settings = {
  layout: 'column', sizes: { column: null, row: null, grid: null }, gaps: { column: 0, row: 0, grid: 16 }, border: false, background: '#ffffff',
  columns: 2, cellRatio: 1, fit: 'cover', joinOverlaps: true, format: 'image/jpeg', quality: 0.9,
};

/** 同一對截圖換了順序再換回來，不必重算。 */
const overlaps = new WeakMap<RowSignature, WeakMap<RowSignature, ReturnType<typeof findOverlap>>>();
function cachedOverlap(above: RowSignature, below: RowSignature) {
  let known = overlaps.get(above);
  if (!known) overlaps.set(above, known = new WeakMap());
  if (!known.has(below)) known.set(below, findOverlap(above, below));
  return known.get(below)!;
}

/** 把多張圖片接成長圖、並排，或排成格子。 */
export function CollageWorkbench() {
  const [items, setItems] = useState<Item[]>([]);
  const [settings, setSettings] = useState(DEFAULTS);
  const [progress, setProgress] = useState<{ action: '讀取' | '處理'; done: number; total: number } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nextId = useRef(0);
  const task = useRef<CollageTask | null>(null);
  const latest = useRef(items);
  latest.current = items;
  const busy = progress !== null;
  const resultUrl = result?.url;
  const { sizes, gaps, joinOverlaps, format, quality, ...rest } = settings;
  const { layout } = settings;
  const options: CollageOptions = { ...rest, size: sizes[layout], gap: gaps[layout] };

  useEffect(() => () => {
    task.current?.cancel();
    for (const { preview } of latest.current) preview.close();
  }, []);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  const { trims, joined, reversed } = useMemo(() => {
    const signatures = items.map(({ signature }) => (layout === 'column' && joinOverlaps ? signature : null));
    const found = trimOverlaps(signatures, cachedOverlap);
    // 往上捲著截圖時，順序會剛好相反。
    return { ...found, reversed: !found.joined && trimOverlaps(signatures.reverse(), cachedOverlap).joined > 0 };
  }, [items, layout, joinOverlaps]);
  const collage = items.length ? layoutCollage(items, options, undefined, trims) : null;

  function outdate(note = '') {
    setResult(null);
    setError('');
    setMessage(note);
  }

  function change(patch: Partial<Settings>) {
    setSettings((current) => ({ ...current, ...patch }));
    outdate();
  }

  useEntryMode(LAYOUTS, busy, (next) => change({ layout: next }));

  function replaceItems(next: Item[], note = '') {
    const kept = new Set(next.map(({ id }) => id));
    for (const { id, preview } of items) if (!kept.has(id)) preview.close();
    setItems(next);
    outdate(note);
  }

  async function addFiles(files: File[]) {
    const all = [...items.map(({ file }) => file), ...files];
    if (all.length > COLLAGE_MAX_FILES || all.reduce((sum, { size }) => sum + size, 0) > COLLAGE_MAX_BYTES) {
      setError(`最多 ${COLLAGE_MAX_FILES} 張，合計不得超過 200 MB`);
      return;
    }
    outdate();
    setProgress({ action: '讀取', done: 0, total: files.length });
    const problems: string[] = [];
    const current = startCollageTask({ type: 'load', files }, (update) => {
      if (update.type === 'progress') return;
      const file = files[update.index];
      if (update.type === 'unreadable') problems.push(`${file.name}：${update.message}`);
      else setItems((previous) => [...previous, { ...update.image, id: ++nextId.current, file }]);
      setProgress({ action: '讀取', done: update.index + 1, total: files.length });
    });
    task.current = current;
    try {
      await current.result;
    } catch (failure) {
      problems.push(failure instanceof Error ? failure.message : '無法讀取圖片');
    }
    setError(problems.join('\n'));
    setProgress(null);
  }

  async function render() {
    outdate();
    setProgress({ action: '處理', done: 0, total: items.length });
    const current = startCollageTask({
      type: 'render', options, trims, format, quality, images: items.map(({ file, width, height }) => ({ file, width, height })),
    }, (update) => {
      if (update.type === 'progress') setProgress({ action: '處理', done: update.count, total: items.length });
    });
    task.current = current;
    try {
      const { output } = await current.result;
      if (!output) throw new Error('無法產生圖片');
      const { blob, ...size } = output;
      const base = items[0].file.name.replace(/\.[^.]+$/, '') || 'image';
      setResult({
        ...size, url: URL.createObjectURL(blob), byteLength: blob.size,
        name: `${base}-${layout === 'grid' ? 'collage' : 'joined'}.${blob.type === 'image/jpeg' ? 'jpg' : 'png'}`,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '無法產生圖片');
    } finally {
      setProgress(null);
    }
  }

  const sizeLabel = layout === 'row' ? '高度' : '寬度';
  return (
    <>
      <section className="hero">
        <h1 className="hero__title">圖片拼貼與長圖</h1>
        <p className="hero__desc">把多張圖片接成一張長圖、左右並排，或排成格子。聊天截圖重複的部分會自動接起來，檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP" multiple
        limits={`最多 ${COLLAGE_MAX_FILES} 張、合計 200 MB`} disabled={busy}
        current={items.length ? `已加入 ${items.length} 張圖片` : undefined} onFiles={(files) => void addFiles(files)} />
      <section className="panel" aria-label="拼貼設定" aria-busy={busy} hidden={!items.length && !error && !busy}>
        {items.length > 0 && collage && (
          <>
            <div className="mode-switch mode-switch--three" role="radiogroup" aria-label="排列方式">
              {LAYOUTS.map(({ id, title, desc }) => (
                <button key={id} type="button" role="radio" aria-checked={layout === id} disabled={busy}
                  className={`mode-card ${layout === id ? 'mode-card--active' : ''}`} onClick={() => change({ layout: id })}>
                  <strong>{title}</strong>
                  <span>{desc}</span>
                </button>
              ))}
            </div>
            <fieldset className="field-grid" disabled={busy}>
              {layout === 'grid' && (
                <>
                  <label className="field">
                    <span className="field__label">每列張數</span>
                    <select className="field__input" value={settings.columns}
                      onChange={(event) => change({ columns: Number(event.currentTarget.value) })}>
                      {Array.from({ length: COLLAGE_MAX_COLUMNS }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
                    </select>
                  </label>
                  <label className="field">
                    <span className="field__label">格子形狀</span>
                    <select className="field__input" value={settings.cellRatio}
                      onChange={(event) => change({ cellRatio: Number(event.currentTarget.value) })}>
                      {RATIOS.map(({ value, label }) => <option key={label} value={value}>{label}</option>)}
                    </select>
                  </label>
                  <label className="field">
                    <span className="field__label">放入方式</span>
                    <select className="field__input" value={settings.fit}
                      onChange={(event) => change({ fit: event.currentTarget.value as CollageOptions['fit'] })}>
                      <option value="cover">填滿，裁掉超出的部分</option>
                      <option value="contain">完整放入，周圍留邊</option>
                    </select>
                  </label>
                </>
              )}
              <label className="field">
                <span className="field__label">輸出{sizeLabel}</span>
                <select className="field__input" value={sizes[layout] ?? 'auto'} onChange={(event) => {
                  const { value } = event.currentTarget;
                  change({ sizes: { ...sizes, [layout]: value === 'auto' ? null : Number(value) } });
                }}>
                  <option value="auto">自動（依最大的圖片）</option>
                  {SIZES.map((size) => <option key={size} value={size}>{size} px</option>)}
                </select>
                <span className="field__hint">
                  整張 {collage.width} × {collage.height}{collage.reduced ? '，超過上限，已自動縮小' : ''}
                </span>
              </label>
              <div>
                <label className="field">
                  <span className="field__label">間距：{gaps[layout]} px</span>
                  <input type="range" min={0} max={100} step={2} value={gaps[layout]}
                    onChange={(event) => change({ gaps: { ...gaps, [layout]: Number(event.currentTarget.value) } })} />
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" checked={settings.border} disabled={gaps[layout] === 0}
                    onChange={(event) => change({ border: event.currentTarget.checked })} />
                  四周也留邊
                </label>
              </div>
              <ColorField id="collage-background" label="底色" value={settings.background} onChange={(background) => change({ background })} />
              <label className="field">
                <span className="field__label">圖片格式</span>
                <select className="field__input" value={format} onChange={(event) => change({ format: event.currentTarget.value as CollageType })}>
                  <option value="image/jpeg">JPEG（照片，檔案較小）</option>
                  <option value="image/png">PNG（截圖文字最清楚）</option>
                </select>
              </label>
              {format === 'image/jpeg' && (
                <label className="field">
                  <span className="field__label">品質：{Math.round(quality * 100)}%</span>
                  <input type="range" min={50} max={100} step={5} value={Math.round(quality * 100)}
                    onChange={(event) => change({ quality: Number(event.currentTarget.value) / 100 })} />
                </label>
              )}
            </fieldset>
            {layout === 'column' && (
              <div className="collage-join">
                <label className="checkbox-row">
                  <input type="checkbox" checked={joinOverlaps} disabled={busy}
                    onChange={(event) => change({ joinOverlaps: event.currentTarget.checked })} />
                  自動接合截圖重複的部分
                </label>
                {joinOverlaps && items.length > 1 && (
                  <span className="field__hint" role="status">
                    {joined ? `已接合 ${joined} 處，請在預覽確認內容連續`
                      : reversed ? '這些截圖的順序好像相反' : '沒有找到重複的部分。截圖時每張留約四分之一畫面重疊最容易接上'}
                  </span>
                )}
                {reversed && (
                  <button type="button" className="btn btn--secondary" disabled={busy}
                    onClick={() => replaceItems([...items].reverse(), '已反轉順序')}>反轉順序</button>
                )}
              </div>
            )}
            <div className="pdf-file-actions">
              <button type="button" className="btn btn--primary" disabled={busy || items.length < 2} onClick={() => void render()}>產生圖片</button>
              {progress?.action === '處理' && <button type="button" className="btn btn--secondary" onClick={() => {
                task.current?.cancel();
                setProgress(null);
                setMessage('已取消');
              }}>取消</button>}
              {result && <a className="btn btn--secondary" href={result.url} download={result.name}>下載圖片</a>}
              <button type="button" className="btn btn--secondary" disabled={busy || items.length < 2} onClick={() => replaceItems(
                [...items].sort((a, b) => a.file.name.localeCompare(b.file.name, 'zh-Hant', { numeric: true })), '已依檔名排序',
              )}>依檔名排序</button>
              <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => replaceItems([])}>清空</button>
            </div>
          </>
        )}
        <p role="status">
          {progress ? `正在${progress.action} ${progress.done}／${progress.total} 張…` : result
            ? `完成：${result.width} × ${result.height}，${formatBytes(result.byteLength)}${result.reduced ? '（已縮小到可以處理的尺寸）' : ''}`
            : message || (items.length === 1 ? '請再加入至少一張圖片' : '')}
        </p>
        {error && <p role="alert" className="alert alert--error collage-errors">{error}</p>}
        {items.length > 0 && collage && (
          <>
            <Preview items={items} collage={collage} layout={layout} background={settings.background} />
            <SortableCards items={items} label="圖片順序" unit="張" disabled={busy} nameOf={({ file }) => file.name}
              onChange={replaceItems}
              renderThumbnail={(item) => <Thumbnail source={item.preview} name={item.file.name} />}
              renderDetails={(item) => <p className="pdf-page__name" title={item.file.name}><span>{item.file.name}</span></p>} />
          </>
        )}
      </section>
    </>
  );
}

function Preview({ items, collage, layout, background }: {
  items: Item[]; collage: ReturnType<typeof layoutCollage>; layout: CollageLayout; background: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!canvas.current || !context) return;
    const { width, height, placements } = collage;
    const wanted = layout === 'column' ? 720 / width : layout === 'row' ? 480 / height : 1200 / Math.max(width, height);
    const scale = Math.min(1, wanted, 16_000 / Math.max(width, height));
    canvas.current.width = Math.max(1, Math.round(width * scale));
    canvas.current.height = Math.max(1, Math.round(height * scale));
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.current.width, canvas.current.height);
    items.forEach((item, index) => drawPlacement(context, item.preview, item.width, placements[index], scale));
  });
  return (
    <div className={`collage-preview collage-preview--${layout}`} tabIndex={0} role="group" aria-label="預覽，可以捲動">
      <canvas ref={canvas} role="img" aria-label="拼貼預覽" />
    </div>
  );
}

function Thumbnail({ source, name }: { source: ImageBitmap; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!canvas.current) return;
    const scale = Math.min(1, 240 / Math.max(source.width, source.height));
    canvas.current.width = Math.max(1, Math.round(source.width * scale));
    canvas.current.height = Math.max(1, Math.round(source.height * scale));
    canvas.current.getContext('2d')?.drawImage(source, 0, 0, canvas.current.width, canvas.current.height);
  }, [source]);
  return <span className="collage-thumb"><canvas ref={canvas} role="img" aria-label={`${name}的縮圖`} /></span>;
}
