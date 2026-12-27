import { useLayoutEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import { drawPageMark, NUMBER_FORMATS, NUMBER_POSITIONS, pageMark, type PageNumberOptions, type PdfMark } from '../lib/pdf-marks';
import { parsePdfPages } from '../lib/pdf-range';
import type { Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { NumberField } from './NumberField';
import { PdfPageStage, type PageOnStage } from './PdfPageStage';
import { usePdfEditor, type PdfSource } from './usePdfEditor';
import { useWatermark, WatermarkFields, type WatermarkSettings } from './WatermarkFields';

const SIZES = [{ value: 9, label: '小' }, { value: 11, label: '中' }, { value: 14, label: '大' }];
const NUMBERS: PageNumberOptions = { format: 'plain', position: 'bottom', size: 11, from: 1, first: 1 };
/** 文件要看得清楚，所以預設淡淡的灰色、斜著鋪滿。 */
const WATERMARK: WatermarkSettings = {
  kind: 'text', text: '', color: '#5f6368', textScale: 5, logoScale: 40, opacity: 25, position: 'tile',
};

/** 預覽用的標記，和輸出用同一段程式畫。 */
function MarkOverlay({ mark, on: { width, height, scale }, page, pageCount }: { mark: PdfMark; on: PageOnStage; page: number; pageCount: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.scale(scale, scale);
    const drawn = pageMark(context, mark, { width: width / scale, height: height / scale }, page, pageCount);
    if (drawn) drawPageMark(context, drawn);
  }, [mark, width, height, scale, page, pageCount]);
  return <canvas ref={canvas} className="pdf-stage__overlay" width={width} height={height} aria-hidden="true" />;
}

/** 替 PDF 加上頁碼或浮水印。 */
export function PdfMarks({ kind }: { kind: PdfMark['kind'] }) {
  const editor = usePdfEditor();
  const { source, page, loading, saving, status, error, touch } = editor;
  const [numbers, setNumbers] = useState(NUMBERS);
  const [range, setRange] = useState('');
  const watermark = useWatermark(WATERMARK, false, touch);
  const numbering = kind === 'number';
  const busy = loading || saving;
  const name = numbering ? '頁碼' : '浮水印';
  const pageCount = source?.preview.pageCount ?? 0;

  let rangeError = '';
  let marked: number[] = [];
  if (source) {
    try {
      marked = numbering ? Array.from({ length: pageCount - numbers.from + 1 }, (_, index) => index + numbers.from - 1)
        : parsePdfPages(range, pageCount, Infinity);
    } catch (failure) {
      rangeError = errorMessage(failure, '頁碼格式不正確');
    }
  }
  const mark: PdfMark | null = numbering ? { kind, options: numbers }
    : watermark.options && { kind, options: watermark.options, range };
  const missing = numbering ? '' : watermark.missing || rangeError;

  function change(patch: Partial<PageNumberOptions>) {
    setNumbers({ ...numbers, ...patch });
    touch();
  }

  const ready = Boolean(mark) && !missing && (numbering || watermark.ready);

  function download(from: PdfSource, deliver?: Deliver) {
    void editor.download(from, {
      suffix: numbering ? 'numbered' : 'watermark',
      failed: `無法加上${name}`,
      done: `已下載，共 ${marked.length} 頁加上${name}`,
      deliver,
    }, () => ({ type: 'mark', file: from.file, mark: mark! }));
  }

  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, () => {
          setNumbers((before) => ({ ...before, from: 1 }));
          setRange('');
        })} />
      {source && (
        <section className="panel pdf-editor pdf-marks" aria-label={name} aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，加上{name}會讓原本的簽章失效。</p>}
          <div className="pdf-marks__settings">
            {numbering ? (
              <div className="field-grid">
                <label className="field">
                  <span className="field__label">格式</span>
                  <select className="field__input" value={numbers.format} disabled={busy}
                    onChange={(event) => change({ format: event.currentTarget.value as PageNumberOptions['format'] })}>
                    {NUMBER_FORMATS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">位置</span>
                  <select className="field__input" value={numbers.position} disabled={busy}
                    onChange={(event) => change({ position: event.currentTarget.value as PageNumberOptions['position'] })}>
                    {NUMBER_POSITIONS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">文字大小</span>
                  <select className="field__input" value={numbers.size} disabled={busy} onChange={(event) => change({ size: Number(event.currentTarget.value) })}>
                    {SIZES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <NumberField id="pdf-number-from" label="從第幾頁開始加" value={numbers.from} min={1} max={pageCount}
                  hint="有封面或目錄時，可以從後面的頁開始" onChange={(from) => change({ from })} />
                <NumberField id="pdf-number-first" label="第一個號碼" value={numbers.first} min={0} max={9999} onChange={(first) => change({ first })} />
              </div>
            ) : (
              <>
                <WatermarkFields watermark={watermark} id="pdf-watermark" placeholder="例如：僅供申辦使用、草稿、機密" disabled={busy} />
                <label className="field">
                  <span className="field__label">要加在哪幾頁</span>
                  <input className="field__input" value={range} placeholder="留白就是全部，或輸入 1,3-5" maxLength={4096} disabled={busy}
                    aria-invalid={!!rangeError} onChange={(event) => {
                      setRange(event.currentTarget.value);
                      touch();
                    }} />
                </label>
                <p className="field__hint">用編輯軟體仍可能移除浮水印。要交證件影本，改用 <a href="#id-copy">製作證件影本</a>，字會和證件合成同一張圖。</p>
              </>
            )}
          </div>
          <div>
            <PdfPageStage preview={source.preview} page={page} disabled={busy} onPage={editor.setPage}>
              {(on) => mark && marked.includes(page) && <MarkOverlay mark={mark} on={on} page={page} pageCount={pageCount} />}
            </PdfPageStage>
            {!missing && !marked.includes(page) && <p className="field__hint">這一頁不會加上{name}。</p>}
          </div>
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={editor.progress}
          status={loading ? '正在讀取 PDF…' : saving ? `正在加上${name}…` : status || missing || `會加在 ${marked.length} 頁上`}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && ready && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !ready} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
