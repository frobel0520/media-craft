import { useEffect, useMemo, useState } from 'react';
import { DATE_STYLES, parseTaken, readTaken, writeTaken, type DateStyle, type TakenAt } from '../lib/photo-date';
import { currentWasmUrl } from '../lib/wasm-url';
import { drawWatermark, renderWatermark, type WatermarkOptions } from '../lib/watermark';
import { Hero } from './Hero';
import { ImageBatch } from './ImageBatch';
import { ModeSwitch } from './ModeSwitch';
import { useEntryMode } from './ToolPane';
import { useWatermark, WatermarkFields, type WatermarkSettings } from './WatermarkFields';

const DEFAULT_SETTINGS: WatermarkSettings = {
  kind: 'text', text: '', color: '#ffffff', textScale: 5, logoScale: 25, opacity: 60, position: 'bottom-right',
};
/** 底片相機印在角落的橘色日期。 */
const DATE_SETTINGS: WatermarkSettings = { ...DEFAULT_SETTINGS, color: '#ff9a3d', textScale: 4, opacity: 100 };

const MODES = [
  { id: 'text', title: '文字', desc: '輸入姓名、網址或版權聲明' },
  { id: 'image', title: '圖片或商標', desc: '放上自己的 PNG、SVG、JPEG 或 WebP' },
  { id: 'date', title: '拍攝日期', desc: '每張照片自動加上自己的日期' },
] as const;

/** `texts`：每張照片各自的文字。 */
type Marks = WatermarkOptions & { texts?: ReadonlyMap<File, string> };

function markFor({ texts, ...options }: Marks, file: File): WatermarkOptions {
  return texts && options.mark.kind === 'text' ? { ...options, mark: { ...options.mark, text: texts.get(file) ?? '' } } : options;
}

function drawPreview(canvas: HTMLCanvasElement, base: OffscreenCanvas, options: Marks | null, file: File) {
  const context = canvas.getContext('2d');
  if (!context) return;
  canvas.width = base.width;
  canvas.height = base.height;
  context.drawImage(base, 0, 0);
  if (options) drawWatermark(context, canvas.width, canvas.height, markFor(options, file));
}

const renderMarks = (file: File, options: Marks) => renderWatermark(file, markFor(options, file));

/** 讀出還沒讀過的照片的拍攝時間。 */
function useTakenDates(files: readonly File[], wanted: boolean) {
  const [dates, setDates] = useState<ReadonlyMap<File, TakenAt | null>>(new Map());
  useEffect(() => {
    const unread = files.filter((file) => !dates.has(file));
    if (!wanted || !unread.length) return;
    const controller = new AbortController();
    void (async () => {
      let found: Map<File, TakenAt | null>;
      try {
        const { MediaWasmEngine } = await import('../lib/wasm-client');
        const engine = await MediaWasmEngine.load(currentWasmUrl());
        found = await readTaken(unread, (bytes) => engine.inspectImage(bytes), controller.signal);
      } catch {
        found = new Map(unread.map((file) => [file, null]));
      }
      if (!controller.signal.aborted) setDates((known) => new Map([...known, ...found]));
    })();
    return () => controller.abort();
  }, [files, wanted, dates]);
  return dates;
}

export function WatermarkWorkbench() {
  const [mode, setMode] = useState<(typeof MODES)[number]['id']>('text');
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<readonly File[]>([]);
  const watermark = useWatermark(DEFAULT_SETTINGS, true);
  const stamp = useWatermark(DATE_SETTINGS, true);
  const [style, setStyle] = useState<DateStyle>('slash');
  const [withTime, setWithTime] = useState(false);
  /** 沒有拍攝日期的照片要用的日期。 */
  const [manual, setManual] = useState('');
  const dated = mode === 'date';
  const dates = useTakenDates(files, dated);
  useEntryMode(MODES, busy, openMode);

  function openMode(next: typeof mode) {
    setMode(next);
    if (next !== 'date') watermark.change({ kind: next });
  }

  const { color, textScale, opacity, position } = stamp.settings;
  const marks = useMemo<Marks>(() => {
    const fallback = parseTaken(manual);
    const texts = new Map(files.flatMap((file) => {
      const taken = dates.get(file) ?? fallback;
      return dates.has(file) && taken ? [[file, writeTaken(taken, style, withTime)] as const] : [];
    }));
    return { mark: { kind: 'text', text: '', color, scale: textScale }, opacity, position, texts };
  }, [files, dates, manual, style, withTime, color, textScale, opacity, position]);
  const undated = files.filter((file) => dates.get(file) === null).length;
  const reading = files.some((file) => !dates.has(file));
  const missing = reading ? '正在讀取拍攝日期…' : marks.texts!.size < files.length ? `${undated} 張沒有拍攝日期，請填日期或移除` : '';

  return (
    <ImageBatch hero={<Hero tool="watermark" mode={mode}>一次替多張圖片加上文字、圖片、商標或拍攝日期，並清除照片裡的拍攝地點與相機資訊。</Hero>} what={dated ? '日期' : '浮水印'}
      options={dated ? marks : watermark.options} ready={dated ? !missing : watermark.ready} missing={dated ? missing : watermark.missing}
      preview={drawPreview} render={renderMarks} zipName={dated ? 'dated-photos.zip' : 'watermarked-images.zip'} onFiles={setFiles} onBusy={setBusy}
      detail={dated ? (file) => (dates.has(file) ? marks.texts!.get(file) ?? '沒有拍攝日期' : '讀取日期中…') : undefined}
      fields={(disabled) => (
        <>
          <ModeSwitch label="浮水印類型" modes={MODES} value={mode} disabled={disabled} onChange={openMode} />
          {dated ? (
            <>
              {undated > 0 && (
                <label className="field pdf-page-size">
                  <span className="field__label">沒有拍攝日期的 {undated} 張要用</span>
                  <input className="field__input" type="date" min="1826-01-01" max="9999-12-31" value={manual} disabled={disabled}
                    onChange={(event) => setManual(event.currentTarget.value)} />
                  <span className="field__hint">截圖，以及從通訊軟體或社群網站下載的照片，通常沒有拍攝日期。</span>
                </label>
              )}
              <WatermarkFields watermark={stamp} id="date" placeholder="" showKinds={false} disabled={disabled} textField={(
                <div>
                  <label className="field">
                    <span className="field__label">日期格式</span>
                    <select className="field__input" value={style} disabled={disabled} onChange={(event) => setStyle(event.currentTarget.value as DateStyle)}>
                      {DATE_STYLES.map(({ id, write }) => <option key={id} value={id}>{write({ year: 2026, month: 9, day: 5 })}</option>)}
                    </select>
                  </label>
                  <label className="checkbox-row">
                    <input type="checkbox" checked={withTime} disabled={disabled} onChange={(event) => setWithTime(event.currentTarget.checked)} />
                    加上時間
                  </label>
                </div>
              )} />
            </>
          ) : <WatermarkFields watermark={watermark} id="watermark" placeholder="例如：© 你的名字" showKinds={false} disabled={disabled} />}
        </>
      )} />
  );
}
