import { useState } from 'react';
import {
  CROP_PRESETS, fromSelection, getCropPreset, initialPreset, isWholeImage, largestBox, minHeight, minWidth, moveBox,
  presetRatio, reshapeBox, roundBox, toSelection, type Box, type Size,
} from '../lib/crop-box';
import { useDrawableUrl } from '../lib/drawable-url';
import type { CropPresetId, CropSelection, ImageTask, ProcessOptions } from '../types';
import { AdjustableBox, boxStyle, CORNERS, EDGES } from './AdjustableBox';
import { Modal } from './Modal';
import { NumberField } from './NumberField';

interface CropDialogProps {
  task: Pick<ImageTask, 'file' | 'previewUrl' | 'crop'>;
  options: Pick<ProcessOptions, 'cropRatio' | 'rotate' | 'flipH' | 'flipV'>;
  /** 還有幾張一樣大的圖片可以一起套用。 */
  sameSizeCount: number;
  onApply: (crop: CropSelection | null, toSameSize: boolean) => void;
  onClose: () => void;
}

export function CropDialog({ task, options, sameSizeCount, onApply, onClose }: CropDialogProps) {
  const { url, error } = useDrawableUrl(task.file, task.previewUrl);
  const [failed, setFailed] = useState(false);
  const [image, setImage] = useState<Size | null>(null);
  const [preset, setPreset] = useState<CropPresetId>(() => initialPreset(task.crop, options.cropRatio));
  const [box, setBox] = useState<Box>({ x: 0, y: 0, width: 1, height: 1 });
  const [toSameSize, setToSameSize] = useState(false);
  const problem = error ?? (failed ? '這個瀏覽器無法顯示這張圖片，不能裁切' : null);

  function start(size: Size) {
    if (!size.width || !size.height) {
      setFailed(true);
      return;
    }
    const ratio = presetRatio(preset, size);
    setImage(size);
    setBox(task.crop ? fromSelection(task.crop, size) : ratio ? largestBox(ratio, size) : { x: 0, y: 0, ...size });
  }

  return (
    <Modal title="裁切圖片" subtitle={task.file.name} closeLabel="關閉裁切視窗" onClose={onClose} keepOpen>
      {problem && <p className="alert alert--error" role="alert">{problem}</p>}
      {url && !problem && (
        <div className="crop-stage">
          <div className="crop-stage__image">
            <img src={url} alt={task.file.name} draggable={false} onError={() => setFailed(true)}
              onLoad={({ currentTarget: img }) => start({ width: img.naturalWidth, height: img.naturalHeight })} />
            {image && renderBox(image)}
          </div>
        </div>
      )}
      {!url && !problem && <p role="status">正在讀取圖片…</p>}
      {image && renderFields(image)}
      <footer className="modal__foot">
        {task.crop && <button type="button" className="btn btn--ghost" onClick={() => onApply(null, toSameSize)}>清除裁切</button>}
        <button type="button" className="btn btn--secondary" onClick={onClose}>取消</button>
        {image && <button type="button" className="btn btn--primary" onClick={() => {
          const rounded = roundBox(box, image);
          onApply(isWholeImage(rounded, image, preset) ? null : toSelection(rounded, image, preset), toSameSize);
        }}>套用裁切</button>}
      </footer>
    </Modal>
  );

  function renderBox(size: Size) {
    const ratio = presetRatio(preset, size);
    return (
      <>
        <div className="crop-shade" aria-hidden="true"><div style={boxStyle(box, size)} /></div>
        <AdjustableBox className="crop-box crop-box--thirds" label="裁切範圍，可用方向鍵移動" box={box} image={size} ratio={ratio}
          handles={ratio ? CORNERS : [...EDGES, ...CORNERS]} onChange={setBox} />
      </>
    );
  }

  function renderFields(size: Size) {
    const ratio = presetRatio(preset, size);
    const { x, y, width, height } = roundBox(box, size);
    const { output } = getCropPreset(preset);
    const roomX = size.width - x;
    const roomY = size.height - y;
    const resizeTo = (nextWidth: number, nextHeight: number) =>
      setBox(moveBox({ ...box, width: nextWidth, height: nextHeight }, x, y, size));
    const changed = options.rotate !== 0 || options.flipH || options.flipV;

    return (
      <>
        <div className="crop-fields">
          <div className="field crop-fields__preset">
            <label htmlFor="crop-preset" className="field__label">比例或證件照尺寸</label>
            <select id="crop-preset" className="field__input" value={preset} onChange={(event) => {
              const next = event.target.value as CropPresetId;
              const nextRatio = presetRatio(next, size);
              setPreset(next);
              if (nextRatio) setBox(reshapeBox(box, nextRatio, size));
            }}>
              {CROP_PRESETS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </div>
          <NumberField id="crop-width" label="寬（px）" value={width} min={Math.ceil(minWidth(size, ratio))}
            max={Math.floor(ratio ? Math.min(roomX, roomY * ratio) : roomX)}
            onChange={(next) => resizeTo(next, ratio ? next / ratio : box.height)} />
          <NumberField id="crop-height" label="高（px）" value={height} min={Math.ceil(minHeight(size, ratio))}
            max={Math.floor(ratio ? Math.min(roomY, roomX / ratio) : roomY)}
            onChange={(next) => resizeTo(ratio ? next * ratio : box.width, next)} />
          <NumberField id="crop-x" label="左邊距離（px）" value={x} min={0} max={size.width - width}
            onChange={(next) => setBox(moveBox(box, next, box.y, size))} />
          <NumberField id="crop-y" label="上方距離（px）" value={y} min={0} max={size.height - height}
            onChange={(next) => setBox(moveBox(box, box.x, next, size))} />
        </div>
        <div className="crop-notes">
          {output && <p>輸出固定為 {output.width} × {output.height} px（300 dpi）。各單位的規定不同，送件前請再確認。</p>}
          {output && width < output.width && (
            <p className="crop-notes__warn">選取的範圍比輸出小，放大後會模糊。請選大一點，或換解析度較高的照片。</p>
          )}
          {changed && <p>這裡顯示原圖；旋轉與翻轉會在裁切後套用。</p>}
        </div>
        {sameSizeCount > 0 && (
          <label className="checkbox-row">
            <input type="checkbox" checked={toSameSize} onChange={(event) => setToSameSize(event.target.checked)} />
            <span>也套用到另外 {sameSizeCount} 張相同尺寸的圖片</span>
          </label>
        )}
      </>
    );
  }
}
