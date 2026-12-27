import type { Size } from '../lib/crop-box';
import { formatBytes } from '../lib/format';
import { VIDEO_RES_PRESETS, type VideoOutputFormatId } from '../lib/video-compress';
import { MERGE_FORMATS, MERGE_QUALITIES, type MergeQuality } from '../lib/video-merge-plan';
import { Fold } from './Fold';

interface VideoOutputFoldProps {
  /** 原本的寬度；比它大的尺寸不能選。 */
  sourceWidth: number;
  size: Size;
  /** 0 是維持原本的大小。 */
  maxWidth: number;
  quality: MergeQuality;
  formatId: VideoOutputFormatId;
  /** 這個瀏覽器能輸出的格式；還不知道時是 null。 */
  formats: ReadonlySet<VideoOutputFormatId> | null;
  estimatedBytes: number;
  disabled: boolean;
  onMaxWidth: (value: number) => void;
  onQuality: (value: MergeQuality) => void;
  onFormat: (value: VideoOutputFormatId) => void;
}

/** 影片尺寸、畫質與格式，收合時顯示目前的選擇。 */
export function VideoOutputFold({ sourceWidth, size, maxWidth, quality, formatId, formats, estimatedBytes, disabled, onMaxWidth, onQuality, onFormat }: VideoOutputFoldProps) {
  const labels = [
    MERGE_FORMATS.find(({ id }) => id === formatId)?.shortLabel, MERGE_QUALITIES.find(({ id }) => id === quality)!.label.replace(/（.*/, ''), `${size.width} × ${size.height}`,
  ];
  return (
    <Fold title="輸出格式與畫質" value={labels.join(' · ')}>
      <fieldset className="field-grid" disabled={disabled}>
        <label className="field">
          <span className="field__label">影片尺寸</span>
          <select className="field__input" value={maxWidth} onChange={(event) => onMaxWidth(Number(event.currentTarget.value))}>
            {VIDEO_RES_PRESETS.map(({ value, label }) => <option key={value} value={value} disabled={value >= sourceWidth}>{label}</option>)}
          </select>
        </label>
        <label className="field">
          <span className="field__label">畫質</span>
          <select className="field__input" value={quality} onChange={(event) => onQuality(event.currentTarget.value as MergeQuality)}>
            {MERGE_QUALITIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
          <span className="field__hint">預估約 {formatBytes(estimatedBytes)}</span>
        </label>
        <label className="field">
          <span className="field__label">輸出格式</span>
          <select className="field__input" value={formatId} onChange={(event) => onFormat(event.currentTarget.value as VideoOutputFormatId)}>
            {MERGE_FORMATS.map(({ id, label }) => <option key={id} value={id} disabled={formats !== null && !formats.has(id)}>{label}</option>)}
          </select>
        </label>
      </fieldset>
    </Fold>
  );
}
