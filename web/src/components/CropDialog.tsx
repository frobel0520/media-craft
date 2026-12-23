import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import {
  CROP_PRESETS, fromSelection, getCropPreset, initialPreset, isWholeImage, largestBox, minHeight, minWidth, moveBox,
  presetRatio, reshapeBox, resizeBox, roundBox, toSelection, type Box, type Handle, type Size,
} from '../lib/crop-box';
import { useDrawableUrl } from '../lib/drawable-url';
import type { CropPresetId, CropSelection, ImageTask, ProcessOptions } from '../types';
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

const CORNERS: readonly Handle[] = [{ dx: -1, dy: -1 }, { dx: 1, dy: -1 }, { dx: -1, dy: 1 }, { dx: 1, dy: 1 }];
const EDGES: readonly Handle[] = [{ dx: 0, dy: -1 }, { dx: 1, dy: 0 }, { dx: 0, dy: 1 }, { dx: -1, dy: 0 }];

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

/** 拖曳開始時的狀態；移動量一律從起點算，途中的誤差不會累積。 */
interface Drag {
  handle: Handle | null;
  from: Box;
  startX: number;
  startY: number;
}

const percent = (value: number, total: number) => `${(value / total) * 100}%`;

function cursorFor({ dx, dy }: Handle): string {
  if (!dx) return 'ns-resize';
  if (!dy) return 'ew-resize';
  return dx === dy ? 'nwse-resize' : 'nesw-resize';
}

export function CropDialog({ task, options, sameSizeCount, onApply, onClose }: CropDialogProps) {
  const { url, error } = useDrawableUrl(task.file, task.previewUrl);
  const [failed, setFailed] = useState(false);
  const [image, setImage] = useState<Size | null>(null);
  const [preset, setPreset] = useState<CropPresetId>(() => initialPreset(task.crop, options.cropRatio));
  const [box, setBox] = useState<Box>({ x: 0, y: 0, width: 1, height: 1 });
  const [toSameSize, setToSameSize] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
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
          <div className="crop-stage__image" ref={stage}>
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
    const place: CSSProperties = {
      left: percent(box.x, size.width),
      top: percent(box.y, size.height),
      width: percent(box.width, size.width),
      height: percent(box.height, size.height),
    };

    const begin = (event: PointerEvent, handle: Handle | null) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { handle, from: box, startX: event.clientX, startY: event.clientY };
    };
    const follow = (event: PointerEvent) => {
      if (!drag.current) return;
      const { handle, from, startX, startY } = drag.current;
      const shown = stage.current!.getBoundingClientRect();
      const moveX = ((event.clientX - startX) / shown.width) * size.width;
      const moveY = ((event.clientY - startY) / shown.height) * size.height;
      if (!handle) {
        setBox(moveBox(from, from.x + moveX, from.y + moveY, size));
        return;
      }
      const cornerX = handle.dx < 0 ? from.x : from.x + from.width;
      const cornerY = handle.dy < 0 ? from.y : from.y + from.height;
      setBox(resizeBox(from, handle, cornerX + moveX, cornerY + moveY, size, ratio));
    };
    const end = () => { drag.current = null; };
    const nudge = (event: KeyboardEvent) => {
      const arrow = ARROWS[event.key];
      if (!arrow) return;
      event.preventDefault();
      const step = Math.max(1, Math.round(Math.max(size.width, size.height) * (event.shiftKey ? 0.1 : 0.01)));
      setBox(moveBox(box, box.x + arrow[0] * step, box.y + arrow[1] * step, size));
    };

    return (
      <>
        <div className="crop-shade" aria-hidden="true"><div style={place} /></div>
        <div className="crop-box" style={place} role="group" tabIndex={0} aria-label="裁切範圍，可用方向鍵移動"
          onPointerDown={(event) => begin(event, null)} onPointerMove={follow} onPointerUp={end} onPointerCancel={end}
          onKeyDown={nudge}>
          {(ratio ? CORNERS : [...EDGES, ...CORNERS]).map((handle) => (
            <span key={`${handle.dx}${handle.dy}`} className="crop-handle" aria-hidden="true"
              style={{ left: `${(handle.dx + 1) * 50}%`, top: `${(handle.dy + 1) * 50}%`, cursor: cursorFor(handle) }}
              onPointerDown={(event) => begin(event, handle)} />
          ))}
        </div>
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
