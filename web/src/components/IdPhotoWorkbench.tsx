import { useLayoutEffect, useRef, useState } from 'react';
import { largestBox, reshapeBox, type Box } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { cmToPx, drawSheet, headOval, ID_SIZES, layoutSheet, MAX_CM, MIN_CM, PRINT_DPI, setJpegDpi, type IdSizeId } from '../lib/id-photo';
import { RETOUCH_MAX_BYTES } from '../lib/retouch-canvas';
import { saveFile, type Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { AdjustableBox, boxStyle, CORNERS } from './AdjustableBox';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { moveRadio } from './ModeSwitch';
import { NumberField } from './NumberField';
import { useCutout, type CutoutBrush } from './useCutout';

type Background = 'keep' | 'white' | 'blue' | 'custom';

const BACKGROUNDS: ReadonlyArray<{ id: Background; label: string }> = [
  { id: 'keep', label: '保留原背景' },
  { id: 'white', label: '換成白色' },
  { id: 'blue', label: '換成淺藍色' },
  { id: 'custom', label: '換成自訂顏色' },
];
const COLORS: Partial<Record<Background, string>> = { white: '#ffffff', blue: '#a9cdf0' };

const TOOLS: ReadonlyArray<{ id: CutoutBrush; label: string }> = [
  { id: 'view', label: '調整範圍' }, { id: 'erase', label: '擦掉背景' }, { id: 'restore', label: '補回主體' },
];

const PREVIEW_SCALE = 0.5;

/** 裁成證件照尺寸、換底色，並排滿一張 4 × 6 吋。 */
export default function IdPhotoWorkbench() {
  const preview = useRef<HTMLCanvasElement>(null);
  const [sizeId, setSizeId] = useState<IdSizeId>('2in');
  const [custom, setCustom] = useState({ width: 3, height: 4 });
  const [background, setBackground] = useState<Background>('keep');
  const [color, setColor] = useState('#d93025');
  const [box, setBox] = useState<Box | null>(null);
  /** 使用者自己拖出來的範圍。換尺寸時都從這裡算，連續換幾次才不會越縮越小。 */
  const chosen = useRef<Box | null>(null);

  const preset = ID_SIZES.find(({ id }) => id === sizeId)!;
  const size = sizeId === 'custom' ? { ...preset, ...custom } : preset;
  const output = { width: cmToPx(size.width), height: cmToPx(size.height) };
  const ratio = output.width / output.height;
  const sheet = layoutSheet(output);
  const keep = background === 'keep';

  const {
    canvas, photo, running, busy, error, ready, brush, radius, canUndo, revision, locked,
    load, cutout, cancel, undo, setBrush, setRadius, setBusy, setError, brushHandlers,
  } = useCutout({
    auto: !keep, original: keep, background: COLORS[background] ?? color,
    onOpen: (opened) => {
      chosen.current = null;
      setBox(largestBox(ratio, opened));
    },
  });
  const oval = headOval(size);
  const waiting = !keep && !ready;
  const adjusting = keep || brush === 'view';

  /** 畫面上的畫布已經換好底色，直接從那裡裁。 */
  function drawPortrait(area: Box) {
    const portrait = document.createElement('canvas');
    portrait.width = output.width;
    portrait.height = output.height;
    const ctx = portrait.getContext('2d');
    if (!ctx) throw new Error('瀏覽器無法處理圖片，請重新整理頁面後再試');
    // 去背過的照片已經墊好底色；原圖若有透明的地方，JPEG 會變成黑色。
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, output.width, output.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas.current!, area.x, area.y, area.width, area.height, 0, 0, output.width, output.height);
    return portrait;
  }

  useLayoutEffect(() => {
    const target = preview.current;
    const ctx = target?.getContext('2d');
    if (!photo || !box || !target || !ctx) return;
    target.width = Math.round(sheet.width * PREVIEW_SCALE);
    target.height = Math.round(sheet.height * PREVIEW_SCALE);
    ctx.imageSmoothingQuality = 'high';
    drawSheet(ctx, drawPortrait(box), sheet, PREVIEW_SCALE);
  }, [photo, box, output.width, output.height, keep, background, color, ready, revision]);

  function resize(id: IdSizeId, cm = custom) {
    setSizeId(id);
    setCustom(cm);
    const next = id === 'custom' ? cm : ID_SIZES.find((item) => item.id === id)!;
    const shape = cmToPx(next.width) / cmToPx(next.height);
    if (photo) setBox(chosen.current ? reshapeBox(chosen.current, shape, photo) : largestBox(shape, photo));
  }

  function changeBackground(next: Background) {
    setBackground(next);
    if (next === 'keep') {
      if (running) cancel();
      setError('');
    } else if (photo && !ready && !running) void cutout(photo);
  }

  async function exportPhoto(kind: 'single' | 'sheet', deliver: Deliver) {
    if (!photo || !box) return;
    setBusy('正在產生照片…');
    setError('');
    try {
      let result = drawPortrait(box);
      if (kind === 'sheet') {
        const paper = document.createElement('canvas');
        paper.width = sheet.width;
        paper.height = sheet.height;
        drawSheet(paper.getContext('2d')!, result, sheet);
        result = paper;
      }
      const blob = await new Promise<Blob | null>((resolve) => result.toBlob(resolve, 'image/jpeg', 0.95));
      if (!blob) throw new Error('無法輸出照片，請重試');
      const jpeg = setJpegDpi(new Uint8Array(await blob.arrayBuffer()), PRINT_DPI);
      deliver(new File([jpeg], `${photo.name.replace(/\.[^.]+$/, '')}-${kind === 'sheet' ? '4x6' : 'id'}.jpg`, { type: 'image/jpeg' }));
    } catch (failure) {
      setError(errorMessage(failure, '無法輸出照片，請重試'));
    } finally {
      setBusy('');
    }
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">證件照</h1>
        <p className="hero__desc">裁成 1 吋、2 吋或其他尺寸，需要時換底色，再排滿一張 4 × 6 吋拿去沖印。檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="照片" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" formats="JPEG、PNG、WebP"
        limits="最大 20 MB；第一次換底色會先下載約 20 MB 的工具" maxBytes={RETOUCH_MAX_BYTES}
        disabled={locked} current={photo?.name} onFiles={([file]) => void load(file)} />
      <section className="panel id-photo" aria-label="證件照設定" hidden={!photo}>
        <div className="field-grid">
          <label className="field">
            <span className="field__label">尺寸</span>
            <select className="field__input" value={sizeId} disabled={locked} onChange={(event) => resize(event.currentTarget.value as IdSizeId)}>
              {ID_SIZES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {sizeId === 'custom' && (
            <>
              <NumberField id="id-photo-width" label="寬（公分）" value={custom.width} min={MIN_CM} max={MAX_CM} decimals={1}
                onChange={(width) => resize('custom', { ...custom, width })} />
              <NumberField id="id-photo-height" label="高（公分）" value={custom.height} min={MIN_CM} max={MAX_CM} decimals={1}
                onChange={(height) => resize('custom', { ...custom, height })} />
            </>
          )}
          <label className="field">
            <span className="field__label">底色</span>
            <select className="field__input" value={background} disabled={!!busy && !running} onChange={(event) => changeBackground(event.currentTarget.value as Background)}>
              {BACKGROUNDS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {background === 'custom' && <ColorField id="id-photo-color" label="顏色" value={color} onChange={setColor} />}
        </div>
        <p className={keep ? 'field__hint' : 'alert alert--note'}>
          {keep ? '護照、身分證與簽證請站在白牆前拍，並保留原背景。'
            : '護照、身分證與美國簽證不收修過或合成的照片，換過底色可能被退件。履歷、學生證等用途請先看收件單位的規定。'}
        </p>
        <div className="id-photo__columns">
          <div>
            {ready && !keep && (
              <div className="transform-toolbar">
                <div className="transform-toolbar" role="radiogroup" aria-label="操作" onKeyDown={moveRadio}>
                  {TOOLS.map(({ id, label }) => (
                    <button key={id} type="button" role="radio" aria-checked={brush === id} tabIndex={brush === id ? 0 : -1} disabled={locked}
                      className={`btn btn--secondary btn--compact ${brush === id ? 'btn--active' : ''}`} onClick={() => setBrush(id)}>{label}</button>
                  ))}
                </div>
                <button type="button" className="btn btn--secondary btn--compact" disabled={locked || !canUndo} onClick={undo}>復原</button>
              </div>
            )}
            {!adjusting && (
              <label className="field cutout-brush">
                <span className="field__label">筆刷大小：{radius * 2} px</span>
                <input type="range" min="1" max="100" disabled={locked} value={radius} onChange={(event) => setRadius(event.target.valueAsNumber)} />
              </label>
            )}
            <div className="crop-stage id-photo__stage">
              <div className="crop-stage__image">
                <canvas ref={canvas} aria-label="照片" data-editing={!adjusting} {...brushHandlers} />
                {photo && box && (
                  <>
                    <div className="crop-shade" aria-hidden="true"><div style={boxStyle(box, photo)} /></div>
                    <div className="id-photo__guide" aria-hidden="true" style={boxStyle(box, photo)}>
                      <span style={{ top: `${oval.top * 100}%`, height: `${oval.height * 100}%` }} />
                    </div>
                    {adjusting && <AdjustableBox className="crop-box" label="照片範圍，可用方向鍵移動" box={box} image={photo} ratio={ratio} handles={CORNERS}
                      onChange={(next) => { chosen.current = next; setBox(next); }} />}
                  </>
                )}
              </div>
            </div>
            <div className="crop-notes">
              <p>拖曳方框，讓頭頂到下巴對齊橢圓{size.head ? `（規定 ${size.head.min}–${size.head.max} 公分）` : ''}。</p>
              {box && box.width < output.width * 0.9 && <p className="crop-notes__warn">選取的範圍太小，印出來會模糊。請選大一點，或換解析度較高的照片。</p>}
            </div>
          </div>
          <figure className="id-photo__sheet">
            <canvas ref={preview} role="img" aria-label={`4 × 6 吋排版預覽，共 ${sheet.spots.length} 張`} />
            <figcaption className="field__hint">4 × 6 吋可排 {sheet.spots.length} 張，灰線是裁切線。沖印時請選 4 × 6 吋，不要放大或縮放。</figcaption>
          </figure>
        </div>
      </section>
      {photo || busy ? (
        <ActionBar error={error} status={busy || `單張 ${output.width} × ${output.height} px，${PRINT_DPI} dpi`}>
          {running && <button type="button" className="btn btn--secondary" onClick={() => { cancel(); setBackground('keep'); }}>取消</button>}
          {photo && waiting && !running && <button type="button" className="btn btn--primary" disabled={locked} onClick={() => void cutout(photo)}>重新換底色</button>}
          {photo && !waiting && (
            <>
              <ContinueButton label="接著處理單張" disabled={locked} onUse={(deliver) => void exportPhoto('single', deliver)} />
              <button type="button" className="btn btn--secondary" disabled={locked} onClick={() => void exportPhoto('single', saveFile)}>下載單張 JPEG</button>
              <button type="button" className="btn btn--primary" disabled={locked} onClick={() => void exportPhoto('sheet', saveFile)}>下載 4 × 6 吋 JPEG</button>
            </>
          )}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
