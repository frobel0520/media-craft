import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { makeQrCode, type QrLevel } from '../lib/qr-code';
import { contactContent, looksLikeBareUrl, wifiContent, WIFI_SECURITY, withScheme, type ContactDetails, type WifiDetails } from '../lib/qr-content';
import { colorProblem, drawQr, qrPng, qrScale, qrSvg, type QrLook } from '../lib/qr-image';
import { saveFile } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { ContinueButton } from './ContinueButton';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { LogoField, useLogo } from './LogoField';
import { ModeSwitch } from './ModeSwitch';
import { useEntryMode } from './ToolPane';

const MODES = [
  { id: 'text', title: '網址或文字', desc: '網頁、社群帳號或一段話' },
  { id: 'wifi', title: 'Wi-Fi', desc: '掃描後直接連線，不用打密碼' },
  { id: 'contact', title: '聯絡人', desc: '掃描後加入手機通訊錄' },
] as const;
type Mode = (typeof MODES)[number]['id'];

const CONTACT_FIELDS = [
  { id: 'name', label: '姓名', type: 'text' }, { id: 'phone', label: '電話', type: 'tel' }, { id: 'email', label: 'Email', type: 'email' },
  { id: 'company', label: '公司', type: 'text' }, { id: 'title', label: '職稱', type: 'text' }, { id: 'website', label: '網址', type: 'url' },
] as const;

const MISSING: Record<Mode, string> = { text: '請輸入網址或文字', wifi: '請輸入 Wi-Fi 名稱與密碼', contact: '請輸入姓名' };
const SIZES = [
  { value: 512, label: '小（約 500 px）' }, { value: 1024, label: '中（約 1,000 px）' },
  { value: 2048, label: '大（約 2,000 px）' }, { value: 4096, label: '特大（約 4,000 px，大型輸出）' },
] as const;
const MARGINS = [{ value: 4, label: '標準' }, { value: 2, label: '窄' }] as const;
const LEVELS: ReadonlyArray<{ value: QrLevel; label: string }> = [
  { value: 'M', label: '一般' }, { value: 'H', label: '高（適合會磨損的地方）' },
];
/** 太小的圖案放不下看得清楚的商標，內容再短也用這個版本。 */
const LOGO_MIN_VERSION = 5;
/** SVG 裡的商標最長邊幾 px。 */
const SVG_LOGO_SIDE = 512;
const PREVIEW_SIDE = 640;
/** 一邊超過幾格時提醒內容太長；貼紙大小的圖案印出來，一格不到 0.4 公釐。 */
const DENSE_SIDE = 77;

function logoDataUrl(bitmap: ImageBitmap): Promise<string> {
  const scale = Math.min(1, SVG_LOGO_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('瀏覽器無法繪製圖片');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type: 'image/png' }).then((blob) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  }));
}

export default function QrWorkbench() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<Mode>('text');
  const [text, setText] = useState('');
  const [wifi, setWifi] = useState<WifiDetails>({ name: '', password: '', security: 'WPA', hidden: false });
  const [contact, setContact] = useState<ContactDetails>({ name: '', phone: '', email: '', company: '', title: '', website: '' });
  const [colors, setColors] = useState({ color: '#000000', background: '#ffffff', clear: false });
  const [margin, setMargin] = useState<number>(4);
  const [level, setLevel] = useState<QrLevel>('M');
  const [wanted, setWanted] = useState<number>(1024);
  const [error, setError] = useState('');
  const picked = useLogo();
  useEntryMode(MODES, false, setMode);

  const content = useDeferredValue({ text: text.trim(), wifi: wifiContent(wifi), contact: contactContent(contact) }[mode]);
  // 商標會蓋掉中間，用最高的等級才補得回來。
  const hasLogo = !!picked.logo;
  const least = hasLogo ? 'H' : level;
  const { qr, problem } = useMemo(() => {
    try {
      return { qr: content ? makeQrCode(content, least, { minVersion: hasLogo ? LOGO_MIN_VERSION : 1 }) : null, problem: '' };
    } catch (failure) {
      return { qr: null, problem: errorMessage(failure, '無法產生 QR Code') };
    }
  }, [content, least, hasLogo]);
  const look: QrLook = useMemo(() => ({ color: colors.color, background: colors.clear ? null : colors.background, margin }), [colors, margin]);
  const logo = useMemo(() => (
    picked.logo && { image: picked.logo.bitmap, width: picked.logo.bitmap.width, height: picked.logo.bitmap.height }
  ), [picked.logo]);
  const scale = qr ? qrScale(qr.size, margin, wanted) : 1;
  const side = qr ? (qr.size + margin * 2) * scale : 0;
  const warning = colorProblem(look);
  const lookSummary = [
    SIZES.find(({ value }) => value === wanted)!.label.replace(/（.*/, ''),
    colors.color === '#000000' && !colors.clear && colors.background === '#ffffff' ? '黑白' : '自訂顏色', hasLogo && '有商標',
  ].filter(Boolean).join(' · ');

  useEffect(() => {
    if (canvas.current?.getContext('2d') && qr) drawQr(canvas.current, qr, look, qrScale(qr.size, look.margin, PREVIEW_SIDE), logo);
  }, [qr, look, logo]);

  const deliver = (make: () => Promise<File>, use: (file: File) => void) => {
    setError('');
    make().then(use).catch((failure: unknown) => setError(errorMessage(failure, '無法存成圖片')));
  };
  const png = () => qrPng(qr!, look, scale, logo);
  const svg = async () => qrSvg(qr!, look, scale, logo && { url: await logoDataUrl(picked.logo!.bitmap), ratio: logo.width / logo.height });
  const select = <T extends string | number>(label: string, value: T, choices: ReadonlyArray<{ value: T; label: string }>, change: (value: T) => void, disabled = false) => (
    <label className="field">
      <span className="field__label">{label}</span>
      <select className="field__input" value={value} disabled={disabled}
        onChange={(event) => change(choices[event.currentTarget.selectedIndex].value)}>
        {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
      </select>
    </label>
  );

  return (
    <>
      <Hero tool="qr-code">內容直接寫在圖案裡，不經過任何網站，也不會過期。</Hero>
      <section className="panel" aria-label="QR Code 的內容">
        <ModeSwitch label="內容" modes={MODES} value={mode} onChange={setMode} />
        {mode === 'text' && (
          <div className="field qr-text">
            <label className="field__label" htmlFor="qr-text">網址或文字</label>
            <textarea id="qr-text" className="field__input" rows={3} value={text} placeholder="例如：https://example.com"
              onChange={(event) => setText(event.currentTarget.value)} />
            {looksLikeBareUrl(text) && (
              <p className="alert alert--note">
                網址前面要有 https://，手機掃了才會直接打開。
                <button type="button" className="btn btn--secondary btn--compact" onClick={() => setText(withScheme(text))}>加上 https://</button>
              </p>
            )}
          </div>
        )}
        {mode === 'wifi' && (
          <>
            <div className="field-grid">
              <label className="field">
                <span className="field__label">Wi-Fi 名稱</span>
                <input className="field__input" value={wifi.name} maxLength={32} autoComplete="off" spellCheck={false}
                  onChange={(event) => setWifi({ ...wifi, name: event.currentTarget.value })} />
              </label>
              {select('加密方式', wifi.security, WIFI_SECURITY.map(({ id, label }) => ({ value: id, label })), (security) => setWifi({ ...wifi, security }))}
              {wifi.security !== 'nopass' && (
                <label className="field">
                  <span className="field__label">密碼</span>
                  <input className="field__input" value={wifi.password} maxLength={63} autoComplete="off" spellCheck={false}
                    onChange={(event) => setWifi({ ...wifi, password: event.currentTarget.value })} />
                </label>
              )}
            </div>
            <label className="checkbox-row">
              <input type="checkbox" checked={wifi.hidden} onChange={(event) => setWifi({ ...wifi, hidden: event.currentTarget.checked })} />
              這是隱藏的網路
            </label>
            <p className="field__hint">大小寫和空格都要和路由器上的一樣。看得到這張圖的人都能連線。</p>
          </>
        )}
        {mode === 'contact' && (
          <div className="field-grid">
            {CONTACT_FIELDS.map(({ id, label, type }) => (
              <label key={id} className="field">
                <span className="field__label">{label}</span>
                <input className="field__input" type={type} value={contact[id]} maxLength={200} autoComplete="off"
                  onChange={(event) => setContact({ ...contact, [id]: event.currentTarget.value })} />
              </label>
            ))}
          </div>
        )}
      </section>
      <section className="panel" aria-label="外觀">
        {qr ? (
          <canvas ref={canvas} className={`qr-preview ${colors.clear ? 'qr-preview--clear' : ''}`} role="img" aria-label="QR Code 預覽" />
        ) : <p className="qr-empty muted">{problem || `${MISSING[mode]}，這裡就會出現 QR Code`}</p>}
        {qr && warning && <p role="status" className="alert alert--note">{warning}</p>}
        {qr && qr.size > DENSE_SIDE && (
          <p role="status" className="alert alert--note">內容比較長，圖案會很密。請印大一點，或縮短內容，會比較好掃。</p>
        )}
        <Fold title="大小、顏色與商標" value={lookSummary}>
          <div className="field-grid">
            <ColorField id="qr-color" label="圖案顏色" value={colors.color} onChange={(color) => setColors({ ...colors, color })} />
            <ColorField id="qr-background" label="背景顏色" value={colors.background} disabled={colors.clear}
              onChange={(background) => setColors({ ...colors, background })} />
            <LogoField value={picked} hint="可以不放；會放在正中間" removable />
            {select('大小', wanted, SIZES, setWanted)}
            {select('四周留白', margin, MARGINS, setMargin)}
            {select('容錯', least, LEVELS, setLevel, hasLogo)}
          </div>
          <label className="checkbox-row">
            <input type="checkbox" checked={colors.clear} onChange={(event) => setColors({ ...colors, clear: event.currentTarget.checked })} />
            背景透明
          </label>
        </Fold>
        {picked.error && <p role="alert" className="alert alert--error">{picked.error}</p>}
        <p className="field__hint">印出來之前，先用手機掃一次。要大量印刷或放很大，用 SVG 才不會模糊。</p>
      </section>
      <ActionBar error={error} status={qr ? `${side} × ${side} px` : problem || MISSING[mode]}>
        <ContinueButton disabled={!qr} onUse={(use) => deliver(png, use)} />
        <button type="button" className="btn btn--secondary" disabled={!qr} onClick={() => deliver(svg, saveFile)}>下載 SVG</button>
        <button type="button" className="btn btn--primary" disabled={!qr} onClick={() => deliver(png, saveFile)}>下載 PNG</button>
      </ActionBar>
    </>
  );
}
