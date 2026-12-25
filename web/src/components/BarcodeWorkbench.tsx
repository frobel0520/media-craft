import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { BarcodeProblem, makeBarcode, type Barcode, type BarcodeKind } from '../lib/barcode';
import { BARCODE_SCALES, barcodePng, barcodeSize, barcodeSvg, drawBarcode, type BarcodeLook } from '../lib/barcode-image';
import { errorMessage } from '../lib/error-message';
import { saveFile } from '../lib/save-file';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { ModeSwitch } from './ModeSwitch';
import { useEntryMode } from './ToolPane';

const MODES = [
  { id: 'retail', title: '商品條碼', desc: 'EAN-13、EAN-8 或 UPC-A' },
  { id: 'code', title: '貨號或序號', desc: '英文和數字都可以' },
  { id: 'carrier', title: '發票載具', desc: '手機條碼，結帳時給店員掃' },
] as const;
type Mode = (typeof MODES)[number]['id'];

const RETAIL_KINDS = [
  { value: 'ean13', label: 'EAN-13（台灣與多數國家）' }, { value: 'ean8', label: 'EAN-8（小包裝）' }, { value: 'upca', label: 'UPC-A（美國、加拿大）' },
] as const;
const CODE_KINDS = [{ value: 'code128', label: 'Code 128（最常見）' }, { value: 'code39', label: 'Code 39（舊系統）' }] as const;

const FIELDS: Record<Mode, { label: string; placeholder: string; missing: string; hint: string }> = {
  retail: {
    label: '號碼（一行一個）', placeholder: '例如：471234567890', missing: '請輸入條碼的號碼',
    hint: '要在通路上架的號碼，得先向 GS1 Taiwan 申請。只在自己店裡用，可以用 20 到 29 開頭的號碼。',
  },
  code: { label: '內容（一行一個）', placeholder: '例如：SKU-0001', missing: '請輸入貨號或序號', hint: '越短越好掃。整串都是數字時會自動縮短。' },
  carrier: {
    label: '手機條碼', placeholder: '例如：/ABC1234', missing: '請輸入手機條碼',
    hint: '號碼要先在財政部電子發票整合服務平台申請，這裡只把它畫成條碼。',
  },
};
/** 一次最多幾個。 */
const MAX_LINES = 100;
/** 預覽時最細的一條是幾 px。 */
const PREVIEW_SCALE = 4;

function Preview({ code, look: { showText, transparent } }: { code: Barcode; look: BarcodeLook }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current?.getContext('2d')) drawBarcode(canvas.current, code, { showText, transparent, scale: PREVIEW_SCALE });
  }, [code, showText, transparent]);
  return <canvas ref={canvas} role="img" aria-label={`${code.value} 的條碼`} />;
}

export default function BarcodeWorkbench() {
  const [mode, setMode] = useState<Mode>('retail');
  const [texts, setTexts] = useState<Record<Mode, string>>({ retail: '', code: '', carrier: '' });
  const [retailKind, setRetailKind] = useState<BarcodeKind>('ean13');
  const [codeKind, setCodeKind] = useState<BarcodeKind>('code128');
  const [look, setLook] = useState<BarcodeLook>({ showText: true, transparent: false, scale: 8 });
  const [error, setError] = useState('');
  useEntryMode(MODES, false, setMode);

  const field = FIELDS[mode];
  const kind = { retail: retailKind, code: codeKind, carrier: 'carrier' as const }[mode];
  const text = useDeferredValue(texts[mode]);
  const { codes, problems } = useMemo(() => {
    const found = new Map<string, Barcode>();
    const wrong: string[] = [];
    const lines = text.split('\n');
    const filled = lines.filter((line) => line.trim()).length;
    if (filled > MAX_LINES) return { codes: [], problems: [`一次最多 ${MAX_LINES} 個，目前 ${filled} 個`] };
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      try {
        const code = makeBarcode(line, kind);
        found.set(code.value, code);
      } catch (failure) {
        if (!(failure instanceof BarcodeProblem)) throw failure;
        wrong.push(filled > 1 ? `第 ${index + 1} 行：${failure.message}` : failure.message);
      }
    }
    return { codes: [...found.values()], problems: wrong };
  }, [text, kind]);
  const [first] = codes;
  const size = first && barcodeSize(first, look);

  const status = !first ? (problems.length ? '還沒有可以下載的條碼' : field.missing) : codes.length > 1
    ? `${codes.length} 個條碼，存成一個 ZIP`
    : `${size!.width} × ${size!.height} px，印出來約 ${size!.widthCm.toFixed(1)} × ${size!.heightCm.toFixed(1)} 公分`;

  const deliver = (make: (code: Barcode) => Promise<File>, use: (...files: File[]) => void) => {
    setError('');
    Promise.all(codes.map(make)).then((files) => use(...files)).catch((failure: unknown) => setError(errorMessage(failure, '無法存成圖片')));
  };
  const save = (...files: File[]) => {
    if (files.length === 1) return saveFile(files[0]!);
    zipBlobs(files.map((blob) => ({ name: blob.name, blob })))
      .then((zip) => saveFile(new File([zip], 'barcodes.zip', { type: 'application/zip' })))
      .catch((failure: unknown) => setError(errorMessage(failure, '無法打包成 ZIP')));
  };
  const png = (code: Barcode) => barcodePng(code, look);
  const svg = async (code: Barcode) => barcodeSvg(code, look);
  const type = (value: string) => setTexts({ ...texts, [mode]: value });
  const kindField = (value: BarcodeKind, choices: ReadonlyArray<{ value: BarcodeKind; label: string }>, change: (value: BarcodeKind) => void) => (
    <label className="field">
      <span className="field__label">條碼種類</span>
      <select className="field__input" value={value} onChange={(event) => change(choices[event.currentTarget.selectedIndex]!.value)}>
        {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
      </select>
    </label>
  );

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">產生條碼</h1>
        <p className="hero__desc">商品條碼、貨號或發票載具，存成可以印刷的圖片，也能一次做很多個。檔案不會離開你的裝置。</p>
      </section>
      <section className="panel" aria-label="條碼的內容">
        <ModeSwitch label="用途" modes={MODES} value={mode} onChange={setMode} />
        <div className="field-grid">
          {mode === 'retail' && kindField(retailKind, RETAIL_KINDS, setRetailKind)}
          {mode === 'code' && kindField(codeKind, CODE_KINDS, setCodeKind)}
        </div>
        <div className="field qr-text">
          <label className="field__label" htmlFor="barcode-text">{field.label}</label>
          {mode === 'carrier' ? (
            <input id="barcode-text" className="field__input" value={texts.carrier} placeholder={field.placeholder} maxLength={20} autoComplete="off"
              autoCapitalize="characters" spellCheck={false} onChange={(event) => type(event.currentTarget.value)} />
          ) : (
            <textarea id="barcode-text" className="field__input" rows={4} value={texts[mode]} placeholder={field.placeholder} spellCheck={false}
              onChange={(event) => type(event.currentTarget.value)} />
          )}
          <p className="field__hint">{field.hint}</p>
          {problems.length > 0 && <p role="alert" className="alert alert--error barcode-problems">{problems.join('\n')}</p>}
        </div>
      </section>
      <section className="panel" aria-label="外觀">
        {first ? (
          <div className={`barcode-list ${look.transparent ? 'barcode-list--clear' : ''}`}>
            {codes.map((code) => <Preview key={code.value} code={code} look={look} />)}
          </div>
        ) : <p className="barcode-empty muted">{field.missing}，這裡就會出現條碼</p>}
        <div className="field-grid">
          <label className="field">
            <span className="field__label">大小</span>
            <select className="field__input" value={look.scale} onChange={(event) => setLook({ ...look, scale: Number(event.currentTarget.value) })}>
              {BARCODE_SCALES.map(({ value, label }) => (
                <option key={value} value={value}>{first ? `${label}（約 ${barcodeSize(first, { ...look, scale: value }).widthCm.toFixed(1)} 公分寬）` : label}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="checkbox-row">
          <input type="checkbox" checked={look.showText} onChange={(event) => setLook({ ...look, showText: event.currentTarget.checked })} />
          在下面印出號碼
        </label>
        <label className="checkbox-row">
          <input type="checkbox" checked={look.transparent} onChange={(event) => setLook({ ...look, transparent: event.currentTarget.checked })} />
          背景透明
        </label>
        <p className="field__hint">條碼要用深色印在淺色上，兩邊的留白不要裁掉。大量印刷前，先印一張掃掃看。</p>
      </section>
      <ActionBar error={error} status={status}>
        <ContinueButton disabled={!first} onUse={(use) => deliver(png, use)} />
        <button type="button" className="btn btn--secondary" disabled={!first} onClick={() => deliver(svg, save)}>下載 SVG</button>
        <button type="button" className="btn btn--primary" disabled={!first} onClick={() => deliver(png, save)}>下載 PNG</button>
      </ActionBar>
    </>
  );
}
