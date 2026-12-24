import { useEffect, useMemo, useRef, useState } from 'react';
import type { Box } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import {
  cutRows, gridArea, gridParts, partName, rowParts, SPLIT_MAX_BYTES, SPLIT_MAX_PARTS, SPLIT_MAX_SIDE, type SplitGrid, type SplitLength,
} from '../lib/image-split';
import { openSplitSource, splitImage, type SplitSource } from '../lib/image-split-render';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { AdjustableBox, boxStyle, CORNERS } from './AdjustableBox';
import { FilePicker } from './FilePicker';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import { useEntryMode } from './ToolPane';

type Mode = 'grid' | 'long';
type Photo = SplitSource & { url: string };
type Part = { name: string; url: string; blob: Blob; width: number; height: number };

const MODES: ReadonlyArray<{ id: Mode; title: string; desc: string }> = [
  { id: 'grid', title: '切成格子', desc: '九宮格，或把全景照切成連續貼文' },
  { id: 'long', title: '長圖切段', desc: '長截圖切成多張，避開文字' },
];
const SHAPES = [
  { value: 1, label: '正方形（1:1）' },
  { value: 4 / 5, label: '直式（4:5）' },
  { value: 3 / 4, label: '直式（3:4）' },
  { value: 9 / 16, label: '手機螢幕（9:16）' },
  { value: 4 / 3, label: '橫式（4:3）' },
  { value: 0, label: '不裁切，整張平均分' },
];
const SIDES = Array.from({ length: SPLIT_MAX_SIDE }, (_, index) => index + 1);
/** 每張太矮沒有意義，也會切出太多張。 */
const MIN_HEIGHT = 100;

function save(url: string, name: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
}

interface SplitWorkbenchProps {
  wasmReady: boolean;
  buildZip: (files: Array<{ name: string; buffer: ArrayBuffer }>) => Promise<ArrayBuffer>;
}

/** 把一張圖片切成格子，或把長圖切成幾段。 */
export default function SplitWorkbench({ wasmReady, buildZip }: SplitWorkbenchProps) {
  const [mode, setMode] = useState<Mode>('grid');
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [grid, setGrid] = useState<SplitGrid>({ columns: 3, rows: 3, ratio: 1 });
  const [area, setArea] = useState<Box | null>(null);
  const [by, setBy] = useState<SplitLength['by']>('count');
  const [count, setCount] = useState(3);
  const [height, setHeight] = useState(1920);
  const [avoidText, setAvoidText] = useState(true);
  const [parts, setParts] = useState<Part[]>([]);
  const [busy, setBusy] = useState<'load' | 'split' | 'zip' | null>(null);
  const [error, setError] = useState('');
  /** 取消或重來後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);

  const photoUrl = photo?.url;
  useEffect(() => () => { if (photoUrl) URL.revokeObjectURL(photoUrl); }, [photoUrl]);
  const shown = useRef(parts);
  shown.current = parts;
  useEffect(() => () => {
    run.current++;
    clearParts();
  }, []);

  function clearParts() {
    for (const { url } of shown.current) URL.revokeObjectURL(url);
    shown.current = [];
  }

  /** 換了設定，先前切好的就不能再當成新的。 */
  function outdate(): number {
    clearParts();
    setParts([]);
    setError('');
    setBusy(null);
    return ++run.current;
  }

  useEntryMode(MODES, busy !== null, changeMode);
  function changeMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    outdate();
  }

  async function open(file: File) {
    const current = outdate();
    setBusy('load');
    try {
      const source = await openSplitSource(file);
      if (run.current !== current) return;
      setPhoto({ ...source, url: URL.createObjectURL(file) });
      setArea(gridArea(grid, source));
      // 每張大約是一個手機畫面。
      setCount(Math.min(SPLIT_MAX_PARTS, Math.max(2, Math.round(source.height / ((source.width * 16) / 9)))));
      setHeight(Math.min(source.height, Math.max(MIN_HEIGHT, Math.round((source.width * 16) / 9))));
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, '無法開啟圖片'));
    } finally {
      if (run.current === current) setBusy(null);
    }
  }

  function changeGrid(patch: Partial<SplitGrid>) {
    const next = { ...grid, ...patch };
    setGrid(next);
    if (photo) setArea(gridArea(next, photo, area ?? undefined));
    outdate();
  }

  const boxes = useMemo(() => {
    if (!photo || !area) return [];
    if (mode === 'grid') return gridParts(grid, area);
    return rowParts(cutRows(photo.height, by === 'count' ? { by, count } : { by, height }, avoidText ? photo.edges : undefined), photo);
  }, [photo, area, mode, grid, by, count, height, avoidText]);
  const problem = boxes.some((box) => box.width < 1 || box.height < 1) ? '圖片太小，切不出這麼多張'
    : boxes.length > SPLIT_MAX_SIDE ** 2 ? `最多切成 ${SPLIT_MAX_SIDE ** 2} 張，請提高每張的高度`
      : boxes.length < 2 ? (mode === 'grid' ? '請選兩張以上' : '圖片沒有超過這個高度，不必切開') : '';

  async function split() {
    if (!photo) return;
    const current = outdate();
    setBusy('split');
    const done: Part[] = [];
    try {
      for await (const blob of splitImage(photo, boxes)) {
        if (run.current !== current) return;
        const { width, height: tall } = boxes[done.length]!;
        done.push({ name: partName(photo.file.name, blob.type, done.length, boxes.length), url: URL.createObjectURL(blob), blob, width, height: tall });
        shown.current = [...done];
        setParts(shown.current);
      }
    } catch (failure) {
      if (run.current === current) {
        outdate();
        setError(errorMessage(failure, '無法切開圖片，請重試'));
      }
    } finally {
      if (run.current === current) setBusy(null);
    }
  }

  async function downloadAll() {
    const current = run.current;
    setBusy('zip');
    try {
      const files = await Promise.all(parts.map(async ({ name, blob }) => ({ name, buffer: await blob.arrayBuffer() })));
      const url = URL.createObjectURL(new Blob([await buildZip(files)], { type: 'application/zip' }));
      save(url, `${photo!.file.name.replace(/\.[^.]+$/, '') || 'image'}-split.zip`);
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setError('無法打包 ZIP，請逐張下載');
    } finally {
      if (run.current === current) setBusy(null);
    }
  }

  const finished = parts.length > 0 && busy !== 'split';
  const total = parts.reduce((sum, { blob }) => sum + blob.size, 0);
  const each = boxes[0] && (boxes.every(({ width, height: tall }) => width === boxes[0]!.width && tall === boxes[0]!.height)
    ? `，每張 ${boxes[0].width} × ${boxes[0].height}` : '');

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">圖片分割</h1>
        <p className="hero__desc">把照片切成九宮格，或把長截圖切成好幾張。尺寸不縮小，格式和原圖一樣，檔案不會離開你的裝置。</p>
      </section>
      <ModeSwitch label="切法" modes={MODES} value={mode} disabled={busy !== null} onChange={changeMode} />
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP"
        limits="最大 50 MB、6,400 萬像素" maxBytes={SPLIT_MAX_BYTES} disabled={busy !== null} current={photo?.file.name}
        onFiles={([file]) => void open(file!)} />
      {photo && area && (
        <section className="panel" aria-label="分割設定" aria-busy={busy !== null}>
          {mode === 'grid' ? (
            <fieldset className="field-grid" disabled={busy !== null}>
              <label className="field">
                <span className="field__label">橫向幾張</span>
                <select className="field__input" value={grid.columns} onChange={(event) => changeGrid({ columns: Number(event.currentTarget.value) })}>
                  {SIDES.map((side) => <option key={side} value={side}>{side}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">直向幾張</span>
                <select className="field__input" value={grid.rows} onChange={(event) => changeGrid({ rows: Number(event.currentTarget.value) })}>
                  {SIDES.map((side) => <option key={side} value={side}>{side}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">每張的形狀</span>
                <select className="field__input" value={grid.ratio ?? 0}
                  onChange={(event) => changeGrid({ ratio: Number(event.currentTarget.value) || null })}>
                  {SHAPES.map(({ value, label }) => <option key={label} value={value}>{label}</option>)}
                </select>
                {grid.ratio && <span className="field__hint">拖曳方框，選擇要留下的範圍</span>}
              </label>
            </fieldset>
          ) : (
            <>
              <fieldset className="field-grid" disabled={busy !== null}>
                <label className="field">
                  <span className="field__label">怎麼分</span>
                  <select className="field__input" value={by} onChange={(event) => {
                    setBy(event.currentTarget.value as SplitLength['by']);
                    outdate();
                  }}>
                    <option value="count">指定張數</option>
                    <option value="height">指定每張最高多少</option>
                  </select>
                </label>
                {by === 'count' ? (
                  <NumberField id="split-count" label="切成幾張" value={count} min={2} max={SPLIT_MAX_PARTS}
                    onChange={(value) => { setCount(value); outdate(); }} />
                ) : (
                  <NumberField id="split-height" label="每張最高（px）" value={height} min={MIN_HEIGHT} max={Math.max(MIN_HEIGHT, photo.height)}
                    onChange={(value) => { setHeight(value); outdate(); }} />
                )}
              </fieldset>
              <label className="checkbox-row">
                <input type="checkbox" checked={avoidText} disabled={busy !== null} onChange={(event) => {
                  setAvoidText(event.currentTarget.checked);
                  outdate();
                }} />
                避開文字，切在附近的空白處
              </label>
            </>
          )}
          <div className={`split-viewport ${mode === 'long' ? 'split-viewport--long' : ''}`}
            {...(mode === 'long' && { tabIndex: 0, role: 'group', 'aria-label': '預覽，可以捲動' })}>
            <div className="split-stage" style={mode === 'long' ? undefined
              : { aspectRatio: `${photo.width} / ${photo.height}`, width: `min(100%, calc(min(60vh, 560px) * ${photo.width / photo.height}))` }}>
              <img src={photo.url} alt={`${photo.file.name}的分割預覽`} draggable={false} />
              {mode === 'grid' && grid.ratio && (
                <>
                  <div className="crop-shade" aria-hidden="true"><div style={boxStyle(area, photo)} /></div>
                  {busy === null && <AdjustableBox className="crop-box" label="要留下的範圍，可用方向鍵移動" box={area} image={photo}
                    ratio={(grid.columns * grid.ratio) / grid.rows} handles={CORNERS}
                    onChange={(box) => { setArea(box); outdate(); }} />}
                </>
              )}
              {!problem && boxes.map((box, index) => (
                <span key={index} className="split-part" aria-hidden="true" style={boxStyle(box, photo)}><b>{index + 1}</b></span>
              ))}
            </div>
          </div>
          {parts.length > 0 && (
            <>
              <ol className="pdf-pages split-results" aria-label="切好的圖片">
                {parts.map(({ name, url, blob, width, height: tall }, index) => (
                  <li key={name} className="pdf-page">
                    <img src={url} alt={`第 ${index + 1} 張`} loading="lazy" />
                    <span className="pdf-page__name">
                      <strong>第 {index + 1} 張</strong>
                      <span>{width} × {tall}</span>
                      <span>{formatBytes(blob.size)}</span>
                    </span>
                    <button type="button" className="btn btn--secondary" disabled={busy === 'split'} aria-label={`下載第 ${index + 1} 張`}
                      onClick={() => save(url, name)}>下載</button>
                  </li>
                ))}
              </ol>
              {mode === 'grid' && grid.rows > 1 && finished && (
                <p className="field__hint split-note">發到社群時從第 {parts.length} 張開始、最後才發第 1 張，個人頁面才會拼回原圖。</p>
              )}
            </>
          )}
        </section>
      )}
      {photo || busy ? (
        <ActionBar error={error} progress={busy === 'split' ? Math.round((parts.length / boxes.length) * 100) : null}
          status={busy === 'load' ? '正在開啟圖片…' : busy === 'zip' ? '正在打包 ZIP…' : busy === 'split' ? `正在切第 ${parts.length + 1}／${boxes.length} 張…`
            : finished ? `完成 ${parts.length} 張，合計 ${formatBytes(total)}` : problem || `切成 ${boxes.length} 張${each}`}>
          <button type="button" className={`btn ${finished ? 'btn--secondary' : 'btn--primary'}`} disabled={!photo || busy !== null || problem !== ''}
            onClick={() => void split()}>切成 {problem ? '多' : boxes.length} 張</button>
          {busy === 'split' && <button type="button" className="btn btn--secondary" onClick={outdate}>取消</button>}
          {finished && <ContinueButton disabled={busy !== null}
            onUse={(deliver) => deliver(...parts.map(({ name, blob }) => new File([blob], name, { type: blob.type })))} />}
          {finished && <button type="button" className="btn btn--primary" disabled={busy !== null || !wasmReady} onClick={() => void downloadAll()}>
            下載全部（ZIP）
          </button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
