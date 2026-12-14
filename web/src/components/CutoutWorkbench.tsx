import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { MODEL_SIDE, type CutoutResponse } from '../lib/cutout';
import { brushPoint, dabMask, decodeRetouchImage, RETOUCH_MAX_SIDE } from '../lib/retouch-canvas';
import type { Point } from '../lib/retouch';

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('瀏覽器無法建立畫布');
  return ctx;
}

type Photo = {
  source: CanvasRenderingContext2D;
  mask: CanvasRenderingContext2D;
  name: string;
};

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
  const [url, setUrl] = useState('');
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
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  function resetEdits() {
    history.current = [];
    setCanUndo(false);
    setBrush('view');
    setCompare(false);
    setUrl('');
  }

  async function load(file: File) {
    const id = ++ticket.current;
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
      } finally {
        bitmap.close();
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '圖片讀取失敗');
    } finally {
      if (ticket.current === id) setBusy('');
    }
  }

  function cutout() {
    if (!photo || pending.current) return;
    setError('');
    setRunning(true);
    setBusy('正在載入模型並分離主體…');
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
      pending.current = { worker, timer: window.setTimeout(() => fail('去背逾時，請重試'), 90000) };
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
        if (pending.current?.worker === worker) fail('去背引擎啟動失敗，請重試');
      };
      worker.postMessage(input.data, [input.data.buffer]);
    } catch {
      fail('無法啟動去背，請重試');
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
      setUrl('');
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
    setUrl('');
  }

  function exportPng() {
    const id = ticket.current;
    setBusy('正在匯出…');
    canvas.current!.toBlob(blob => {
      if (ticket.current !== id) return;
      setBusy('');
      if (blob) setUrl(URL.createObjectURL(blob));
      else setError('無法產生 PNG');
    });
  }

  return <>
    <section className="hero">
      <h1 className="hero__title">圖片去背</h1>
      <p className="hero__desc">自動分離主體，用筆刷微調邊緣，再下載透明 PNG。照片留在瀏覽器。</p>
    </section>
    <section className="panel cutout-panel" aria-label="去背工作台">
      <label className="field">
        <span className="field__label">選取圖片</span>
        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={locked} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void load(file);
        }} />
      </label>
      <p className="muted">JPEG、PNG、WebP，每張最多 20 MiB。輸出最長邊 2,048 px。首次去背需從本站載入約 20 MB。</p>
      {photo && <div className="retouch-actions">
        <button type="button" className="btn btn--primary" disabled={locked} onClick={cutout}>{ready ? '重新去背' : '自動去背'}</button>
        {running && <button type="button" className="btn btn--secondary" onClick={() => { stop(); setRunning(false); setBusy(''); }}>取消去背</button>}
        {ready && <>
          <button type="button" className="btn btn--secondary" disabled={locked} onClick={() => {
            render(canvas.current!, photo, !compare);
            setCompare(!compare);
          }}>{compare ? '回到去背結果' : '顯示原圖'}</button>
          <button type="button" className="btn btn--secondary" disabled={locked || compare || !canUndo} onClick={undo}>復原筆畫</button>
        </>}
        <span>{photo.source.canvas.width} × {photo.source.canvas.height} px</span>
      </div>}
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert" className="alert alert--error">{error}</p>}
      {ready && !compare && <div className="retouch-controls">
        <label className="field">微調邊緣
          <select className="field__input" disabled={locked} value={brush} onChange={e => setBrush(e.target.value)}>
            <option value="view">檢視</option>
            <option value="erase">擦除背景</option>
            <option value="restore">還原原圖</option>
          </select>
        </label>
        {brush !== 'view' && <label className="field">筆刷半徑 · {radius} px
          <input type="range" min="1" max="100" disabled={locked} value={radius} onChange={e => setRadius(e.target.valueAsNumber)} />
        </label>}
      </div>}
      <canvas ref={canvas} className="cutout-canvas" hidden={!photo} aria-label="去背預覽"
        data-editing={brush !== 'view' && !compare} onPointerDown={paint} onPointerMove={paint}
        onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
      {ready && !compare && photo && <div className="retouch-actions">
        <button type="button" className="btn btn--primary" disabled={locked} onClick={exportPng}>產生透明 PNG</button>
        {url && <a className="btn btn--secondary" href={url} download={photo.name.replace(/\.[^.]+$/, '') + '-cutout.png'}>下載 PNG</a>}
      </div>}
    </section>
  </>;
}
