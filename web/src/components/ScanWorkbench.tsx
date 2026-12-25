import { useEffect, useRef, useState } from 'react';
import type { Size } from '../lib/crop-box';
import { editedName } from '../lib/edited-name';
import { errorMessage } from '../lib/error-message';
import { formatBytes, uniqueNames } from '../lib/format';
import { saveFile, type Deliver } from '../lib/save-file';
import { WHOLE_PHOTO, type Corners } from '../lib/scan-detect';
import { flatSize, SCAN_LONGEST, SCAN_MAX_BYTES, SCAN_MAX_FILES, turnCorners, type PaperId, type ScanEffect, type ScanLook } from '../lib/scan-flatten';
import { ScanWorker } from '../lib/scan-job';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { CornerStage } from './CornerStage';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { ListTools, SortableCards, sortByName } from './SortableCards';

const PHOTOS = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp';
const PREVIEW_LONGEST = 1100;
const CARD_LONGEST = 320;
/** 長邊低於這個像素，印在 A4 上的小字就看不清楚。 */
const CLEAR_LONGEST = 1100;

const EFFECTS: ReadonlyArray<{ id: ScanEffect; label: string }> = [
  { id: 'clean', label: '去陰影，保留顏色' },
  { id: 'mono', label: '黑白，文字最清楚' },
  { id: 'none', label: '不調整，只拉正' },
];
const PAPERS: ReadonlyArray<{ id: PaperId; label: string }> = [
  { id: 'auto', label: '自動判斷' },
  { id: 'a4', label: 'A4' },
  { id: 'card', label: '證件或卡片' },
];

type Entry = {
  id: number;
  file: File;
  size: Size;
  /** 自動找到的四個角；找不到是 null。 */
  found: Corners | null;
  corners: Corners;
  /** 結果順時針轉幾次 90 度。 */
  turns: number;
};

interface ScanWorkbenchProps {
  wasmReady: boolean;
  buildZip: (files: Array<{ name: string; buffer: ArrayBuffer }>) => Promise<ArrayBuffer>;
}

/** 把斜拍的文件拉正、去陰影，存成一份 PDF 或好幾張圖片。 */
export default function ScanWorkbench({ wasmReady, buildZip }: ScanWorkbenchProps) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selected, setSelected] = useState(0);
  const [look, setLook] = useState<ScanLook>({ paper: 'auto', effect: 'clean' });
  const [output, setOutput] = useState<'pdf' | 'jpeg'>('pdf');
  const [loading, setLoading] = useState<{ done: number; total: number } | null>(null);
  /** 做好幾張；沒有在輸出時是 null。 */
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const editor = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);
  const preview = useRef<ScanWorker | null>(null);
  const job = useRef<ScanWorker | null>(null);
  /** 清空或離開後，還在讀的照片就不要了。 */
  const run = useRef(0);
  const busy = progress !== null;
  const locked = busy || loading !== null;
  const at = Math.max(0, entries.findIndex(({ id }) => id === selected));
  const current = entries[at];

  useEffect(() => () => {
    run.current++;
    preview.current?.close();
    preview.current = null;
    job.current?.close();
  }, []);

  function touch(note = '') {
    setMessage(note);
    setError('');
  }

  async function addFiles(files: File[]) {
    if (entries.length + files.length > SCAN_MAX_FILES) {
      setError(`最多 ${SCAN_MAX_FILES} 張，請分批處理`);
      return;
    }
    touch();
    const token = ++run.current;
    const worker = preview.current ??= new ScanWorker();
    const problems: string[] = [];
    // 一次只讀一張，手機的記憶體才夠用。
    for (const [index, file] of files.entries()) {
      setLoading({ done: index, total: files.length });
      const id = ++nextId.current;
      try {
        const { corners, ...size } = await worker.open(id, file);
        if (run.current !== token) return;
        setEntries((list) => [...list, { id, file, size, found: corners, corners: corners ?? WHOLE_PHOTO, turns: 0 }]);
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
    setEntries((list) => list.map((entry) => (entry.id === current.id ? { ...entry, ...patch } : entry)));
  }

  function replaceEntries(next: Entry[], note = '') {
    preview.current?.forget(entries.filter((entry) => !next.includes(entry)).map(({ id }) => id));
    // 移除正在調整的那一張時，改看原本排在後面的。
    if (current && !next.includes(current)) setSelected((entries.slice(at + 1).find((entry) => next.includes(entry)) ?? next.at(-1))?.id ?? 0);
    setEntries(next);
    touch(note);
  }

  function adjust(id: number) {
    setSelected(id);
    editor.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }

  function stop() {
    job.current?.close();
    job.current = null;
    setProgress(null);
  }

  async function download(deliver: Deliver, zip: boolean) {
    touch();
    setProgress(0);
    // 另外開一個背景工作：取消時直接關掉，預覽不受影響。
    const worker = job.current = new ScanWorker();
    const pages = entries.map(({ file, corners, turns }) => ({ file, corners: turnCorners(corners, turns) }));
    try {
      const blobs = await worker.export(pages, look, output, setProgress);
      let files: File[];
      if (output === 'pdf') {
        files = [new File(blobs, `${entries[0].file.name.replace(/\.[^.]+$/, '')}-scan.pdf`, { type: 'application/pdf' })];
      } else {
        const names = uniqueNames(entries.map(({ file }) => editedName(file.name, 'image/jpeg', 'scan')));
        files = blobs.map((blob, index) => new File([blob], names[index], { type: blob.type }));
      }
      const total = files.reduce((sum, { size }) => sum + size, 0);
      if (zip && files.length > 1) {
        const packed = await buildZip(await Promise.all(files.map(async (file) => ({ name: file.name, buffer: await file.arrayBuffer() }))));
        files = [new File([packed], 'scans.zip', { type: 'application/zip' })];
      }
      if (job.current !== worker) return;
      stop();
      deliver(...files);
      setMessage(`完成 ${entries.length} 張，${formatBytes(total)}`);
    } catch (failure) {
      if (job.current !== worker) return;
      stop();
      setError(errorMessage(failure, '無法產生掃描檔，請重試'));
    }
  }

  const status = loading ? `正在讀取 ${loading.done + 1}／${loading.total} 張…`
    : busy ? `處理中 ${progress}／${entries.length} 張` : message || `${entries.length} 張照片`;
  return (
    <>
      <Hero tool="scan">把手機拍的文件拉正、去掉陰影，存成 PDF 或圖片。可以一次處理很多張。</Hero>
      <FilePicker what="照片" accept={PHOTOS} formats="JPEG、PNG、WebP" multiple limits={`最多 ${SCAN_MAX_FILES} 張，單張最大 ${SCAN_MAX_BYTES / 1024 / 1024} MB`}
        maxBytes={SCAN_MAX_BYTES} disabled={locked} current={entries.length ? `已加入 ${entries.length} 張照片` : undefined} onFiles={(files) => void addFiles(files)} />
      <section className="panel scan" aria-label="掃描設定" aria-busy={locked} hidden={!entries.length}>
        {current && <>
          <div ref={editor} className="scan__editor">
            {entries.length > 1 && (
              <div className="page-turner">
                <button type="button" className="btn btn--secondary" disabled={at === 0} onClick={() => setSelected(entries[at - 1].id)}>上一張</button>
                <span className="page-turner__jump">第 {at + 1}／{entries.length} 張</span>
                <button type="button" className="btn btn--secondary" disabled={at === entries.length - 1} onClick={() => setSelected(entries[at + 1].id)}>下一張</button>
              </div>
            )}
            <div className="scan__columns">
              <div>
                <CornerStage file={current.file} corners={current.corners} disabled={busy} onChange={(corners) => { if (corners !== current.corners) change({ corners }); }} />
                <div className="transform-toolbar">
                  <button type="button" className="btn btn--secondary" disabled={busy || !current.found || current.corners === current.found}
                    onClick={() => change({ corners: current.found! })}>自動找邊</button>
                  <button type="button" className="btn btn--secondary" disabled={busy || current.corners === WHOLE_PHOTO}
                    onClick={() => change({ corners: WHOLE_PHOTO })}>整張照片</button>
                </div>
                <div className="crop-notes">
                  {current.found ? <p>四個點要對準紙張的角，沒對準就拖曳調整。</p>
                    : <p className="crop-notes__warn">找不到紙張的邊，請把四個點拖到紙張的角。</p>}
                  {look.paper !== 'card' && Math.max(...Object.values(flatSize(current.corners, current.size, look.paper, SCAN_LONGEST))) < CLEAR_LONGEST
                    && <p className="crop-notes__warn">選取的範圍太小，小字可能看不清楚。靠近一點重拍會更好。</p>}
                </div>
              </div>
              <div>
                <ScanPreview key={current.id} worker={preview.current!} entry={current} look={look} longest={PREVIEW_LONGEST} label="拉正後的樣子" />
                <div className="transform-toolbar">
                  <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => change({ turns: (current.turns + 1) % 4 })}>向右轉 90°</button>
                </div>
              </div>
            </div>
          </div>
          <fieldset className="field-grid" disabled={busy}>
            <label className="field">
              <span className="field__label">效果</span>
              <select className="field__input" value={look.effect} onChange={(event) => { setLook({ ...look, effect: event.currentTarget.value as ScanEffect }); touch(); }}>
                {EFFECTS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </fieldset>
          <Fold title="紙張與存檔格式" value={`${PAPERS.find(({ id }) => id === look.paper)!.label} · ${output === 'pdf' ? 'PDF' : 'JPEG'}`}>
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">紙張</span>
                <select className="field__input" value={look.paper} onChange={(event) => { setLook({ ...look, paper: event.currentTarget.value as PaperId }); touch(); }}>
                  {PAPERS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">存成</span>
                <select className="field__input" value={output} onChange={(event) => { setOutput(event.currentTarget.value as 'pdf' | 'jpeg'); touch(); }}>
                  <option value="pdf">一份 PDF，每張一頁</option>
                  <option value="jpeg">JPEG 圖片</option>
                </select>
              </label>
            </fieldset>
          </Fold>
          <ListTools count={`${entries.length} 張照片`} disabled={locked}
            onSort={entries.length > 1 ? () => replaceEntries(sortByName(entries), '已依檔名排序') : undefined} onClear={() => replaceEntries([])} />
          {entries.length > 1 && (
            <SortableCards items={entries} label="照片順序" unit="張" disabled={locked} nameOf={({ file }) => file.name} onChange={replaceEntries}
              renderThumbnail={(entry) => <ScanPreview worker={preview.current!} entry={entry} look={look} longest={CARD_LONGEST} label={`${entry.file.name}的縮圖`} />}
              renderDetails={({ file, found }) => (
                <p className="pdf-page__name" title={file.name}>
                  <span>{file.name}</span>
                  {!found && <span className="crop-notes__warn">請調整</span>}
                </p>
              )}
              renderActions={({ id }, position) => (
                <button type="button" className={`btn btn--secondary ${id === current.id ? 'btn--active' : ''}`} disabled={busy} aria-pressed={id === current.id}
                  aria-label={`調整第 ${position} 張`} onClick={() => adjust(id)}>調整</button>
              )} />
          )}
        </>}
      </section>
      {entries.length > 0 || loading ? (
        <ActionBar error={error} progress={busy ? Math.round((progress / entries.length) * 100) : null} status={status}>
          {busy && <button type="button" className="btn btn--secondary" onClick={() => { stop(); setMessage('已取消'); }}>取消</button>}
          {entries.length > 0 && <>
            <ContinueButton disabled={locked} onUse={(deliver) => void download(deliver, false)} />
            <button type="button" className="btn btn--primary" disabled={locked || (output === 'jpeg' && entries.length > 1 && !wasmReady)}
              onClick={() => void download(saveFile, true)}>
              {output === 'pdf' ? '下載 PDF' : entries.length > 1 ? '下載全部（ZIP）' : '下載 JPEG'}
            </button>
          </>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}

/** 處理好的頁面。拖曳時一直有新的要求，前一張畫完才送下一個，而且只畫最新的。 */
function ScanPreview({ worker, entry: { id, corners, turns }, look, longest, label }: {
  worker: ScanWorker; entry: Entry; look: ScanLook; longest: number; label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const wanted = useRef<{ corners: Corners; look: ScanLook } | null>(null);
  const drawing = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    wanted.current = { corners: turnCorners(corners, turns), look };
    if (!drawing.current) void draw();
  }, [corners, turns, look]);
  useEffect(() => () => { wanted.current = null; }, []);

  async function draw() {
    drawing.current = true;
    try {
      let asked;
      do {
        asked = wanted.current!;
        const { data, width, height } = await worker.preview(id, asked.corners, asked.look, longest);
        if (!canvas.current) return;
        canvas.current.width = width;
        canvas.current.height = height;
        canvas.current.getContext('2d')?.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
        setFailed(false);
      } while (wanted.current && wanted.current !== asked);
    } catch {
      setFailed(true);
    } finally {
      drawing.current = false;
    }
  }

  return (
    <span className="pdf-page__sheet">
      <canvas ref={canvas} className="scan-preview" role="img" aria-label={label} hidden={failed} />
      {failed && <span>無法顯示預覽</span>}
    </span>
  );
}
