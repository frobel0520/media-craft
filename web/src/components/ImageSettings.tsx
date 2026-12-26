import type { CropRatio, ImageTask, OutputFormat, ProcessOptions, RotationDeg } from '../types';
import { formatName } from '../lib/image-encoders';
import { formatOutputFileName } from '../lib/image-file';
import {
  DEFAULT_IMAGE_SETTINGS, describeColor, describeCompression, describeFormat, describeSize, describeSketch, describeTurn, isExactWebp, missingFormats, outputKinds,
} from '../lib/image-settings';
import { Fold } from './Fold';
import { FoldStack } from './FoldStack';
import { ImageColorFields, ImageNoiseFields, ImageSharpenFields, ImageSketchFields } from './ImageColorFields';
import { ImageCompressFields, ImageSizeFields } from './ImageOutputFields';

const FORMATS: ReadonlyArray<{ id: ProcessOptions['outputFormat']; label: string }> = [
  { id: 'same', label: '跟原檔一樣' },
  { id: 'image/jpeg', label: 'JPEG（到處都能開，透明處會變白）' },
  { id: 'image/png', label: 'PNG（保留透明，適合截圖與圖示）' },
  { id: 'image/webp', label: 'WebP（檔案小，適合網頁）' },
  { id: 'image/avif', label: 'AVIF（檔案更小，舊裝置可能打不開）' },
  { id: 'image/bmp', label: 'BMP（無壓縮）' },
  { id: 'image/x-icon', label: 'ICO（圖示，最大 256 px）' },
];

const RATIOS: ReadonlyArray<{ id: CropRatio; label: string }> = [
  { id: 'original', label: '維持原比例' },
  { id: '1:1', label: '1:1（正方形，適合頭像）' },
  { id: '4:3', label: '4:3（一般相片）' },
  { id: '16:9', label: '16:9（寬螢幕、影片封面）' },
  { id: '3:2', label: '3:2（單眼相機）' },
  { id: '9:16', label: '9:16（手機直式）' },
];

const EXTENSIONS: Partial<Record<ProcessOptions['outputFormat'], string>> = {
  'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/x-icon': 'ico',
};

const OTHERS = { compress: '壓縮', size: '尺寸', crop: '裁切與旋轉', color: '調色', noise: '去雜訊', sharpen: '銳利度', sketch: '素描', name: '檔名' };

interface ImageSettingsProps {
  options: ProcessOptions;
  tasks: readonly ImageTask[];
  unsupported: readonly OutputFormat[];
  /** 使用者要做的那一件事用到哪一組。 */
  part?: string;
  onChange: (change: Partial<ProcessOptions>) => void;
}

/** 圖片的所有設定，套用到整批。 */
export function ImageSettings({ options, tasks, unsupported, part, onChange }: ImageSettingsProps) {
  const kinds = outputKinds(tasks.map(({ beforeReport }) => beforeReport?.format), unsupported);
  const missing = missingFormats(unsupported);
  const { rotate, flipH, flipV, sharpen, cropRatio, outputFormat, fileNameTemplate } = options;
  /** 「無損」在另一組設定裡，不說會找不到。 */
  const canBeExact = outputFormat === 'image/webp' && !isExactWebp(options, unsupported);
  const turn = (degrees: number) => onChange({ rotate: ((rotate + degrees) % 360) as RotationDeg });
  const turned = rotate !== 0 || flipH || flipV;
  return (
    <section className="panel controls" aria-label="處理設定">
      <div className="fold-list">
        <FoldStack part={part} others={OTHERS}>
          {[
            <Fold key="compress" title="壓縮" value={describeCompression(options, kinds, unsupported)} open>
              <ImageCompressFields options={options} kinds={kinds} unsupported={unsupported} onChange={onChange} />
            </Fold>,
            <Fold key="size" title="輸出尺寸" value={describeSize(options)} changed={options.sizeMode !== 'original'}>
              <ImageSizeFields options={options} onChange={onChange} />
            </Fold>,
            <Fold key="crop" title="裁切與旋轉" value={describeTurn(options)} changed={turned || cropRatio !== 'original'}>
              <div className="controls-grid">
                <div className="field">
                  <label htmlFor="crop-ratio" className="field__label">整批裁切（從中央裁）</label>
                  <select id="crop-ratio" className="field__input" value={cropRatio} onChange={(event) => onChange({ cropRatio: event.target.value as CropRatio })}>
                    {RATIOS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                  <span className="field__hint">想自己選範圍，按圖片旁的「裁切／轉正」</span>
                </div>
                <div className="field">
                  <span className="field__label">旋轉與翻轉</span>
                  <div className="transform-toolbar" role="group" aria-label="旋轉與翻轉">
                    <button type="button" className="btn btn--secondary btn--compact" onClick={() => turn(270)}>↺ 左轉 90°</button>
                    <button type="button" className="btn btn--secondary btn--compact" onClick={() => turn(90)}>↻ 右轉 90°</button>
                    <button type="button" className={`btn btn--secondary btn--compact ${flipH ? 'btn--active' : ''}`} aria-pressed={flipH}
                      onClick={() => onChange({ flipH: !flipH })}>⇄ 水平翻轉</button>
                    <button type="button" className={`btn btn--secondary btn--compact ${flipV ? 'btn--active' : ''}`} aria-pressed={flipV}
                      onClick={() => onChange({ flipV: !flipV })}>⇅ 垂直翻轉</button>
                    {turned && (
                      <button type="button" className="btn btn--ghost btn--compact" onClick={() => onChange({ rotate: 0, flipH: false, flipV: false })}>重設</button>
                    )}
                  </div>
                </div>
              </div>
            </Fold>,
            <ImageColorFields key="color" title="調色" value={describeColor(options)} changed={describeColor(options) !== '原色'} options={options} tasks={tasks} onChange={onChange} />,
            <ImageNoiseFields key="noise" title="去雜訊" value={options.denoise ? `強度 ${options.denoise}` : '不用'} changed={options.denoise > 0} options={options} tasks={tasks} onChange={onChange} />,
            <ImageSharpenFields key="sharpen" title="銳利度" value={sharpen ? String(sharpen) : '不加強'} changed={sharpen > 0} options={options} tasks={tasks} onChange={onChange} />,
            <ImageSketchFields key="sketch" title="素描" value={describeSketch(options)} changed={options.sketch !== 'none'} options={options} tasks={tasks} onChange={onChange} />,
            <Fold key="name" title="檔名規則" value={fileNameTemplate || DEFAULT_IMAGE_SETTINGS.fileNameTemplate} changed={fileNameTemplate !== DEFAULT_IMAGE_SETTINGS.fileNameTemplate}>
              <div className="field">
                <label htmlFor="filename-template" className="field__label">檔名規則</label>
                <input id="filename-template" type="text" className="field__input" value={fileNameTemplate} placeholder={DEFAULT_IMAGE_SETTINGS.fileNameTemplate}
                  onChange={(event) => onChange({ fileNameTemplate: event.target.value })} />
                <span className="field__hint">
                  {'{name}'} 原檔名、{'{width}'} {'{height}'} 寬高、{'{index}'} 順序。預覽：
                  {formatOutputFileName('photo.jpg', EXTENSIONS[outputFormat] ?? 'jpg', fileNameTemplate, { width: 1280, height: 720, index: 1 })}
                </span>
              </div>
            </Fold>,
            <Fold key="output" title="輸出格式" value={describeFormat(options)}>
              <div className="field">
                <label htmlFor="output-format" className="field__label">輸出格式</label>
                <select id="output-format" className="field__input" value={outputFormat} aria-describedby={canBeExact || missing.length > 0 ? 'output-format-hint' : undefined}
                  onChange={(event) => onChange({ outputFormat: event.target.value as ProcessOptions['outputFormat'] })}>
                  {FORMATS.map(({ id, label }) => <option key={id} value={id} disabled={id !== 'same' && missing.includes(id)}>{label}</option>)}
                </select>
                {(canBeExact || missing.length > 0) && (
                  <span id="output-format-hint" className="field__hint">
                    {[canBeExact && '要畫質完全不變，到「壓縮」選「無損」', missing.length > 0 && `這個瀏覽器無法輸出 ${missing.map(formatName).join('、')}`].filter(Boolean).join('。')}
                  </span>
                )}
              </div>
            </Fold>,
          ]}
        </FoldStack>
      </div>
    </section>
  );
}
