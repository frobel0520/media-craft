import { useEffect, useMemo, useRef, useState } from 'react';
import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { PHOTO_ACCEPT, PHOTO_FORMATS } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { CARD_KINDS, COPY_MAX_FILES, COPY_MAX_TEXT, copyText, drawCard, fitsSideBySide, paperOf, placeCards, printedSize, type CardKind, type CopyLook, type Placed } from '../lib/id-copy';
import type { CopyOutput } from '../lib/id-copy-render';
import { A4 } from '../lib/label-sheet';
import { saveFile, type Deliver } from '../lib/save-file';
import { WHOLE_PHOTO, type Corners } from '../lib/scan-detect';
import { flatSize, SCAN_MAX_BYTES, turnCorners, type ScanEffect } from '../lib/scan-flatten';
import { ScanWorker } from '../lib/scan-job';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { ContinueButton } from './ContinueButton';
import { CornerStage } from './CornerStage';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { PageTurner } from './PdfPageStage';
import { ListTools, SortableCards } from './SortableCards';

const PREVIEW_WIDTH = 1050;
const CARD_LONGEST = 700;
/** 照片裡的證件小於這麼多像素，印出來的小字看不清楚（約 250 dpi）。 */
const CLEAR_LONGEST = 840;

const EFFECTS: ReadonlyArray<{ id: ScanEffect; label: string }> = [
  { id: 'none', label: '和照片一樣' }, { id: 'bright', label: '調亮' }, { id: 'gray', label: '調亮，變成灰階' },
];
const OUTPUTS: ReadonlyArray<{ id: CopyOutput; label: string; short: string }> = [
  { id: 'pdf', label: 'PDF，A4 直接列印', short: 'PDF' }, { id: 'cards', label: 'JPEG，只留證件（適合上傳）', short: 'JPEG' }, { id: 'page', label: 'JPEG，整張 A4', short: 'JPEG' },
];
const PURPOSES = ['僅供申辦門號使用', '僅供租屋簽約使用', '僅供開戶使用', '僅供報到使用', '僅供申請補助使用'];

type Entry = {
  id: number;
  file: File;
  size: Size;
  /** 自動找到的四個角；找不到是 null。 */
  found: Corners | null;
  corners: Corners;
  turns: number;
};

/** 證件正反面拉正後排成一張 A4，蓋上「僅供…使用」。 */
export default function IdCopyWorkbench() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selected, setSelected] = useState(0);
  const [kind, setKind] = useState<CardKind>('card');
  const [text, setText] = useState('');
  const [dated, setDated] = useState(true);
  const [look, setLook] = useState({ color: '#1f2937', opacity: 35, size: 8 });
  const [enlarged, setEnlarged] = useState(false);
  const [wantsPairs, setPairs] = useState(false);
  const [effect, setEffect] = useState<ScanEffect>('none');
  const [output, setOutput] = useState<CopyOutput>('pdf');
  const [turned, setTurned] = useState(0);
  const [loading, setLoading] = useState<{ done: number; total: number } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const editor = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);
  const reader = useRef<ScanWorker | null>(null);
  const job = useRef<ScanWorker | null>(null);
  /** 清空或離開後，還在讀的照片就不要了。 */
  const run = useRef(0);
  const today = useRef(new Date());
  const busy = progress !== null;
  const locked = busy || loading !== null;
  const at = Math.max(0, entries.findIndex(({ id }) => id === selected));
  const current = entries[at];

  useEffect(() => () => {
    run.current++;
    reader.current?.close();
    reader.current = null;
    job.current?.close();
  }, []);

  const scale = enlarged && kind !== 'other' ? 1.5 : 1;
  const pairsFit = fitsSideBySide({ kind, scale });
  const sideBySide = wantsPairs && pairsFit;
  const words = copyText(text, dated ? today.current : null);
  const copyLook = useMemo<CopyLook>(() => ({ kind, scale, sideBySide, effect, mark: { ...look, text: words } }), [kind, scale, sideBySide, effect, look, words]);
  const paper = paperOf(kind);
  const placed = useMemo(() => placeCards(entries.map(({ corners, turns, size }) => (
    printedSize(flatSize(turnCorners(corners, turns), size, paper, 3000), { kind, scale, sideBySide })
  )), sideBySide), [entries, paper, kind, scale, sideBySide]);
  const pageCount = (placed.at(-1)?.page ?? 0) + 1;
  const page = Math.min(turned, pageCount - 1);
  const pictures = useFlatCards(reader, entries, paper, effect);
  const cards = useMemo(() => placed.filter((place) => place.page === page).map((place) => ({ ...place, picture: pictures.get(entries[place.index]!.id) })), [placed, page, pictures, entries]);
  const small = entries.findIndex(({ corners, size }) => Math.max(...Object.values(flatSize(corners, size, paper, 3000))) < CLEAR_LONGEST);

  function touch(note = '') {
    setMessage(note);
    setError('');
  }

  async function addFiles(files: File[]) {
    if (entries.length + files.length > COPY_MAX_FILES) {
      setError(`最多 ${COPY_MAX_FILES} 張，請分批處理`);
      return;
    }
    touch();
    const token = ++run.current;
    const worker = reader.current ??= new ScanWorker();
    const problems: string[] = [];
    for (const [index, file] of files.entries()) {
      setLoading({ done: index, total: files.length });
      const id = ++nextId.current;
      try {
        const { corners, ...size } = await worker.open(id, file);
        if (run.current !== token) return;
        const placedCorners = corners ?? WHOLE_PHOTO;
        // 直著拍的證件先轉成橫的。
        const flat = flatSize(placedCorners, size, paper, 1000);
        setEntries((list) => [...list, { id, file, size, found: corners, corners: placedCorners, turns: flat.width < flat.height ? 1 : 0 }]);
        if (index === 0) setSelected(id);
      } catch (failure) {
        if (run.current !== token) return;
        problems.push(`${file.name}：${errorMessage(failure, '無法讀取這張圖片')}`);
      }
    }
    setLoading(null);
    setError(problems.join('；'));
  }

  function change(patch: Partial<Entry>) {
    touch();
    setEntries((list) => list.map((entry) => (entry.id === current!.id ? { ...entry, ...patch } : entry)));
  }

  function replaceEntries(next: Entry[], note = '') {
    reader.current?.forget(entries.filter((entry) => !next.includes(entry)).map(({ id }) => id));
    if (current && !next.includes(current)) setSelected((entries.slice(at + 1).find((entry) => next.includes(entry)) ?? next.at(-1))?.id ?? 0);
    setEntries(next);
    touch(note);
  }

  function stop() {
    job.current?.close();
    job.current = null;
    setProgress(null);
  }

  async function download(deliver: Deliver) {
    touch();
    setProgress(0);
    // 另外開一個背景工作：取消時直接關掉，預覽不受影響。
    const worker = job.current = new ScanWorker();
    try {
      const blobs = await worker.copy(entries.map(({ file, corners, turns }) => ({ file, corners: turnCorners(corners, turns) })), copyLook, output, setProgress);
      if (job.current !== worker) return;
      stop();
      const type = output === 'pdf' ? 'pdf' : 'jpg';
      const files = blobs.map((blob, index) => new File([blob], `id-copy${blobs.length > 1 ? `-${index + 1}` : ''}.${type}`, { type: blob.type }));
      deliver(...files);
      setMessage(`完成，${formatBytes(files.reduce((sum, { size }) => sum + size, 0))}`);
    } catch (failure) {
      if (job.current !== worker) return;
      stop();
      setError(errorMessage(failure, '無法產生證件影本，請重試'));
    }
  }

  /** 改了設定，先前的訊息就不算數。 */
  const setting = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    touch();
  };
  const setMark = setting((patch: Partial<typeof look>) => setLook({ ...look, ...patch }));
  const status = loading ? `正在讀取 ${loading.done + 1}／${loading.total} 張…`
    : busy ? `處理中 ${progress}／${entries.length} 張` : message || (words ? `${entries.length} 張，${pageCount} 頁` : '還沒寫用途，也可以直接下載');

  return (
    <>
      <Hero tool="id-copy">身分證、健保卡或存摺的正反面拉正，照實際大小排成一張 A4，再蓋上「僅供…使用」。</Hero>
      <FilePicker what="證件照片" accept={PHOTO_ACCEPT} formats={PHOTO_FORMATS} multiple limits={`正面、反面一起選，最多 ${COPY_MAX_FILES} 張`}
        maxBytes={SCAN_MAX_BYTES} disabled={locked} current={entries.length ? `已加入 ${entries.length} 張照片` : undefined} onFiles={(files) => void addFiles(files)} />
      <section className="panel scan" aria-label="證件影本設定" aria-busy={locked} hidden={!entries.length}>
        {current && <>
          <fieldset className="field-grid" disabled={busy}>
            <label className="field">
              <span className="field__label">證件</span>
              <select className="field__input" value={kind} onChange={(event) => setting(setKind)(event.currentTarget.value as CardKind)}>
                {CARD_KINDS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field__label">蓋上用途</span>
              <input className="field__input" value={text} maxLength={COPY_MAX_TEXT} placeholder="例如：僅供申辦門號使用" list="id-copy-purposes" autoComplete="off"
                onChange={(event) => setting(setText)(event.currentTarget.value)} />
              <datalist id="id-copy-purposes">{PURPOSES.map((purpose) => <option key={purpose} value={purpose} />)}</datalist>
            </label>
          </fieldset>
          <label className="checkbox-row">
            <input type="checkbox" checked={dated} disabled={busy} onChange={(event) => setting(setDated)(event.currentTarget.checked)} />
            一起寫上今天的日期
          </label>
          <div ref={editor} className="scan__editor">
            <div className="scan__columns">
              <div>
                <CornerStage file={current.file} corners={current.corners} disabled={busy} onChange={(corners) => { if (corners !== current.corners) change({ corners }); }} />
                <div className="transform-toolbar">
                  {entries.length > 1 && <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setSelected(entries[(at + 1) % entries.length]!.id)}>換下一張</button>}
                  <button type="button" className="btn btn--secondary" disabled={busy || !current.found || current.corners === current.found}
                    onClick={() => change({ corners: current.found! })}>自動找邊</button>
                  <button type="button" className="btn btn--secondary" disabled={busy || current.corners === WHOLE_PHOTO} onClick={() => change({ corners: WHOLE_PHOTO })}>整張照片</button>
                  <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => change({ turns: (current.turns + 1) % 4 })}>向右轉 90°</button>
                </div>
                <div className="crop-notes">
                  {current.found ? <p>第 {at + 1} 張。四個點要對準證件的角，沒對準就拖曳調整。</p>
                    : <p className="crop-notes__warn">第 {at + 1} 張找不到證件的邊，請把四個點拖到證件的角。放在深色的桌面上拍，比較容易找到。</p>}
                </div>
              </div>
              <div>
                <CopyPage cards={cards} look={copyLook} label={`第 ${page + 1} 頁的預覽`} />
                <PageTurner page={page} count={pageCount} disabled={busy} onPage={setTurned} />
              </div>
            </div>
          </div>
          {small >= 0 && <p className="alert alert--note" role="status">第 {small + 1} 張裡的證件太小，印出來的小字可能看不清楚。靠近一點重拍會更好。</p>}
          <Fold title="字的樣子" value={`深淺 ${look.opacity}% · 大小 ${look.size}%`}>
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">深淺：{look.opacity}%</span>
                <input type="range" min={15} max={80} step={5} value={look.opacity} onChange={(event) => setMark({ opacity: Number(event.currentTarget.value) })} />
              </label>
              <label className="field">
                <span className="field__label">大小：短邊的 {look.size}%</span>
                <input type="range" min={5} max={14} value={look.size} onChange={(event) => setMark({ size: Number(event.currentTarget.value) })} />
              </label>
              <ColorField id="id-copy-color" label="顏色" value={look.color} disabled={busy} onChange={(color) => setMark({ color })} />
            </fieldset>
          </Fold>
          <Fold title="大小、排列與存檔格式" value={`${enlarged && kind !== 'other' ? '放大 1.5 倍' : kind === 'other' ? '半頁以內' : '實際大小'} · ${sideBySide ? '左右' : '上下'}排 · ${OUTPUTS.find(({ id }) => id === output)!.short}`}>
            <fieldset className="field-grid" disabled={busy}>
              {kind !== 'other' && (
                <label className="field">
                  <span className="field__label">印出來的大小</span>
                  <select className="field__input" value={enlarged ? 'large' : 'actual'} onChange={(event) => setting(setEnlarged)(event.currentTarget.value === 'large')}>
                    <option value="actual">實際大小</option>
                    <option value="large">放大 1.5 倍</option>
                  </select>
                </label>
              )}
              <label className="field">
                <span className="field__label">排列</span>
                <select className="field__input" value={sideBySide ? 'pairs' : 'stack'} disabled={busy || !pairsFit} onChange={(event) => setting(setPairs)(event.currentTarget.value === 'pairs')}>
                  <option value="stack">上下排</option>
                  <option value="pairs">左右排</option>
                </select>
              </label>
              <label className="field">
                <span className="field__label">顏色與亮度</span>
                <select className="field__input" value={effect} onChange={(event) => setting(setEffect)(event.currentTarget.value as ScanEffect)}>
                  {EFFECTS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">存成</span>
                <select className="field__input" value={output} onChange={(event) => setting(setOutput)(event.currentTarget.value as CopyOutput)}>
                  {OUTPUTS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
            </fieldset>
          </Fold>
          <ListTools count={`${entries.length} 張照片`} disabled={locked} onClear={() => replaceEntries([])} />
          {entries.length > 1 && (
            <SortableCards items={entries} label="證件順序" unit="張" disabled={locked} nameOf={({ file }) => file.name} onChange={replaceEntries}
              renderThumbnail={({ id, file }) => <CardPicture picture={pictures.get(id)} label={`${file.name}的縮圖`} />}
              renderDetails={({ file, found }) => (
                <p className="pdf-page__name" title={file.name}>
                  <span>{file.name}</span>
                  {!found && <span className="crop-notes__warn">請調整</span>}
                </p>
              )}
              renderActions={({ id }, position) => (
                <button type="button" className={`btn btn--secondary ${id === current.id ? 'btn--active' : ''}`} disabled={busy} aria-pressed={id === current.id}
                  aria-label={`調整第 ${position} 張`} onClick={() => {
                    setSelected(id);
                    editor.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
                  }}>調整</button>
              )} />
          )}
        </>}
      </section>
      {entries.length > 0 || loading ? (
        <ActionBar error={error} progress={busy ? Math.round((progress / entries.length) * 100) : null} status={status}>
          {busy && <button type="button" className="btn btn--secondary" onClick={() => { stop(); setMessage('已取消'); }}>取消</button>}
          {entries.length > 0 && <>
            <ContinueButton disabled={locked} onUse={(deliver) => void download(deliver)} />
            <button type="button" className="btn btn--primary" disabled={locked} onClick={() => void download(saveFile)}>下載 {OUTPUTS.find(({ id }) => id === output)!.short}</button>
          </>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}

/** 每張拉正後的小圖。拖曳時一直有新的要求，前一張畫完才送下一個，而且只畫最新的。 */
function useFlatCards(worker: { current: ScanWorker | null }, entries: readonly Entry[], paper: ReturnType<typeof paperOf>, effect: ScanEffect): ReadonlyMap<number, HTMLCanvasElement> {
  const [pictures, setPictures] = useState<ReadonlyMap<number, HTMLCanvasElement>>(new Map());
  const drawn = useRef(new Map<number, { corners: Corners; turns: number; look: string }>());
  const wanted = useRef({ entries, paper, effect });
  const running = useRef(false);
  const look = `${paper}-${effect}`;

  useEffect(() => {
    wanted.current = { entries, paper, effect };
    if (!running.current) void draw();
  }, [entries, look]);
  useEffect(() => () => { wanted.current = { ...wanted.current, entries: [] }; }, []);

  async function draw() {
    running.current = true;
    try {
      for (;;) {
        const { entries: list, paper: as, effect: how } = wanted.current;
        const now = `${as}-${how}`;
        const next = list.find(({ id, corners, turns }) => {
          const done = drawn.current.get(id);
          return !done || done.corners !== corners || done.turns !== turns || done.look !== now;
        });
        if (!next || !worker.current) return;
        const { id, corners, turns } = next;
        // 失敗的也記下來，才不會一直重試；換了設定會再試。
        drawn.current.set(id, { corners, turns, look: now });
        try {
          const { data, width, height } = await worker.current.preview(id, turnCorners(corners, turns), { paper: as, effect: how }, CARD_LONGEST);
          const canvas = Object.assign(document.createElement('canvas'), { width, height });
          canvas.getContext('2d')?.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
          setPictures((before) => new Map(before).set(id, canvas));
        } catch {
          // 移除的照片讀不到，不必說明。
        }
      }
    } finally {
      running.current = false;
    }
  }

  return pictures;
}

/** 整張 A4 的預覽，和輸出用同一套畫法。 */
function CopyPage({ cards, look, label }: { cards: ReadonlyArray<Placed & { picture: HTMLCanvasElement | undefined }>; look: CopyLook; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const zoom = PREVIEW_WIDTH / A4.width;

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, context.canvas.width, context.canvas.height);
    for (const { picture, x, y, width, height } of cards) {
      if (!picture) continue;
      context.save();
      context.translate(x * zoom, y * zoom);
      drawCard(context, picture, { width: width * zoom, height: height * zoom }, look);
      context.restore();
    }
  }, [cards, look]);

  return <canvas ref={canvas} className="label-page" width={PREVIEW_WIDTH} height={Math.round(A4.height * zoom)} role="img" aria-label={label} />;
}

function CardPicture({ picture, label }: { picture: HTMLCanvasElement | undefined; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!picture || !canvas.current) return;
    Object.assign(canvas.current, { width: picture.width, height: picture.height });
    canvas.current.getContext('2d')?.drawImage(picture, 0, 0);
  }, [picture]);
  return <span className="pdf-page__sheet"><canvas ref={canvas} className="scan-preview" role="img" aria-label={label} /></span>;
}
