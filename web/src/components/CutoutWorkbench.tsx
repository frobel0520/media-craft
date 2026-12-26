import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { blurBackdrop, blurGrid, placedBox, placementOf, placeOn, subjectBounds, type Placement } from '../lib/backdrop';
import { editedName } from '../lib/edited-name';
import { errorMessage } from '../lib/error-message';
import { matchesAccept, PHOTO_ACCEPT, PHOTO_FORMATS, sortFiles } from '../lib/file-accept';
import { PHOTO_LIMITS, PHOTO_MAX_BYTES } from '../lib/photo-limits';
import { decodeRetouchImage, RETOUCH_MAX_SIDE } from '../lib/retouch-canvas';
import { saveFile, type Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { AdjustableBox, CORNERS } from './AdjustableBox';
import { ColorField } from './ColorField';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Hero } from './Hero';
import { moveRadio } from './ModeSwitch';
import { useEntryMode } from './ToolPane';
import { drawCutout, useCutout, type CutoutBrush, type CutoutPhoto } from './useCutout';

const ACCEPT = 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp';
const FORMATS = 'JPEG、PNG、WebP';

const BRUSHES: ReadonlyArray<{ id: CutoutBrush; label: string }> = [
  { id: 'view', label: '檢視' }, { id: 'erase', label: '擦掉背景' }, { id: 'restore', label: '補回主體' },
];

const BACKDROPS = [
  { id: 'none', label: '透明' },
  { id: 'color', label: '單一顏色' },
  { id: 'photo', label: '自己的照片' },
  { id: 'blur', label: '原本的背景，變模糊' },
] as const;
type Backdrop = (typeof BACKDROPS)[number]['id'];

interface Scenery {
  name: string;
  canvas: HTMLCanvasElement;
}

function drawnCanvas(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('瀏覽器無法處理圖片，請重新整理頁面後再試');
  ctx.imageSmoothingQuality = 'high';
  draw(ctx);
  return canvas;
}

function blurredBackdrop(photo: CutoutPhoto, level: number) {
  const { width, height, radius } = blurGrid(photo, level);
  return drawnCanvas(width, height, (ctx) => {
    ctx.drawImage(photo.source.canvas, 0, 0, width, height);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(photo.mask.canvas, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height);
    blurBackdrop(pixels, radius);
    ctx.putImageData(pixels, 0, 0);
  });
}

export default function CutoutWorkbench() {
  const scene = useRef<HTMLCanvasElement>(null);
  const sceneryInput = useRef<HTMLInputElement>(null);
  const [compare, setCompare] = useState(false);
  const [backdrop, setBackdrop] = useState<Backdrop>('none');
  const [color, setColor] = useState('#ffffff');
  const [level, setLevel] = useState(40);
  const [blurred, setBlurred] = useState<HTMLCanvasElement | null>(null);
  const [scenery, setScenery] = useState<Scenery | null>(null);
  const [sceneryError, setSceneryError] = useState('');
  const [moved, setMoved] = useState<Placement | null>(null);
  const background = { none: null, color, photo: null, blur: blurred }[backdrop];
  const {
    canvas, photo, running, busy, error, ready, brush, radius, canUndo, revision, locked,
    load, cutout, cancel, undo, setBrush, setRadius, setBusy, setError, brushHandlers,
  } = useCutout({
    auto: true, original: compare, background,
    onOpen: () => { setCompare(false); setMoved(null); },
  });
  useEntryMode(BACKDROPS, !!busy, setBackdrop);

  /** 換成自己的照片時，要放上去的主體與它的範圍。 */
  const subject = useMemo(() => {
    if (!photo || !ready || backdrop !== 'photo') return null;
    const { width, height, mask } = photo;
    return { canvas: drawnCanvas(width, height, (ctx) => drawCutout(ctx, photo, null)), bounds: subjectBounds(mask.getImageData(0, 0, width, height)) };
  }, [photo, ready, revision, backdrop]);
  const placement = photo && scenery ? moved ?? placeOn(photo, scenery.canvas) : null;
  const placing = !!subject && !!placement && brush === 'view' && !compare;

  function drawScene(ctx: CanvasRenderingContext2D) {
    const { x, y, scale } = placement!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(scenery!.canvas, 0, 0);
    ctx.drawImage(subject!.canvas, x, y, photo!.width * scale, photo!.height * scale);
  }

  // 筆刷改過邊緣後，背景的範圍也變了，要重新模糊。
  useLayoutEffect(() => {
    setBlurred(photo && ready && backdrop === 'blur' ? blurredBackdrop(photo, level) : null);
  }, [photo, ready, revision, backdrop, level]);

  useLayoutEffect(() => {
    const target = scene.current;
    const ctx = target?.getContext('2d');
    if (!placing || !target || !ctx) return;
    const { width, height } = scenery!.canvas;
    if (target.width !== width) target.width = width;
    if (target.height !== height) target.height = height;
    drawScene(ctx);
  }, [placing, scenery, subject, moved]);

  async function chooseScenery(files: File[]) {
    const { accepted: [file], notice } = sortFiles(files, {
      accepts: (candidate) => matchesAccept(candidate, ACCEPT), formats: FORMATS, multiple: false, maxBytes: PHOTO_MAX_BYTES,
    });
    setSceneryError(notice);
    if (!file) return;
    setBusy('正在讀取背景照片…');
    try {
      const bitmap = await decodeRetouchImage(file);
      try {
        const scale = Math.min(1, RETOUCH_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        setScenery({
          name: file.name,
          canvas: drawnCanvas(width, height, (ctx) => {
            // 背景照片若有透明的地方，存成 JPEG 會變成黑色。
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(bitmap, 0, 0, width, height);
          }),
        });
        setMoved(null);
      } finally {
        bitmap.close();
      }
    } catch (failure) {
      setSceneryError(`${file.name}：${errorMessage(failure, '無法讀取圖片')}`);
    } finally {
      setBusy('');
    }
  }

  const missing = backdrop === 'photo' && !scenery;
  const output = backdrop === 'photo' && scenery ? scenery.canvas : photo;
  const [type, format, suffix] = backdrop === 'none' ? ['image/png', 'PNG', 'cutout'] : ['image/jpeg', 'JPEG', 'background'];

  /** 重新合成一次，不拿畫面上的：畫面可能正在顯示原圖或修正邊緣。 */
  function exportImage(deliver: Deliver) {
    setBusy(`正在產生 ${format}…`);
    drawnCanvas(output!.width, output!.height, (ctx) => (subject ? drawScene(ctx) : drawCutout(ctx, photo!, background))).toBlob((blob) => {
      setBusy('');
      if (!blob) return setError(`無法輸出 ${format}，請重試`);
      deliver(new File([blob], editedName(photo!.name, blob.type, suffix), { type: blob.type }));
    }, type, 0.95);
  }

  return <>
    <Hero tool="cutout" mode={backdrop}>選好照片就會自動去掉背景。可以存成透明 PNG，也能換成單一顏色、自己的照片，或把原本的背景變模糊。</Hero>
    <FilePicker what="圖片" accept={PHOTO_ACCEPT} formats={PHOTO_FORMATS}
      limits={`${PHOTO_LIMITS}；輸出最長邊 2,048 px。第一次使用會先下載約 20 MB 的工具`} maxBytes={PHOTO_MAX_BYTES}
      disabled={locked} current={photo?.name} onFiles={([file]) => void load(file)} />
    <section className="panel cutout-panel" aria-label="去背結果" hidden={!photo}>
      <div className="field-grid">
        <label className="field">
          <span className="field__label">背景</span>
          <select className="field__input" value={backdrop} disabled={locked && !running} onChange={(event) => setBackdrop(event.currentTarget.value as Backdrop)}>
            {BACKDROPS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        {backdrop === 'color' && <ColorField id="cutout-color" label="背景顏色" value={color} onChange={setColor} />}
        {backdrop === 'blur' && (
          <label className="field">
            <span className="field__label">模糊程度：{level}%</span>
            <input type="range" min={5} max={100} step={5} value={level} disabled={locked && !running} onChange={(event) => setLevel(event.target.valueAsNumber)} />
          </label>
        )}
        {backdrop === 'photo' && (
          <div className="field">
            <span className="field__label">背景照片</span>
            <input ref={sceneryInput} type="file" hidden accept={ACCEPT} aria-label="背景照片檔案" onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void chooseScenery(files);
            }} />
            <button type="button" className="btn btn--secondary" disabled={locked} onClick={() => sceneryInput.current?.click()}>
              {scenery ? '更換' : '選取'}背景照片
            </button>
            {scenery && <p className="field__hint">{scenery.name}</p>}
          </div>
        )}
      </div>
      {backdrop === 'photo' && sceneryError && <p role="alert" className="alert alert--error">{sceneryError}</p>}
      {ready && photo && <>
        <div className="transform-toolbar">
          <div className="transform-toolbar" role="radiogroup" aria-label="修正邊緣" onKeyDown={moveRadio}>
            {BRUSHES.map(({ id, label }) => (
              <button key={id} type="button" role="radio" aria-checked={brush === id} tabIndex={brush === id ? 0 : -1} disabled={locked || compare}
                className={`btn btn--secondary ${brush === id ? 'btn--active' : ''}`} onClick={() => setBrush(id)}>{label}</button>
            ))}
          </div>
          <button type="button" className="btn btn--secondary" disabled={locked || compare || !canUndo} onClick={undo}>復原</button>
          <button type="button" className="btn btn--secondary" disabled={locked} aria-pressed={compare}
            onClick={() => setCompare(!compare)}>{compare ? '回到去背結果' : '顯示原圖'}</button>
        </div>
        {brush !== 'view' && !compare && <label className="field cutout-brush">
          <span className="field__label">筆刷大小：{radius * 2} px</span>
          <input type="range" min="1" max="100" disabled={locked} value={radius} onChange={e => setRadius(e.target.valueAsNumber)} />
        </label>}
      </>}
      <canvas ref={canvas} className="cutout-canvas" hidden={!photo || placing} aria-label="去背預覽"
        data-editing={brush !== 'view' && !compare} {...brushHandlers} />
      {placing && <>
        <div className="crop-stage cutout-stage">
          <div className="crop-stage__image">
            <canvas ref={scene} aria-label="換好背景的照片" />
            {subject.bounds && (
              <AdjustableBox className="crop-box" label="主體的位置，可用方向鍵移動" box={placedBox(subject.bounds, placement)} image={scenery!.canvas}
                ratio={subject.bounds.width / subject.bounds.height} handles={CORNERS} onChange={(box) => setMoved(placementOf(box, subject.bounds!))} />
            )}
          </div>
        </div>
        <p className="field__hint">拖曳主體可以移動位置，拉四個角調整大小。</p>
      </>}
    </section>
    {photo || busy ? (
      <ActionBar error={error} status={busy || (missing ? '請選取背景照片' : output && `${output.width} × ${output.height} px`)}>
        {photo && !ready && !running && <button type="button" className="btn btn--primary" disabled={locked} onClick={() => void cutout(photo)}>開始去背</button>}
        {running && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
        {ready && <ContinueButton disabled={locked || missing} onUse={exportImage} />}
        {ready && <button type="button" className="btn btn--primary" disabled={locked || missing} onClick={() => exportImage(saveFile)}>下載 {format}</button>}
      </ActionBar>
    ) : error && <p role="alert" className="alert alert--error">{error}</p>}
  </>;
}
