import type { OutputFormat, ProcessOptions, SizeMode } from '../types';
import { isExactWebp, SIZE_MODES, supportsTarget } from '../lib/image-settings';
import { NumberField } from './NumberField';

const KB = 1024;
const DEFAULT_TARGET_BYTES = 500 * KB;

/** PNG 靠減少顏色變小；越少檔案越小，也越容易看出雜點。 */
const PNG_COLORS: ReadonlyArray<{ colors: number; label: string }> = [
  { colors: 256, label: '256 色（幾乎看不出差別）' },
  { colors: 128, label: '128 色' },
  { colors: 64, label: '64 色' },
  { colors: 32, label: '32 色（適合簡單的圖）' },
  { colors: 16, label: '16 色（適合線條與文字）' },
];

const COMMON_SIDES = [800, 1280, 1920, 2560];

interface FieldsProps {
  options: ProcessOptions;
  onChange: (change: Partial<ProcessOptions>) => void;
}

/** 要壓多小：指定品質、減少 PNG 的顏色，或限制檔案大小。 */
export function ImageCompressFields({ options, kinds, unsupported = [], onChange }: FieldsProps & {
  /** 格式跟原檔一樣時，這批圖片會存成哪幾種。 */
  kinds: { png: boolean; lossy: boolean };
  /** 瀏覽器自己不能存的格式。 */
  unsupported?: readonly OutputFormat[];
}) {
  const { outputFormat, quality, targetBytes, pngColors } = options;
  const same = outputFormat === 'same';
  const isPng = outputFormat === 'image/png' || (same && !kinds.lossy);
  const mixed = same && kinds.png && kinds.lossy;
  const limited = supportsTarget(options) && targetBytes !== null;
  const isWebp = outputFormat === 'image/webp';
  /** 可以調品質的 WebP 要靠瀏覽器。 */
  const onlyExact = isWebp && unsupported.includes('image/webp');
  const exact = isExactWebp(options, unsupported) && !limited;
  const reduced = isPng && !limited && pngColors !== null;
  const colors = (
    <div className="field">
      <label htmlFor="png-colors" className="field__label">{mixed ? 'PNG 最多幾種顏色' : '最多幾種顏色'}</label>
      <select id="png-colors" className="field__input" value={pngColors ?? ''} onChange={({ target: { value } }) => onChange({ pngColors: value ? Number(value) : null })}>
        {mixed && <option value="">不減少（畫質不變）</option>}
        {PNG_COLORS.map((each) => <option key={each.colors} value={each.colors}>{each.label}</option>)}
      </select>
      <span className="field__hint">截圖、插圖與圖示最有效；照片改存成 WebP 或 JPEG 更小</span>
    </div>
  );
  return (
    <div className="controls-grid">
      <div className="field">
        <label htmlFor="compress-by" className="field__label">壓縮方式</label>
        <select id="compress-by" className="field__input" disabled={!supportsTarget(options)}
          value={limited ? 'target' : reduced ? 'colors' : exact ? 'lossless' : 'quality'}
          onChange={({ target: { value } }) => onChange({
            targetBytes: value === 'target' ? DEFAULT_TARGET_BYTES : null, ...(isPng && { pngColors: value === 'colors' ? 256 : null }), ...(isWebp && { webpLossless: value === 'lossless' }),
          })}>
          {!onlyExact && <option value="quality">{isPng ? '無損（畫質不變）' : supportsTarget(options) ? '指定品質' : '無損'}</option>}
          {isWebp && <option value="lossless">無損（畫質不變）</option>}
          {isPng && <option value="colors">減少顏色（檔案小很多）</option>}
          <option value="target">限制檔案大小</option>
        </select>
        {exact && <span className="field__hint">{onlyExact ? '這個瀏覽器只能存成無損的 WebP。' : ''}截圖、插圖與圖示比 PNG 小；照片會變大，改用{onlyExact ? ' JPEG ' : '「指定品質」'}更小</span>}
      </div>

      {limited ? (
        <NumberField id="target-size" label="每張上限（KB）" min={5} max={100 * KB} value={targetBytes / KB}
          hint={isPng || onlyExact ? '先減少顏色，還是太大才縮小尺寸' : '先降低品質，還是太大才縮小尺寸'}
          onChange={(kb) => onChange({ targetBytes: kb * KB })} />
      ) : reduced ? colors : !isPng && !exact && supportsTarget(options) && (
        <>
          <div className="field">
            <label htmlFor="quality-range" className="field__label">壓縮品質：{quality}%</label>
            <input id="quality-range" type="range" min={10} max={100} step={1} value={quality}
              onChange={(event) => onChange({ quality: Number(event.target.value) })} />
          </div>
          {mixed && colors}
        </>
      )}
    </div>
  );
}

/** 輸出的寬高。 */
export function ImageSizeFields({ options, onChange }: FieldsProps) {
  const percent = options.sizeMode === 'percent';
  return (
    <div className="controls-grid">
      <div className="field">
        <label htmlFor="size-mode" className="field__label">輸出尺寸</label>
        <select id="size-mode" className="field__input" value={options.sizeMode}
          onChange={(event) => {
            const sizeMode = event.target.value as SizeMode;
            // 像素和百分比的數字不能互通，換單位時給新的預設值。
            const keepValue = options.sizeMode !== 'original' && percent === (sizeMode === 'percent');
            onChange({ sizeMode, sizeValue: keepValue ? options.sizeValue : sizeMode === 'percent' ? 50 : 1920 });
          }}>
          {SIZE_MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
        </select>
      </div>

      {options.sizeMode !== 'original' && (
        <NumberField key={percent ? 'percent' : 'px'} id="size-value" label={percent ? '縮小到（%）' : '像素（px）'}
          min={1} max={percent ? 100 : 16384} value={options.sizeValue} suggestions={percent ? undefined : COMMON_SIDES}
          hint={percent ? undefined : '原圖較小時不放大，SVG 除外'}
          onChange={(sizeValue) => onChange({ sizeValue })} />
      )}
    </div>
  );
}
