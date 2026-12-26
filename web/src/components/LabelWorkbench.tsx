import { useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { BarcodeKind } from '../lib/barcode';
import { errorMessage } from '../lib/error-message';
import { designLabel, sizeProblem } from '../lib/label-design';
import { MAX_KINDS, readLabels, serialNumbers, type LabelKind } from '../lib/label-content';
import { drawPage, inkWords, measureWords } from '../lib/label-draw';
import { A4, A4_SHEETS, cellsOn, describeSheet, edgesOf, isRoll, orderLabels, placeOf, ROLL_SHEETS, sheetProblem, type Sheet } from '../lib/label-sheet';
import { saveFile, type Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import { PageTurner } from './PdfPageStage';
import { useEntryMode } from './ToolPane';

const MODES: ReadonlyArray<{ id: LabelKind; title: string; desc: string }> = [
  { id: 'qr', title: 'QR Code', desc: '網址、社群帳號或財產編號' },
  { id: 'barcode', title: '條碼', desc: '商品、貨號或庫存，可以加品名和價格' },
  { id: 'text', title: '只有文字', desc: '姓名貼、地址或連續編號' },
];

const BARCODE_CHOICES: ReadonlyArray<{ value: BarcodeKind; label: string }> = [
  { value: 'code128', label: 'Code 128（貨號，英文和數字都可以）' }, { value: 'ean13', label: 'EAN-13（商品條碼）' }, { value: 'ean8', label: 'EAN-8（小包裝）' },
  { value: 'upca', label: 'UPC-A（美國、加拿大）' }, { value: 'code39', label: 'Code 39（舊系統）' },
];

const FIELDS: Record<LabelKind, { label: string; placeholder: string; missing: string; hint: string }> = {
  qr: {
    label: 'QR Code 的內容（一行一種）', placeholder: 'https://example.com | 線上菜單', missing: '請輸入 QR Code 的內容',
    hint: '想在旁邊印字，用「|」隔開。也可以從 Excel 複製貼上：第一欄是 QR Code 的內容，後面幾欄是要印的字。',
  },
  barcode: {
    label: '條碼的內容（一行一種）', placeholder: 'SKU-0001 | 純棉毛巾 | NT$ 120', missing: '請輸入條碼的內容',
    hint: '想在上面印品名或價格，用「|」隔開。也可以從 Excel 複製貼上：第一欄是條碼的內容，後面幾欄是要印的字。',
  },
  text: {
    label: '要印的字（一行一種）', placeholder: '王小明 | 三年二班', missing: '請輸入要印的字',
    hint: '用「|」換行，第一行會比較粗。也可以從 Excel 複製貼上，一列是一張貼紙。',
  },
};
const FILE_NAMES: Record<LabelKind, string> = { qr: 'qr-code-labels.pdf', barcode: 'barcode-labels.pdf', text: 'labels.pdf' };

const DEFAULT_SHEET = A4_SHEETS.findIndex(({ columns, rows, width }) => columns === 3 && rows === 8 && width === 70);
/** 雷射與噴墨印表機多半是 600 DPI，標籤機多半是 203 DPI。 */
const DOTS = { paper: 25.4 / 600, roll: 25.4 / 203 };
const MAX_LABELS = 10_000;
const PREVIEW_WIDTH = 960;

type Choice = `a4-${number}` | `roll-${number}` | 'custom';

export default function LabelWorkbench() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<LabelKind>('qr');
  const [texts, setTexts] = useState<Record<LabelKind, string>>({ qr: '', barcode: '', text: '' });
  const [barcodeKind, setBarcodeKind] = useState<BarcodeKind>('code128');
  const [showCode, setShowCode] = useState(true);
  const [serial, setSerial] = useState({ before: '', first: 1, count: 24, digits: 3 });
  const [choice, setChoice] = useState<Choice>(`a4-${DEFAULT_SHEET}`);
  const [custom, setCustom] = useState<Sheet>(A4_SHEETS[DEFAULT_SHEET]!);
  /** null：還沒選過，只有一種時印滿整頁，有好幾種時各印一張。 */
  const [filling, setFilling] = useState<boolean | null>(null);
  const [copies, setCopies] = useState(1);
  const [from, setFrom] = useState(0);
  const [frame, setFrame] = useState(false);
  const [shift, setShift] = useState({ x: 0, y: 0 });
  const [turned, setTurned] = useState(0);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const job = useRef<AbortController | null>(null);
  useEntryMode(MODES, progress !== null, setMode);
  useEffect(() => () => job.current?.abort(), []);

  const field = FIELDS[mode];
  const [group, index] = choice.split('-');
  const sheet = choice === 'custom' ? custom : (group === 'roll' ? ROLL_SHEETS : A4_SHEETS)[Number(index)]!;
  const single = cellsOn(sheet) === 1;
  const start = Math.min(from, cellsOn(sheet) - 1);
  const text = useDeferredValue(texts[mode]);
  const { labels, problems } = useMemo(() => readLabels(text, mode, barcodeKind), [text, mode, barcodeKind]);
  const arts = useMemo(() => {
    const look = { width: sheet.width, height: sheet.height, edge: edgesOf(sheet), dot: isRoll(sheet) ? DOTS.roll : DOTS.paper, showCode };
    return labels.map((label) => designLabel(label, look, measureWords));
  }, [labels, sheet, showCode]);
  const fill = !single && (filling ?? labels.length === 1);
  const order = useMemo(() => orderLabels(labels.length, { copies, fill, start }, cellsOn(sheet)), [labels.length, copies, fill, start, sheet]);
  const pageCount = order.length ? placeOf(sheet, order.length - 1, start).page + 1 : 0;
  const page = Math.min(turned, Math.max(0, pageCount - 1));
  const wrongSheet = sheetProblem(sheet) || (order.length > MAX_LABELS ? `一次最多 ${MAX_LABELS.toLocaleString()} 張，請少印幾張` : '');
  const small = sizeProblem(arts, mode);
  const busy = progress !== null;
  const ready = order.length > 0 && !wrongSheet && !busy;

  useEffect(() => {
    if (canvas.current) drawPage(canvas.current, { sheet, arts, order, start, page, frame }, PREVIEW_WIDTH / sheet.paper.width);
  }, [sheet, arts, order, start, page, frame]);

  function pick(value: string) {
    // 自訂從目前選的規格開始改，不必每一項都重新輸入。
    if (value === 'custom') setCustom(sheet);
    setChoice(value as Choice);
    setFrom(0);
  }

  function pickCell({ nativeEvent, currentTarget }: MouseEvent<HTMLCanvasElement>) {
    if (single || page > 0) return;
    const scale = sheet.paper.width / currentTarget.clientWidth;
    const [x, y] = [nativeEvent.offsetX * scale - sheet.left, nativeEvent.offsetY * scale - sheet.top];
    const [column, row] = [Math.floor(x / (sheet.width + sheet.gapX)), Math.floor(y / (sheet.height + sheet.gapY))];
    if (column >= 0 && row >= 0 && column < sheet.columns && row < sheet.rows) setFrom(row * sheet.columns + column);
  }

  function addSerial() {
    const lines = serialNumbers(serial.before, serial.first, serial.count, serial.digits);
    const before = texts[mode].trimEnd();
    setTexts({ ...texts, [mode]: before ? `${before}\n${lines}` : lines });
  }

  async function make(deliver: Deliver) {
    const mine = new AbortController();
    job.current = mine;
    setError('');
    setProgress(0);
    try {
      const { makeLabelPdf } = await import('../lib/label-pdf');
      deliver(await makeLabelPdf({
        sheet, arts, order, start, frame, shift, paint: inkWords, fileName: FILE_NAMES[mode], signal: mine.signal, onProgress: (percent) => setProgress(Math.round(percent)),
      }));
    } catch (failure) {
      if (!mine.signal.aborted) setError(errorMessage(failure, '無法做成 PDF'));
    } finally {
      setProgress(null);
    }
  }

  const size = (key: keyof Omit<Sheet, 'paper'>, label: string, min: number, max: number, decimals = 1) => (
    <NumberField id={`label-${key}`} label={label} value={Number(custom[key].toFixed(decimals))} min={min} max={max} decimals={decimals}
      onChange={(value) => setCustom({ ...custom, [key]: value })} />
  );
  const status = busy ? `正在做成 PDF… ${progress}%` : wrongSheet || (order.length ? `共 ${order.length.toLocaleString()} 張，${pageCount} 頁`
    : problems.length ? '還沒有可以印的貼紙' : field.missing);

  return (
    <>
      <Hero tool="labels" mode={mode}>QR Code、條碼或文字排成一整張貼紙，存成 PDF 直接印。</Hero>
      <section className="panel" aria-label="貼紙的內容">
        <ModeSwitch label="貼紙的種類" modes={MODES} value={mode} disabled={busy} onChange={setMode} />
        {mode === 'barcode' && (
          <div className="field-grid">
            <label className="field">
              <span className="field__label">條碼種類</span>
              <select className="field__input" value={barcodeKind} disabled={busy} onChange={(event) => setBarcodeKind(BARCODE_CHOICES[event.currentTarget.selectedIndex]!.value)}>
                {BARCODE_CHOICES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
        )}
        <div className="field qr-text">
          <label className="field__label" htmlFor="label-text">{field.label}</label>
          <textarea id="label-text" className="field__input" rows={5} value={texts[mode]} placeholder={field.placeholder} spellCheck={false} disabled={busy}
            onChange={(event) => setTexts({ ...texts, [mode]: event.currentTarget.value })} />
          <p className="field__hint">{field.hint}</p>
          {problems.length > 0 && <p role="alert" className="alert alert--error barcode-problems">{problems.slice(0, 10).join('\n')}{problems.length > 10 && `\n還有 ${problems.length - 10} 行有問題`}</p>}
        </div>
        <Fold title="加入連續編號" value={`${serial.before}${String(serial.first).padStart(serial.digits, '0')} 起，共 ${serial.count} 個`}>
          <div className="field-grid">
            <label className="field">
              <span className="field__label">編號前面的字</span>
              <input className="field__input" value={serial.before} maxLength={200} placeholder="例如：A-" autoComplete="off" spellCheck={false}
                onChange={(event) => setSerial({ ...serial, before: event.currentTarget.value })} />
            </label>
            <NumberField id="label-first" label="從幾號開始" value={serial.first} min={0} max={99_999_999} onChange={(first) => setSerial({ ...serial, first })} />
            <NumberField id="label-count" label="要幾個" value={serial.count} min={1} max={MAX_KINDS} onChange={(count) => setSerial({ ...serial, count })} />
            <NumberField id="label-digits" label="至少幾位數" value={serial.digits} min={1} max={8} hint="不夠的前面補 0" onChange={(digits) => setSerial({ ...serial, digits })} />
          </div>
          <button type="button" className="btn btn--secondary" disabled={busy} onClick={addSerial}>加入</button>
        </Fold>
      </section>
      <section className="panel label-settings" aria-label="規格與數量">
        <div className="field-grid">
          <label className="field">
            <span className="field__label">貼紙規格</span>
            <select className="field__input" value={choice} disabled={busy} onChange={(event) => pick(event.currentTarget.value)}>
              <optgroup label="A4 貼紙">{A4_SHEETS.map((one, at) => <option key={at} value={`a4-${at}`}>{describeSheet(one)}</option>)}</optgroup>
              <optgroup label="標籤機（一次一張）">{ROLL_SHEETS.map((one, at) => <option key={at} value={`roll-${at}`}>{describeSheet(one)}</option>)}</optgroup>
              <option value="custom">自訂尺寸</option>
            </select>
          </label>
          {!single && (
            <label className="field">
              <span className="field__label">數量</span>
              <select className="field__input" value={fill ? 'fill' : 'each'} disabled={busy} onChange={(event) => setFilling(event.currentTarget.value === 'fill')}>
                <option value="each">每種印固定張數</option>
                <option value="fill">把整頁印滿</option>
              </select>
            </label>
          )}
          {!fill && <NumberField id="label-copies" label="每種幾張" value={copies} min={1} max={1000} disabled={busy} onChange={setCopies} />}
          {!single && (
            <NumberField id="label-start" label="從第幾格開始" value={start + 1} min={1} max={cellsOn(sheet)} disabled={busy} hint="貼紙用過幾張時，從剩下的開始印。也可以點下面的格子。"
              onChange={(value) => setFrom(value - 1)} />
          )}
        </div>
        {choice === 'custom' && (
          <div className="field-grid field-grid--pair label-sizes">
            <NumberField id="label-paper-width" label="紙張寬（公釐）" value={custom.paper.width} min={15} max={450} decimals={1} onChange={(width) => setCustom({ ...custom, paper: { ...custom.paper, width } })} />
            <NumberField id="label-paper-height" label="紙張高（公釐）" value={custom.paper.height} min={10} max={650} decimals={1} onChange={(height) => setCustom({ ...custom, paper: { ...custom.paper, height } })} />
            {size('columns', '一排幾張', 1, 20, 0)}
            {size('rows', '共幾排', 1, 50, 0)}
            {size('width', '貼紙寬（公釐）', 10, A4.width * 2)}
            {size('height', '貼紙高（公釐）', 8, A4.height * 2)}
            {size('left', '左邊留白（公釐）', 0, 100)}
            {size('top', '上面留白（公釐）', 0, 100)}
            {size('gapX', '左右間距（公釐）', 0, 50)}
            {size('gapY', '上下間距（公釐）', 0, 50)}
          </div>
        )}
        {(wrongSheet || small) && <p className={`alert ${wrongSheet ? 'alert--error' : 'alert--note'}`} role="alert">{wrongSheet || small}</p>}
        <canvas ref={canvas} className={`label-page ${single || page > 0 ? '' : 'label-page--pick'}`} role="img" aria-label={`第 ${page + 1} 頁的預覽`} onClick={busy ? undefined : pickCell} />
        <PageTurner page={page} count={pageCount} disabled={busy} onPage={setTurned} />
        {mode === 'barcode' && (
          <label className="checkbox-row">
            <input type="checkbox" checked={showCode} disabled={busy} onChange={(event) => setShowCode(event.currentTarget.checked)} />
            在條碼下面印出號碼
          </label>
        )}
        {!single && (
          <label className="checkbox-row">
            <input type="checkbox" checked={frame} disabled={busy} onChange={(event) => setFrame(event.currentTarget.checked)} />
            印出框線（用一般的紙印，再自己剪）
          </label>
        )}
        <Fold title="印出來偏掉時調整" value={shift.x || shift.y ? `往右 ${shift.x}、往下 ${shift.y} 公釐` : '沒有調整'}>
          <div className="field-grid">
            <NumberField id="label-shift-x" label="往右移（公釐）" value={shift.x} min={-20} max={20} decimals={1} hint="往左移用負數" onChange={(x) => setShift({ ...shift, x })} />
            <NumberField id="label-shift-y" label="往下移（公釐）" value={shift.y} min={-20} max={20} decimals={1} hint="往上移用負數" onChange={(y) => setShift({ ...shift, y })} />
          </div>
        </Fold>
        <p className="field__hint">列印時，縮放要選「實際大小」或「100%」。先用一般的紙印一張，疊在貼紙上對著光看位置，再用手機掃掃看。</p>
      </section>
      <ActionBar error={error} status={status} progress={progress}>
        {busy ? <button type="button" className="btn btn--secondary" onClick={() => job.current?.abort()}>取消</button> : (
          <>
            <ContinueButton disabled={!ready} onUse={(use) => void make(use)} />
            <button type="button" className="btn btn--primary" disabled={!ready} onClick={() => void make(saveFile)}>下載 PDF</button>
          </>
        )}
      </ActionBar>
    </>
  );
}
