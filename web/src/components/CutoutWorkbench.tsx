import { useState } from 'react';
import { RETOUCH_MAX_BYTES } from '../lib/retouch-canvas';
import { saveFile, type Deliver } from '../lib/save-file';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { moveRadio } from './ModeSwitch';
import { useCutout, type CutoutBrush } from './useCutout';

const BRUSHES: ReadonlyArray<{ id: CutoutBrush; label: string }> = [
  { id: 'view', label: '檢視' }, { id: 'erase', label: '擦掉背景' }, { id: 'restore', label: '補回主體' },
];

export default function CutoutWorkbench() {
  const [compare, setCompare] = useState(false);
  const {
    canvas, photo, running, busy, error, ready, brush, radius, canUndo, locked,
    load, cutout, cancel, undo, setBrush, setRadius, setBusy, setError, brushHandlers,
  } = useCutout({ auto: true, original: compare, background: null, onOpen: () => setCompare(false) });

  function exportPng(deliver: Deliver) {
    const { name } = photo!;
    setBusy('正在產生 PNG…');
    canvas.current!.toBlob((blob) => {
      setBusy('');
      if (!blob) return setError('無法輸出 PNG，請重試');
      deliver(new File([blob], `${name.replace(/\.[^.]+$/, '')}-cutout.png`, { type: blob.type }));
    });
  }

  return <>
    <section className="hero">
      <h1 className="hero__title">圖片去背</h1>
      <p className="hero__desc">選好照片就會自動去掉背景，可以用筆刷修正邊緣，再下載透明背景的 PNG。檔案不會離開你的裝置。</p>
    </section>
    <FilePicker what="圖片" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" formats="JPEG、PNG、WebP"
      limits="最大 20 MB，輸出最長邊 2,048 px；第一次使用會先下載約 20 MB 的工具" maxBytes={RETOUCH_MAX_BYTES}
      disabled={locked} current={photo?.name} onFiles={([file]) => void load(file)} />
    <section className="panel cutout-panel" aria-label="去背結果" hidden={!photo}>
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
      <canvas ref={canvas} className="cutout-canvas" hidden={!photo} aria-label="去背預覽"
        data-editing={brush !== 'view' && !compare} {...brushHandlers} />
    </section>
    {photo || busy ? (
      <ActionBar error={error} status={busy || (photo && `${photo.width} × ${photo.height} px`)}>
        {photo && !ready && !running && <button type="button" className="btn btn--primary" disabled={locked} onClick={() => cutout(photo)}>開始去背</button>}
        {running && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
        {ready && <ContinueButton disabled={locked} onUse={exportPng} />}
        {ready && <button type="button" className="btn btn--primary" disabled={locked} onClick={() => exportPng(saveFile)}>下載 PNG</button>}
      </ActionBar>
    ) : error && <p role="alert" className="alert alert--error">{error}</p>}
  </>;
}
