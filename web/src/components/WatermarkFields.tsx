import { useMemo, useState, type ReactNode } from 'react';
import { normalizeWatermarkText, WATERMARK_MAX_TEXT, type MarkOffset, type WatermarkOptions, type WatermarkPosition } from '../lib/watermark';
import { ColorField } from './ColorField';
import { Fold } from './Fold';
import { LogoField, useLogo, type Logo } from './LogoField';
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

export type WatermarkSettings = {
  kind: (typeof KINDS)[number]['id'];
  text: string;
  color: string;
  textScale: number;
  logoScale: number;
  opacity: number;
  position: WatermarkPosition;
  /** 在預覽上拖曳過之後，離 `position` 多遠。 */
  offset?: MarkOffset;
};

/** 還沒輸入文字或選圖片時回傳 null。`shadow`：文字要不要加陰影。 */
export function watermarkOptions({ kind, text, color, textScale, logoScale, opacity, position, offset }: WatermarkSettings, logo: Logo | null, shadow: boolean): WatermarkOptions | null {
  const place = { opacity, position, ...(offset && { offset }) };
  if (kind === 'text') return normalizeWatermarkText(text) ? { mark: { kind, text, color, scale: textScale, shadow }, ...place } : null;
  return logo && { mark: { kind, image: logo.bitmap, scale: logoScale }, ...place };
}

/** 浮水印的設定與商標；圖片、PDF 和影片共用。`shadow`：文字要不要加陰影，照片上才需要。 */
export function useWatermark(defaults: WatermarkSettings, shadow: boolean, onChange?: () => void) {
  const [settings, setSettings] = useState(defaults);
  const picked = useLogo(onChange);
  const { logo } = picked;
  const options = useMemo(() => watermarkOptions(settings, logo, shadow), [settings, logo, shadow]);

  return {
    settings, picked, logo, options,
    /** 還不能套用的原因。 */
    missing: options ? '' : settings.kind === 'text' ? '請輸入浮水印文字' : '請選取圖片或商標',
    ready: !!options && !(settings.kind === 'image' && picked.loading),
    change(patch: Partial<WatermarkSettings>) {
      setSettings((previous) => ({ ...previous, ...patch }));
      onChange?.();
    },
  };
}

interface WatermarkFieldsProps {
  watermark: Pick<ReturnType<typeof useWatermark>, 'settings' | 'change' | 'picked'>;
  id: string;
  placeholder: string;
  textLabel?: string;
  /** 取代文字的輸入欄。 */
  textField?: ReactNode;
  /** 文字與圖片的切換；自己做切換時關掉。 */
  showKinds?: boolean;
  disabled: boolean;
}

export function WatermarkFields({ watermark, id, placeholder, textLabel = '浮水印文字', textField, showKinds = true, disabled }: WatermarkFieldsProps) {
  const { settings, change, picked } = watermark;
  const opacityField = (
    <label className="field">
      <span className="field__label">不透明度：{settings.opacity}%</span>
      <input type="range" min={5} max={100} step={5} value={settings.opacity} disabled={disabled}
        onChange={(event) => change({ opacity: Number(event.currentTarget.value) })} />
    </label>
  );
  return (
    <>
      {showKinds && <ModeSwitch label="浮水印類型" modes={KINDS} value={settings.kind} disabled={disabled} onChange={(kind) => change({ kind })} />}
      <div className="field-grid">
        {settings.kind === 'text' ? textField ?? (
          <label className="field">
            <span className="field__label">{textLabel}</span>
            <input className="field__input" value={settings.text} maxLength={WATERMARK_MAX_TEXT} disabled={disabled} placeholder={placeholder}
              onChange={(event) => change({ text: event.currentTarget.value })} />
          </label>
        ) : (
          <LogoField value={picked} hint="建議用透明背景的 PNG 或 SVG" disabled={disabled} />
        )}
        <label className="field">
          <span className="field__label">位置</span>
          <select className="field__input" value={settings.offset ? 'dragged' : settings.position} disabled={disabled}
            onChange={(event) => change({ position: event.currentTarget.value as WatermarkPosition, offset: undefined })}>
            {settings.offset && <option value="dragged">拖曳的位置</option>}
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
        {settings.kind === 'image' && opacityField}
      </div>
      {settings.kind === 'text' && (
        <div className="fold-list">
          <Fold title="顏色與不透明度" value={`${settings.color} · ${settings.opacity}%`}>
            <div className="field-grid">
              <ColorField id={`${id}-color`} label="顏色" value={settings.color} disabled={disabled} onChange={(color) => change({ color })} />
              {opacityField}
            </div>
          </Fold>
        </div>
      )}
      {settings.kind === 'image' && (
        <>
          {picked.error && <p role="alert" className="alert alert--error">{picked.error}</p>}
          <p className="field__hint watermark-tip">商標有白色背景時，可以先用 <a href="#cutout">圖片去背</a> 處理。</p>
        </>
      )}
    </>
  );
}
