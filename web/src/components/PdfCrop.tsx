import { useEffect, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import type { Box, Size } from '../lib/crop-box';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import type { PdfPreview } from '../lib/pdf-preview';
import { parsePdfPages } from '../lib/pdf-range';
import {
  cuts, LOOK, marginsOf, NO_MARGINS, planTrims, POINTS_PER_MM, readMargins, TRIM_MIN_SIDE, trimmedBox, type Margins, type TrimScope,
} from '../lib/pdf-trim';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { AdjustableBox, boxStyle, CORNERS, EDGES } from './AdjustableBox';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { NumberField } from './NumberField';
import { PdfPageStage } from './PdfPageStage';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

const SCOPES: Array<{ id: TrimScope; label: string }> = [
  { id: 'all', label: '全部頁面一樣' }, { id: 'sides', label: '單數頁、雙數頁各一種' }, { id: 'each', label: '每一頁各自' },
];
/** 自動去白邊時，內容四周留幾公釐。 */
const KEEPS = [0, 3, 5, 10];
const SIDES: Array<{ id: keyof Margins; label: string; across: boolean; facing: keyof Margins }> = [
  { id: 'top', label: '上', across: false, facing: 'bottom' }, { id: 'bottom', label: '下', across: false, facing: 'top' },
  { id: 'left', label: '左', across: true, facing: 'right' }, { id: 'right', label: '右', across: true, facing: 'left' },
];
const toMm = (points: number) => Math.round((points / POINTS_PER_MM) * 10) / 10;

/** 去掉 PDF 四周的空白，或自己框出要留下的範圍。 */
export function PdfCrop() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, status, error, touch } = editor;
  const preview = source?.preview;
  const pageCount = preview?.pageCount ?? 0;
  const [scope, setScope] = useState<TrimScope>('all');
  const [keep, setKeep] = useState(3);
  const [range, setRange] = useState('');
  /** 每一頁的白邊；還沒找或沒找完時是 null。 */
  const [found, setFound] = useState<{ preview: PdfPreview; pages: Array<Margins | null> } | null>(null);
  /** 找過幾頁。 */
  const [looked, setLooked] = useState(0);
  /** 自己調整過的組別。 */
  const [custom, setCustom] = useState<ReadonlyMap<string, Margins>>(new Map());
  const [sized, setSized] = useState<{ preview: PdfPreview; page: number; size: Size } | null>(null);
  const [wanted, setWanted] = useState(true);
  const looking = wanted && preview !== undefined && found?.preview !== preview;
  const busy = loading || saving || looking;

  let chosen: number[] = [];
  let problem = '';
  try {
    if (source) chosen = parsePdfPages(range, pageCount, Infinity);
  } catch (failure) {
    problem = errorMessage(failure, '頁碼格式不正確');
  }
  const plans = planTrims(found?.preview === preview ? found?.pages ?? null : null, chosen, scope, keep * POINTS_PER_MM);
  const marginsFor = (index: number) => {
    const plan = plans.get(index);
    return plan ? custom.get(plan.group) ?? plan.auto : NO_MARGINS;
  };
  const cropped = chosen.filter((index) => cuts(marginsFor(index)));
  const plan = plans.get(page);
  const margins = marginsFor(page);
  const size = sized?.preview === preview && sized?.page === page ? sized.size : null;
  const left = size && trimmedBox(size, margins);

  // 打開檔案就先找一次白邊；取消後可以自己框，或按按鈕再找。
  useEffect(() => {
    if (!preview || !looking) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const pages: Array<Margins | null> = [];
      for (let index = 0; index < preview.pageCount; index++) {
        setLooked(index);
        try {
          const { blob, scale } = await preview.image(index, LOOK, signal);
          pages.push(await readMargins(blob, scale));
        } catch {
          // 畫不出來的頁面不裁。
          pages.push(NO_MARGINS);
        }
        if (signal.aborted) return;
      }
      setFound({ preview, pages });
    })();
    return () => controller.abort();
  }, [preview, looking]);

  function reset() {
    setCustom(new Map());
    touch();
  }

  function adjust(next: Margins) {
    if (!plan) return;
    setCustom(new Map(custom).set(plan.group, next));
    touch();
  }

  function download(from: PdfSource, deliver?: Deliver) {
    void editor.download(from, {
      suffix: 'cropped', failed: '無法裁切這份 PDF', done: `已下載，裁切了 ${cropped.length} 頁`, deliver,
    }, async () => {
      const boxes = Array<Box | null>(pageCount).fill(null);
      for (const index of cropped) {
        const paper = await from.preview.size(index);
        const { x, y, width, height } = trimmedBox(paper, marginsFor(index));
        boxes[index] = { x: x / paper.width, y: y / paper.height, width: width / paper.width, height: height / paper.height };
      }
      return { type: 'crop', file: from.file, boxes };
    });
  }

  const summary = cropped.length
    ? `${cropped.length === pageCount ? '全部' : ''} ${cropped.length} 頁會裁切`.trim() + (left && plan && cuts(margins) ? `，這頁剩 ${Math.round(left.width / POINTS_PER_MM)} × ${Math.round(left.height / POINTS_PER_MM)} 公釐` : '')
    : '沒有要裁切的頁面，請拖曳頁面上的框';

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={loading || saving} current={source ? `${source.file.name}（${pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, () => {
          setRange('');
          setCustom(new Map());
          setWanted(true);
        })} />
      {source && (
        <section className="panel pdf-editor pdf-marks" aria-label="裁切頁面" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，裁切後簽章會失效。</p>}
          <fieldset className="pdf-marks__settings pdf-trim" disabled={busy}>
            <div className="field-grid">
              <label className="field">
                <span className="field__label">裁切方式</span>
                <select className="field__input" value={scope} onChange={(event) => {
                  setScope(SCOPES.find(({ id }) => id === event.currentTarget.value)!.id);
                  reset();
                }}>
                  {SCOPES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
                {scope !== 'each' && pageCount > 1 && <span className="field__hint">照白邊最窄的那一頁裁，內容不會被切到。</span>}
              </label>
              <label className="field">
                <span className="field__label">內容四周留多少</span>
                <select className="field__input" value={keep} onChange={(event) => {
                  setKeep(Number(event.currentTarget.value));
                  reset();
                }}>
                  {KEEPS.map((mm) => <option key={mm} value={mm}>{mm ? `${mm} 公釐` : '不留'}</option>)}
                </select>
              </label>
            </div>
            {pageCount > 1 && (
              <label className="field">
                <span className="field__label">要裁哪幾頁</span>
                <input className="field__input" value={range} placeholder="留白就是全部，或輸入 1,3-5" maxLength={4096}
                  aria-invalid={Boolean(problem)} onChange={(event) => {
                    setRange(event.currentTarget.value);
                    reset();
                  }} />
              </label>
            )}
            {plan && (
              <fieldset className="field-grid pdf-trim__sides" disabled={!size}>
                <legend className="field__label">裁掉的寬度（公釐）</legend>
                {SIDES.map(({ id, label, across, facing }) => (
                  <NumberField key={id} id={`pdf-trim-${id}`} label={label} decimals={1} value={toMm(margins[id])} min={0}
                    max={size ? Math.max(0, Math.floor((((across ? size.width : size.height) - margins[facing] - TRIM_MIN_SIDE) / POINTS_PER_MM) * 10) / 10) : 1000}
                    onChange={(mm) => adjust({ ...margins, [id]: mm * POINTS_PER_MM })} />
                ))}
              </fieldset>
            )}
            <div className="transform-toolbar">
              <button type="button" className="btn btn--secondary" onClick={() => {
                reset();
                setWanted(true);
              }}>自動去白邊</button>
              <button type="button" className="btn btn--secondary" disabled={!cuts(margins)} onClick={() => adjust(NO_MARGINS)}>
                {plan?.group.startsWith('page-') ? '這頁不裁切' : '不裁切'}
              </button>
            </div>
            {plan?.flush && !cuts(margins) && <p className="field__hint">這一頁的內容到紙邊，沒有白邊可以裁。</p>}
            {size && !plan && !problem && <p className="field__hint">這一頁不在要裁的範圍，會維持原樣。</p>}
            <p className="field__hint">裁掉的部分只是不顯示，內容還在檔案裡。要移除個資請用「塗黑個資」。</p>
          </fieldset>
          <PdfPageStage preview={source.preview} page={page} disabled={saving} onPage={editor.setPage}
            onShow={(shown, { width, height, scale }) => setSized({ preview: source.preview, page: shown, size: { width: width / scale, height: height / scale } })}>
            {() => size && left && plan && (
              <>
                <div className="crop-shade" aria-hidden="true"><div style={boxStyle(left, size)} /></div>
                {!busy && <AdjustableBox className="crop-box" label="裁切範圍，可用方向鍵移動" box={left} image={size} handles={[...EDGES, ...CORNERS]}
                  onChange={(box) => adjust(marginsOf(box, size))} />}
              </>
            )}
          </PdfPageStage>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={looking ? Math.round((100 * looked) / pageCount) : editor.progress}
          status={loading ? '正在讀取 PDF…' : saving ? '正在裁切…' : looking ? `正在找白邊…第 ${looked + 1}／${pageCount} 頁` : status || problem || summary}>
          {(saving || looking) && <button type="button" className="btn btn--secondary" onClick={() => {
            if (saving) editor.cancel();
            else setWanted(false);
          }}>取消</button>}
          {source && cropped.length > 0 && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !cropped.length} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
