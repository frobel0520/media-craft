import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { MODEL_SIDE, type CutoutResponse } from '../lib/cutout';
import { errorMessage } from '../lib/error-message';
import { brushPoint, dabMask, decodeRetouchImage, RETOUCH_MAX_BYTES, RETOUCH_MAX_SIDE } from '../lib/retouch-canvas';
import type { Point } from '../lib/retouch';
import { ActionBar } from './ActionBar';
import { FilePicker } from './FilePicker';
import { moveRadio } from './ModeSwitch';

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('瀏覽器無法處理圖片，請重新整理頁面後再試');
  return ctx;
}

type Photo = {
  source: CanvasRenderingContext2D;
  mask: CanvasRenderingContext2D;
  name: string;
};

/** 檢視時不畫東西，手機才能在圖片上捲動頁面。 */
const BRUSHES = [{ id: 'view', label: '檢視' }, { id: 'erase', label: '擦掉背景' }, { id: 'restore', label: '補回主體' }];

function render(target: HTMLCanvasElement, photo: Photo, original: boolean) {
  const ctx = target.getContext('2d')!;
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(photo.source.canvas, 0, 0);
  if (!original) {
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(photo.mask.canvas, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
  }
}

export default function CutoutWorkbench() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pending = useRef<{ worker: Worker; timer: number } | null>(null);
  const ticket = useRef(0);
  const stroke = useRef<{ id: number; last: Point } | null>(null);
  const history = useRef<ImageData[]>([]);
  const [photo, setPhoto] = useState<Photo>();
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [compare, setCompare] = useState(false);
  const [brush, setBrush] = useState('view');
  const [radius, setRadius] = useState(15);
  const [canUndo, setCanUndo] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const locked = !!busy || drawing;

  function stop() {
    if (!pending.current) return;
    clearTimeout(pending.current.timer);
    pending.current.worker.terminate();
    pending.current = null;
  }

  useEffect(() => () => {
    ticket.current++;
    stop();
  }, []);

  function resetEdits() {
    history.current = [];
    setCanUndo(false);
    setBrush('view');
    setCompare(false);
  }

  async function load(file: File) {
    const id = ++ticket.current;
    let opened: Photo | undefined;
    setBusy('正在讀取圖片…');
    setError('');
    try {
      const bitmap = await decodeRetouchImage(file);
      try {
        if (ticket.current !== id) return;
        const ratio = Math.min(1, RETOUCH_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * ratio));
        const height = Math.max(1, Math.round(bitmap.height * ratio));
        const source = surface(width, height);
        source.drawImage(bitmap, 0, 0, width, height);
        const next = { source, mask: surface(width, height), name: file.name };
        const target = canvas.current!;
        target.width = width;
        target.height = height;
        render(target, next, true);
        setPhoto(next);
        setReady(false);
        resetEdits();
        opened = next;
      } finally {
        bitmap.close();
      }
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取圖片'));
    } finally {
      if (ticket.current === id) setBusy('');
    }
    if (opened) cutout(opened);
  }

  function cutout(photo: Photo) {
    if (pending.current) return;
    setError('');
    setRunning(true);
    setBusy('正在去背…第一次使用要先下載工具，請稍候');
    function fail(message: string) {
      stop();
      setRunning(false);
      setBusy('');
      setError(message);
    }
    try {
      const small = surface(MODEL_SIDE, MODEL_SIDE);
      small.fillStyle = 'white';
      small.fillRect(0, 0, MODEL_SIDE, MODEL_SIDE);
      small.drawImage(photo.source.canvas, 0, 0, MODEL_SIDE, MODEL_SIDE);
      const input = small.getImageData(0, 0, MODEL_SIDE, MODEL_SIDE);
      const worker = new Worker(new URL('../workers/cutout.worker.ts', import.meta.url), { type: 'module' });
      pending.current = { worker, timer: window.setTimeout(() => fail('去背太久已停止，請重試'), 90000) };
      worker.onmessage = ({ data }: MessageEvent<CutoutResponse>) => {
        if (pending.current?.worker !== worker) return;
        if ('error' in data) return fail(data.error);
        stop();
        setRunning(false);
        const pixels = small.createImageData(MODEL_SIDE, MODEL_SIDE);
        for (let i = 0; i < data.alpha.length; i++) pixels.data[4 * i + 3] = data.alpha[i];
        small.putImageData(pixels, 0, 0);
        const { mask } = photo;
        mask.globalCompositeOperation = 'copy';
        mask.drawImage(small.canvas, 0, 0, mask.canvas.width, mask.canvas.height);
        mask.globalCompositeOperation = 'source-over';
        render(canvas.current!, photo, false);
        resetEdits();
        setReady(true);
        setBusy('');
      };
      worker.onerror = worker.onmessageerror = () => {
        if (pending.current?.worker === worker) fail('無法去背，請重試；第一次使用需要網路');
      };
      worker.postMessage(input.data, [input.data.buffer]);
    } catch {
      fail('無法去背，請重新整理頁面後再試');
    }
  }

  function paint(event: PointerEvent<HTMLCanvasElement>) {
    if (!photo || !ready || busy || compare || brush === 'view') return;
    const target = event.currentTarget;
    const at = brushPoint(target, { x: event.clientX, y: event.clientY });
    if (event.type === 'pointerdown' && !stroke.current && event.button === 0) {
      target.setPointerCapture(event.pointerId);
      stroke.current = { id: event.pointerId, last: at };
      const before = photo.mask.getImageData(0, 0, target.width, target.height);
      const limit = Math.min(10, Math.floor(48 * 1024 * 1024 / before.data.byteLength));
      if (history.current.length >= limit) history.current.shift();
      history.current.push(before);
      setDrawing(true);
      setCanUndo(true);
    }
    if (stroke.current?.id !== event.pointerId) return;
    photo.mask.globalCompositeOperation = brush === 'restore' ? 'source-over' : 'destination-out';
    dabMask(photo.mask, stroke.current.last, at, radius);
    stroke.current.last = at;
    render(target, photo, false);
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    if (stroke.current?.id !== event.pointerId) return;
    stroke.current = null;
    setDrawing(false);
  }

  function undo() {
    const previous = history.current.pop();
    if (!photo || !previous) return;
    photo.mask.putImageData(previous, 0, 0);
    render(canvas.current!, photo, false);
    setCanUndo(history.current.length > 0);
  }

  function downloadPng() {
    const id = ticket.current;
    setBusy('正在產生 PNG…');
    canvas.current!.toBlob(blob => {
      if (ticket.current !== id) return;
      setBusy('');
      if (!blob) return setError('無法輸出 PNG，請重試');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${photo!.name.replace(/\.[^.]+$/, '')}-cutout.png`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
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
          <button type="button" className="btn btn--secondary" disabled={locked} aria-pressed={compare} onClick={() => {
            render(canvas.current!, photo, !compare);
            setCompare(!compare);
          }}>{compare ? '回到去背結果' : '顯示原圖'}</button>
        </div>
        {brush !== 'view' && !compare && <label className="field cutout-brush">
          <span className="field__label">筆刷大小：{radius * 2} px</span>
          <input type="range" min="1" max="100" disabled={locked} value={radius} onChange={e => setRadius(e.target.valueAsNumber)} />
        </label>}
      </>}
      <canvas ref={canvas} className="cutout-canvas" hidden={!photo} aria-label="去背預覽"
        data-editing={brush !== 'view' && !compare} onPointerDown={paint} onPointerMove={paint}
        onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
    </section>
    {photo || busy ? (
      <ActionBar error={error} status={busy || (photo && `${photo.source.canvas.width} × ${photo.source.canvas.height} px`)}>
        {photo && !ready && !running && <button type="button" className="btn btn--primary" disabled={locked} onClick={() => cutout(photo)}>開始去背</button>}
        {running && <button type="button" className="btn btn--secondary" onClick={() => { stop(); setRunning(false); setBusy(''); }}>取消</button>}
        {ready && <button type="button" className="btn btn--primary" disabled={locked} onClick={downloadPng}>下載 PNG</button>}
      </ActionBar>
    ) : error && <p role="alert" className="alert alert--error">{error}</p>}
  </>;
}
