import type { Size } from '../lib/crop-box';
import { chooseCrop, cropRatio, VIDEO_CROP_PRESETS, type VideoCrop } from '../lib/video-crop';
import { AdjustableBox, boxStyle, CORNERS, EDGES } from './AdjustableBox';
import { moveRadio } from './ModeSwitch';

interface CropProps {
  /** 整個畫面的大小。 */
  frame: Size;
  crop: VideoCrop | null;
  onChange: (crop: VideoCrop | null) => void;
}

/** 選裁切比例；影片與 GIF 共用。 */
export function CropChoices({ frame, crop, disabled, onChange }: CropProps & { disabled?: boolean }) {
  return (
    <div className="transform-toolbar" role="radiogroup" aria-label="裁切比例" onKeyDown={moveRadio}>
      {[{ id: null, label: '不裁切' }, ...VIDEO_CROP_PRESETS].map(({ id, label }) => {
        const chosen = (crop?.id ?? null) === id;
        return (
          <button key={label} type="button" role="radio" aria-checked={chosen} tabIndex={chosen ? 0 : -1} disabled={disabled}
            className={`btn btn--secondary btn--compact ${chosen ? 'btn--active' : ''}`}
            onClick={() => onChange(id && chooseCrop(id, frame, crop))}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

/** 裁掉的部分變暗。 */
export const CropShade = ({ frame, crop }: { frame: Size; crop: VideoCrop }) => (
  <div className="crop-shade" aria-hidden="true"><div style={boxStyle(crop.box, frame)} /></div>
);

/** 蓋在畫面上、可以拖曳的範圍。 */
export const CropBox = ({ frame, crop, onChange }: { frame: Size; crop: VideoCrop; onChange: (crop: VideoCrop) => void }) => (
  <AdjustableBox className="crop-box crop-box--thirds" label="裁切範圍，可用方向鍵移動" box={crop.box} image={frame}
    ratio={cropRatio(crop.id)} handles={cropRatio(crop.id) ? CORNERS : [...EDGES, ...CORNERS]} onChange={(box) => onChange({ ...crop, box })} />
);
