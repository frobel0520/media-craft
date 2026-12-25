import { useRef, useState } from 'react';
import {
  CROP_PRESETS, fromSelection, getCropPreset, initialPreset, isWholeImage, largestBox, minHeight, minWidth, moveBox,
  presetRatio, reshapeBox, roundBox, toSelection, type Box, type Size,
} from '../lib/crop-box';
import { useDrawableUrl } from '../lib/drawable-url';
import { angleLabel, coverZoom, findTilt, MAX_ANGLE, straightenedSize, TILT_SIDE } from '../lib/straighten';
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
  const picture = useRef<HTMLImageElement>(null);
  /** 原圖的大小；裁切範圍量的是轉正之後的大小。 */
  const [source, setSource] = useState<Size | null>(null);
  const [angle, setAngle] = useState(task.crop?.angle ?? 0);
  const [turning, setTurning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const image = source && straightenedSize(source, angle);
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
    setSource(size);
    setBox(task.crop ? fromSelection(task.crop, straightenedSize(size, angle))
      : ratio ? largestBox(ratio, size) : { x: 0, y: 0, ...size });
  }

  function turn(next: number, from: Size) {
    const size = straightenedSize(from, next);
    const ratio = presetRatio(preset, size);
    // 範圍跟著畫面走，看起來留在同一個地方。
    const kept = fromSelection(toSelection(box, straightenedSize(from, angle), preset), size);
    setAngle(next);
    setBox(ratio ? reshapeBox(kept, ratio, size) : kept);
    setNote(null);
  }

  function level(from: Size) {
    const scale = Math.min(1, TILT_SIDE / Math.max(from.width, from.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(3, Math.round(from.width * scale));
    canvas.height = Math.max(3, Math.round(from.height * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || !picture.current) return;
    ctx.drawImage(picture.current, 0, 0, canvas.width, canvas.height);
    const found = findTilt(ctx.getImageData(0, 0, canvas.width, canvas.height));
    if (found !== null) turn(found, from);
    setNote(found === null ? '找不到明顯的水平或垂直線條，請拖曳滑桿調整。'
      : found === 0 ? '看起來沒有歪。' : `已轉成${angleLabel(found)}，可以再微調。`);
  }

  return (
    <Modal title="裁切與轉正" subtitle={task.file.name} closeLabel="關閉裁切視窗" onClose={onClose} keepOpen>
      {problem && <p className="alert alert--error" role="alert">{problem}</p>}
      {url && !problem && (
        <div className="crop-stage">
          <div className="crop-stage__image">
            <div className="crop-stage__turn">
              <img ref={picture} src={url} alt={task.file.name} draggable={false} onError={() => setFailed(true)}
                style={source && angle ? { transform: `rotate(${angle}deg) scale(${coverZoom(source, angle)})` } : undefined}
                onLoad={({ currentTarget: img }) => start({ width: img.naturalWidth, height: img.naturalHeight })} />
            </div>
            {turning && <div className="crop-grid" aria-hidden="true" />}
            {image && renderBox(image)}
          </div>
        </div>
      )}
      {!url && !problem && <p role="status">正在讀取圖片…</p>}
      {source && renderAngle(source)}
      {image && renderFields(image)}
      <footer className="modal__foot">
        {task.crop && <button type="button" className="btn btn--ghost" onClick={() => onApply(null, toSameSize)}>恢復原圖</button>}
        <button type="button" className="btn btn--secondary" onClick={onClose}>取消</button>
        {image && <button type="button" className="btn btn--primary" onClick={() => {
          const rounded = roundBox(box, image);
          onApply(!angle && isWholeImage(rounded, image, preset) ? null : toSelection(rounded, image, preset, angle), toSameSize);
        }}>套用</button>}
      </footer>
    </Modal>
  );

  function renderBox(size: Size) {
    const ratio = presetRatio(preset, size);
    return (
      <>
        <div className="crop-shade" aria-hidden="true"><div style={boxStyle(box, size)} /></div>
        <AdjustableBox className={`crop-box ${turning ? '' : 'crop-box--thirds'}`} label="裁切範圍，可用方向鍵移動" box={box} image={size} ratio={ratio}
          handles={ratio ? CORNERS : [...EDGES, ...CORNERS]} onChange={setBox} />
      </>
    );
  }

  function renderAngle(from: Size) {
    return (
      <div className="crop-angle">
        <label className="field">
          <span className="field__label">轉正：{angleLabel(angle)}</span>
          <input type="range" min={-MAX_ANGLE} max={MAX_ANGLE} step={0.1} value={angle}
            onPointerDown={() => setTurning(true)} onPointerUp={() => setTurning(false)} onPointerCancel={() => setTurning(false)}
            onKeyDown={() => setTurning(true)} onBlur={() => setTurning(false)}
            onChange={(event) => turn(event.currentTarget.valueAsNumber, from)} />
        </label>
        <NumberField id="crop-angle" label="角度（度）" value={angle} min={-MAX_ANGLE} max={MAX_ANGLE} decimals={1}
          onChange={(next) => turn(next, from)} />
        <button type="button" className="btn btn--secondary" onClick={() => level(from)}>自動找角度</button>
        {angle !== 0 && <button type="button" className="btn btn--ghost" onClick={() => turn(0, from)}>不轉</button>}
        {note && <p className="field__hint" role="status">{note}</p>}
      </div>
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
          {angle !== 0 && <p>轉正後四個角會空出來，所以自動切掉邊緣，剩下 {size.width} × {size.height} px。</p>}
          {changed && <p>這裡顯示原圖；整批設定的旋轉與翻轉會在裁切後套用。</p>}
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
