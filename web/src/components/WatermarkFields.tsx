import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { matchesAccept, sortFiles } from '../lib/file-accept';
import { isSvgFile } from '../lib/rasterize-svg';
import {
  decodeLogo, LOGO_ACCEPT, LOGO_MAX_BYTES, normalizeWatermarkText, WATERMARK_MAX_TEXT, type WatermarkOptions, type WatermarkPosition,
} from '../lib/watermark';
import { ColorField } from './ColorField';
import { ModeSwitch } from './ModeSwitch';

const POSITIONS: Array<{ id: WatermarkPosition; label: string }> = [
  { id: 'top-left', label: '左上' }, { id: 'top', label: '上方' }, { id: 'top-right', label: '右上' },
  { id: 'left', label: '左側' }, { id: 'center', label: '置中' }, { id: 'right', label: '右側' },
  { id: 'bottom-left', label: '左下' }, { id: 'bottom', label: '下方' }, { id: 'bottom-right', label: '右下' },
  { id: 'tile', label: '斜向平鋪' },
];

const KINDS = [
  { id: 'text', title: '文字', desc: '輸入姓名、網址或版權聲明' },
  { id: 'image', title: '圖片或商標', desc: '放上自己的 PNG、SVG、JPEG 或 WebP' },
] as const;

type Logo = { id: number; name: string; detail: string; bitmap: ImageBitmap };
export type WatermarkSettings = {
  kind: (typeof KINDS)[number]['id'];
  text: string;
  color: string;
  textScale: number;
  logoScale: number;
  opacity: number;
  position: WatermarkPosition;
};

let logoCount = 0;

/** 浮水印的設定與商標；圖片、PDF 和影片共用。`shadow`：文字要不要加陰影，照片上才需要。 */
export function useWatermark(defaults: WatermarkSettings, shadow: boolean, onChange?: () => void) {
  const [settings, setSettings] = useState(defaults);
  const [logo, setLogo] = useState<Logo | null>(null);
  const [logoLoading, setLogoLoading] = useState(false);
  const [logoError, setLogoError] = useState('');
  const options = useMemo<WatermarkOptions | null>(() => {
    const { kind, text, color, textScale, logoScale, opacity, position } = settings;
    if (kind === 'text') {
      return normalizeWatermarkText(text) ? { mark: { kind, text, color, scale: textScale, shadow }, opacity, position } : null;
    }
    return logo ? { mark: { kind, image: logo.bitmap, scale: logoScale }, opacity, position } : null;
  }, [settings, logo, shadow]);

  useEffect(() => () => logo?.bitmap.close(), [logo]);

  return {
    settings, logo, logoLoading, logoError, options,
    /** 還不能套用的原因。 */
    missing: options ? '' : settings.kind === 'text' ? '請輸入浮水印文字' : '請選取圖片或商標',
    ready: !!options && !(settings.kind === 'image' && logoLoading),
    change(patch: Partial<WatermarkSettings>) {
      setSettings((previous) => ({ ...previous, ...patch }));
      onChange?.();
    },
    async chooseLogo(files: File[]) {
      const { accepted: [file], notice } = sortFiles(files, {
        accepts: (candidate) => matchesAccept(candidate, LOGO_ACCEPT), formats: 'PNG、SVG、JPEG、WebP', multiple: false, maxBytes: LOGO_MAX_BYTES,
      });
      setLogoError(notice);
      if (!file) return;
      setLogoLoading(true);
      try {
        const bitmap = await decodeLogo(file);
        setLogo({ id: ++logoCount, name: file.name, detail: isSvgFile(file) ? '向量圖，放大也清晰' : `${bitmap.width} × ${bitmap.height}`, bitmap });
        onChange?.();
      } catch (failure) {
        setLogoError(`${file.name}：${errorMessage(failure, '無法讀取圖片')}`);
      } finally {
        setLogoLoading(false);
      }
    },
  };
}

interface WatermarkFieldsProps {
  watermark: ReturnType<typeof useWatermark>;
  id: string;
  placeholder: string;
  textLabel?: string;
  /** 文字與圖片的切換；自己做切換時關掉。 */
  showKinds?: boolean;
  disabled: boolean;
}

export function WatermarkFields({ watermark, id, placeholder, textLabel = '浮水印文字', showKinds = true, disabled }: WatermarkFieldsProps) {
  const { settings, change, logo, logoLoading, logoError } = watermark;
  const logoInput = useRef<HTMLInputElement>(null);
  return (
    <>
      {showKinds && <ModeSwitch label="浮水印類型" modes={KINDS} value={settings.kind} disabled={disabled} onChange={(kind) => change({ kind })} />}
      <div className="field-grid">
        {settings.kind === 'text' ? (
          <>
            <label className="field">
              <span className="field__label">{textLabel}</span>
              <input className="field__input" value={settings.text} maxLength={WATERMARK_MAX_TEXT} disabled={disabled} placeholder={placeholder}
                onChange={(event) => change({ text: event.currentTarget.value })} />
            </label>
            <ColorField id={`${id}-color`} label="顏色" value={settings.color} disabled={disabled} onChange={(color) => change({ color })} />
          </>
        ) : (
          <div className="field watermark-logo">
            <span className="field__label">圖片或商標</span>
            <input ref={logoInput} type="file" hidden accept={LOGO_ACCEPT} aria-label="圖片或商標檔案" onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void watermark.chooseLogo(files);
            }} />
            <button type="button" className="btn btn--secondary" disabled={disabled || logoLoading} onClick={() => logoInput.current?.click()}>
              {logo ? '更換' : '選取'}圖片或商標
            </button>
            <p className="field__hint" role="status">
              {logoLoading ? '正在讀取…' : logo
                ? `${logo.name} · ${logo.detail}`
                : '建議用透明背景的 PNG 或 SVG'}
            </p>
          </div>
        )}
        <label className="field">
          <span className="field__label">位置</span>
          <select className="field__input" value={settings.position} disabled={disabled}
            onChange={(event) => change({ position: event.currentTarget.value as WatermarkPosition })}>
            {POSITIONS.map((position) => <option key={position.id} value={position.id}>{position.label}</option>)}
          </select>
        </label>
        {settings.kind === 'text' ? (
          <label className="field">
            <span className="field__label">文字大小：短邊的 {settings.textScale}%</span>
            <input type="range" min={1} max={20} value={settings.textScale} disabled={disabled}
              onChange={(event) => change({ textScale: Number(event.currentTarget.value) })} />
          </label>
        ) : (
          <label className="field">
            <span className="field__label">圖片大小：短邊的 {settings.logoScale}%</span>
            <input type="range" min={5} max={80} value={settings.logoScale} disabled={disabled}
              onChange={(event) => change({ logoScale: Number(event.currentTarget.value) })} />
          </label>
        )}
        <label className="field">
          <span className="field__label">不透明度：{settings.opacity}%</span>
          <input type="range" min={5} max={100} step={5} value={settings.opacity} disabled={disabled}
            onChange={(event) => change({ opacity: Number(event.currentTarget.value) })} />
        </label>
      </div>
      {settings.kind === 'image' && (
        <>
          {logoError && <p role="alert" className="alert alert--error">{logoError}</p>}
          <p className="field__hint watermark-tip">商標有白色背景時，可以先用 <a href="#cutout">圖片去背</a> 處理。</p>
        </>
      )}
    </>
  );
}
