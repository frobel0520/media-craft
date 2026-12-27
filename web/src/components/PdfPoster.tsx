import { useEffect, useRef, useState } from 'react';
import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { matchesAccept, PDF_ACCEPT, PHOTO_ACCEPT, PHOTO_FORMATS } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { runPdf } from '../lib/pdf-job';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import { planPoster, POSTER_ACROSS, POSTER_MAX_SHEETS, POSTER_WIDTH, posterDpi, tileName, type PosterOptions } from '../lib/pdf-poster';
import type { PdfPreview } from '../lib/pdf-preview';
import { parsePdfPages } from '../lib/pdf-range';
import type { PosterPage } from '../lib/pdf-tiles';
import { isSvgFile } from '../lib/rasterize-svg';
import type { Deliver } from '../lib/save-file';
import { currentWasmUrl } from '../lib/wasm-url';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { NumberField } from './NumberField';
import { PdfPageStage } from './PdfPageStage';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

const DEFAULTS: PosterOptions = { paper: 'a4', turn: 'auto', by: 'sheets', across: 2, width: 60, margin: 10, overlap: 10, guides: true };
const PAPERS: ReadonlyArray<{ id: PosterOptions['paper']; label: string }> = [
  { id: 'a4', label: 'A4' }, { id: 'a3', label: 'A3' }, { id: 'b4', label: 'B4' }, { id: 'b5', label: 'B5' }, { id: 'a5', label: 'A5' }, { id: 'letter', label: 'Letter' },
];
const TURNS: ReadonlyArray<{ id: PosterOptions['turn']; label: string }> = [
  { id: 'auto', label: '自動' }, { id: 'portrait', label: '直式' }, { id: 'landscape', label: '橫式' },
];
const MARGINS = [0, 5, 10, 15];
const OVERLAPS = [0, 5, 10, 15, 20];
const PICTURES = `${PHOTO_ACCEPT},.avif,.bmp,image/avif,image/bmp,.svg,image/svg+xml`;
/** 低於這個解析度，近看就會糊。 */
const SHARP = 100;
const inCm = (points: number) => Math.round((points / 72) * 25.4) / 10;

/** 圖片先變成一頁的 PDF，和原圖一樣大；`note` 是 SVG 沒有照原樣轉的地方。 */
async function toPdf(file: File, signal: AbortSignal): Promise<{ file: File; note: string }> {
  const wasmUrl = currentWasmUrl();
  if (isSvgFile(file)) {
    const { convertSvg, describeMissing } = await import('../lib/svg-to-pdf');
    const { file: made, missing } = await convertSvg(file, { paper: 'original', wasmUrl, signal, onProgress: () => undefined });
    return { file: made, note: describeMissing(new Set(missing)) };
  }
  const { buffer } = await runPdf({ type: 'merge', inputs: [{ file, range: '', picture: true }], even: false, size: 'original', wasmUrl }, signal);
  return { file: new File([buffer], file.name.replace(/(\.[^.]+)?$/, '.pdf'), { type: 'application/pdf' }), note: '' };
}

/** 把圖片或 PDF 放大，分到好幾張紙上印，再拼成海報。 */
export function PdfPoster() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, status, error, setError, touch } = editor;
  const [options, setOptions] = useState(DEFAULTS);
  const [range, setRange] = useState('');
  const [reading, setReading] = useState(false);
  /** 使用者選的檔案；圖片已經換成 PDF，所以另外記。 */
  const [chosen, setChosen] = useState<{ file: File; kind: 'pdf' | 'picture' | 'drawing'; note: string } | null>(null);
  const [read, setRead] = useState<{ preview: PdfPreview; sizes: Size[] } | null>(null);
  const opening = useRef<AbortController | null>(null);
  const preview = source?.preview;
  const pageCount = preview?.pageCount ?? 0;
  const sizes = read && read.preview === preview ? read.sizes : null;
  const busy = loading || saving || reading;
  const paper = PAPERS.find(({ id }) => id === options.paper)!.label;

  useEffect(() => () => opening.current?.abort(), []);

  useEffect(() => {
    if (!preview) return;
    let wanted = true;
    void (async () => {
      try {
        const found: Size[] = [];
        for (let index = 0; index < preview.pageCount && wanted; index++) found.push(await preview.size(index));
        if (wanted) setRead({ preview, sizes: found });
      } catch {
        if (wanted) setError('無法讀取頁面大小，檔案可能已損壞');
      }
    })();
    return () => { wanted = false; };
  }, [preview]);

  async function open(file: File) {
    const { signal } = opening.current = new AbortController();
    setReading(true);
    setError('');
    try {
      const isPicture = matchesAccept(file, PICTURES);
      const made = isPicture ? await toPdf(file, signal) : { file, note: '' };
      if (signal.aborted) return;
      await editor.openFile(made.file, () => {
        setChosen({ file, kind: !isPicture ? 'pdf' : isSvgFile(file) ? 'drawing' : 'picture', note: made.note });
        setRange('');
        if (isPicture) setOptions((before) => (before.by === 'actual' ? { ...before, by: 'sheets' } : before));
      });
    } catch (failure) {
      if (!signal.aborted) setError(errorMessage(failure, '無法讀取圖片，請換一張'));
    } finally {
      if (!signal.aborted) setReading(false);
    }
  }

  function change(patch: Partial<PosterOptions>) {
    setOptions({ ...options, ...patch });
    touch();
  }

  const posters: PosterPage[] = [];
  let problem = '';
  if (sizes) {
    try {
      for (const index of parsePdfPages(range, pageCount, Infinity)) posters.push({ page: index, plan: planPoster(sizes[index]!, options) });
      const all = posters.reduce((sum, { plan }) => sum + plan.tiles.length, 0);
      if (all > POSTER_MAX_SHEETS) problem = `會用到 ${all} 張紙，最多 ${POSTER_MAX_SHEETS} 張；請少選幾頁或把海報改小`;
    } catch (failure) {
      problem = errorMessage(failure, '無法排列，請換一種設定');
    }
  }
  const shown = posters.find((poster) => poster.page === page)?.plan;
  const total = posters.reduce((sum, { plan }) => sum + plan.tiles.length, 0);
  const summary = posters.length === 1
    ? `${total} 張 ${paper}（橫 ${posters[0]!.plan.columns} × 直 ${posters[0]!.plan.rows}），成品 ${inCm(posters[0]!.plan.size.width)} × ${inCm(posters[0]!.plan.size.height)} 公分`
    : `${posters.length} 頁共 ${total} 張 ${paper}`;
  const dpi = chosen?.kind === 'picture' && shown && sizes ? posterDpi(sizes[page]!, shown) : SHARP;
  const ready = !!sizes && !problem && posters.length > 0;

  function download(from: PdfSource, deliver?: Deliver) {
    void editor.download(from, { suffix: 'poster', failed: '無法分成好幾張', done: `已下載，${summary}`, deliver },
      () => ({ type: 'poster', file: from.file, posters, guides: options.guides && options.margin > 0 }));
  }

  const select = <K extends 'paper' | 'turn' | 'by' | 'margin' | 'overlap'>(label: string, key: K, choices: ReadonlyArray<{ id: PosterOptions[K]; label: string }>, hint?: string) => (
    <label className="field">
      <span className="field__label">{label}</span>
      <select className="field__input" value={options[key]} disabled={busy} onChange={(event) => {
        change({ [key]: choices.find(({ id }) => String(id) === event.currentTarget.value)!.id });
      }}>
        {choices.map(({ id, label: text }) => <option key={id} value={id}>{text}</option>)}
      </select>
      {hint && <span className="field__hint">{hint}</span>}
    </label>
  );

  return (
    <>
      <FilePicker what="圖片或 PDF" accept={`${PDF_ACCEPT},${PICTURES}`} formats={`PDF、${PHOTO_FORMATS}、AVIF、BMP、SVG`} limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source && chosen ? `${chosen.file.name}（${chosen.kind === 'pdf' ? `${pageCount} 頁，` : ''}${formatBytes(chosen.file.size)}）` : undefined}
        onFiles={([file]) => void open(file!)} />
      {source && (
        <section className="panel pdf-editor pdf-marks" aria-label="拆成好幾張列印" aria-busy={busy}>
          {chosen?.note && <p className="alert alert--note">{chosen.note}</p>}
          <div className="pdf-marks__settings">
            <div className="field-grid">
              {select('海報大小', 'by', [
                { id: 'sheets', label: '照紙張數量' }, { id: 'width', label: '指定寬度' }, ...(chosen?.kind === 'pdf' ? [{ id: 'actual' as const, label: '照原本的大小' }] : []),
              ])}
              {options.by === 'sheets' && <NumberField id="pdf-poster-across" label="橫的排幾張紙" value={options.across} {...POSTER_ACROSS} disabled={busy} onChange={(across) => change({ across })} />}
              {options.by === 'width' && <NumberField id="pdf-poster-width" label="成品寬度（公分）" value={options.width} {...POSTER_WIDTH} decimals={1} disabled={busy} onChange={(width) => change({ width })} />}
              {select('用哪種紙印', 'paper', PAPERS)}
              {select('紙張方向', 'turn', TURNS)}
              {select('紙邊留白', 'margin', MARGINS.map((mm) => ({ id: mm, label: mm ? `${mm} 公釐` : '不留' })), options.margin < 5 ? '多數印表機印不到最外面 4 公釐左右' : undefined)}
              {select('相鄰兩張重疊', 'overlap', OVERLAPS.map((mm) => ({ id: mm, label: mm ? `${mm} 公釐` : '不重疊' })))}
              {pageCount > 1 && (
                <label className="field">
                  <span className="field__label">要印哪幾頁</span>
                  <input className="field__input" value={range} placeholder="留白就是全部，或輸入 1,3-5" maxLength={4096} disabled={busy}
                    onChange={(event) => {
                      setRange(event.currentTarget.value);
                      touch();
                    }} />
                </label>
              )}
            </div>
            <label className="checkbox-row">
              <input type="checkbox" checked={options.guides && options.margin > 0} disabled={busy || !options.margin} onChange={(event) => change({ guides: event.currentTarget.checked })} />
              紙邊印上裁切線與編號
            </label>
            <p className="field__hint">列印時選「實際大小」或 100%，不要選「符合頁面大小」，接起來才會對齊。</p>
            {options.overlap > 0 && options.margin > 0 && <p className="field__hint">拼的時候，把左邊和上邊的白邊剪掉，疊在前一張的虛線上貼好。</p>}
            {dpi < SHARP && <p className="field__hint">放大後每英寸大約 {dpi} 點，近看會糊，站遠一點看沒問題。想更清楚就把海報改小。</p>}
          </div>
          <div>
            <PdfPageStage preview={source.preview} page={page} disabled={busy} onPage={editor.setPage}>
              {() => shown?.tiles.map((tile) => (
                <span key={tileName(tile)} className="poster-tile" style={{
                  left: `${(tile.part.x / shown.size.width) * 100}%`, top: `${(tile.part.y / shown.size.height) * 100}%`,
                  width: `${(tile.part.width / shown.size.width) * 100}%`, height: `${(tile.part.height / shown.size.height) * 100}%`,
                }}><b>{tileName(tile)}</b></span>
              ))}
            </PdfPageStage>
            {sizes && !problem && !shown && <p className="field__hint">這一頁不會印。</p>}
            {posters.length > 1 && shown && <p className="field__hint">這一頁用 {shown.tiles.length} 張，成品 {inCm(shown.size.width)} × {inCm(shown.size.height)} 公分。</p>}
          </div>
        </section>
      )}
      {source || busy ? (
        <ActionBar error={error} progress={editor.progress}
          status={reading || loading ? '正在讀取檔案…' : saving ? '正在分成好幾張…' : status || problem || (sizes ? summary : '正在讀取頁面大小…')}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && ready && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !ready} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
