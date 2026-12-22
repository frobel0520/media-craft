import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { brushPoint, dabMask, decodeRetouchImage, paintPixels, RETOUCH_MAX_BYTES, RETOUCH_MAX_SIDE } from '../lib/retouch-canvas';
import type { FillRequest, FillResponse } from '../lib/retouch-fill';
import type { Point } from '../lib/retouch';
import { FilePicker } from './FilePicker';
import { useEntryMode } from './ToolPane';

type Tool = 'push' | 'clone' | 'remove';

const TOOLS: ReadonlyArray<{ id: Tool; label: string }> = [
  { id: 'push', label: '液化推移' },
  { id: 'clone', label: '仿製筆刷' },
  { id: 'remove', label: '物件清除' },
];
type Stroke =
  | { tool: 'remove'; pointer: number; last: Point }
  | { tool: 'push' | 'clone'; pointer: number; last: Point; before: ImageData; delta: Point; changed: boolean };

const descriptions: Record<Tool, string> = {
  push: '按住並拖曳，將筆刷內的像素往移動方向推。',
  clone: '先點「選擇取樣點」，再點畫面取樣。之後塗抹要修整的位置。',
  remove: '把物件整個塗住再按「清除選取區」。小物件與單純背景效果較好。',
};

export default function RetouchWorkbench() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const original = useRef<HTMLCanvasElement>(null);
  const mask = useRef<HTMLCanvasElement>(null);
  const cursor = useRef<HTMLSpanElement>(null);
  const stroke = useRef<Stroke | null>(null);
  const worker = useRef<{ instance: Worker; timer: number } | null>(null);
  const revision = useRef(0);
  const history = useRef<{ undo: ImageData[]; redo: ImageData[] }>({ undo: [], redo: [] });
  const [counts, setCounts] = useState({ undo: 0, redo: 0 });
  const [photo, setPhoto] = useState<{ name: string; width: number; height: number }>();
  const [tool, setTool] = useState<Tool>('push');
  const [radius, setRadius] = useState(24);
  const [strength, setStrength] = useState(0.65);
  const [zoom, setZoom] = useState('100');
  const [panning, setPanning] = useState(false);
  const [sample, setSample] = useState<Point>();
  const [sampling, setSampling] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [hasMask, setHasMask] = useState(false);
  const [busy, setBusy] = useState<'load' | 'fill' | 'export'>();
  const [error, setError] = useState('');
  const [download, setDownload] = useState('');
  const [drawing, setDrawing] = useState(false);
  const locked = !!busy || drawing;

  function openTool(next: Tool) {
    setTool(next);
    setSampling(false);
    setError('');
  }

  useEntryMode(TOOLS, locked, openTool);

  function stopWorker() {
    const current = worker.current;
    if (!current) return;
    window.clearTimeout(current.timer);
    current.instance.terminate();
    worker.current = null;
  }

  useEffect(() => () => {
    revision.current++;
    stopWorker();
  }, []);
  useEffect(() => () => {
    if (download) URL.revokeObjectURL(download);
  }, [download]);

  function imageContext() {
    return canvas.current!.getContext('2d', { willReadFrequently: true })!;
  }

  function snapshot() {
    const ctx = imageContext();
    return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  }

  function syncHistory() {
    setCounts({ undo: history.current.undo.length, redo: history.current.redo.length });
  }

  function recordEdit(before: ImageData) {
    const { undo, redo } = history.current;
    redo.length = 0;
    undo.push(before);
    const limit = Math.max(1, Math.min(12, Math.floor(48 * 1024 * 1024 / before.data.byteLength)));
    if (undo.length > limit) undo.shift();
    syncHistory();
    setDownload('');
  }

  function clearMask() {
    const layer = mask.current!;
    layer.getContext('2d')!.clearRect(0, 0, layer.width, layer.height);
    setHasMask(false);
  }

  function step(direction: 'undo' | 'redo') {
    const image = history.current[direction].pop();
    if (!image) return;
    history.current[direction === 'undo' ? 'redo' : 'undo'].push(snapshot());
    imageContext().putImageData(image, 0, 0);
    syncHistory();
    setDownload('');
    clearMask();
  }

  async function load(file: File) {
    const ticket = ++revision.current;
    setBusy('load');
    setError('');
    try {
      const bitmap = await decodeRetouchImage(file);
      try {
        if (ticket !== revision.current) return;
        const scale = Math.min(1, RETOUCH_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        for (const layer of [canvas.current!, original.current!, mask.current!]) {
          layer.width = width;
          layer.height = height;
        }
        imageContext().drawImage(bitmap, 0, 0, width, height);
        original.current!.getContext('2d')!.drawImage(canvas.current!, 0, 0);
        history.current = { undo: [], redo: [] };
        syncHistory();
        setPhoto({ name: file.name, width, height });
        setSample(undefined);
        setSampling(false);
        setHasMask(false);
        setPreviewing(false);
        setZoom('100');
        setPanning(false);
        setDownload('');
      } finally {
        bitmap.close();
      }
    } catch (failure) {
      if (ticket === revision.current) setError(failure instanceof Error ? failure.message : '無法開啟圖片');
    } finally {
      if (ticket === revision.current) setBusy(undefined);
    }
  }

  function point(event: PointerEvent<HTMLCanvasElement>) {
    return brushPoint(event.currentTarget, { x: event.clientX, y: event.clientY });
  }

  function paintCursor(position: Point) {
    const marker = cursor.current!;
    const image = canvas.current!;
    marker.style.setProperty('--brush-x', (100 * position.x / image.width) + '%');
    marker.style.setProperty('--brush-y', (100 * position.y / image.height) + '%');
    marker.style.setProperty('--brush-diameter', (200 * radius / image.width) + '%');
    marker.hidden = false;
  }

  function beginStroke(event: PointerEvent<HTMLCanvasElement>) {
    if (!photo || busy || panning || previewing || stroke.current || event.button !== 0) return;
    const at = point(event);
    setError('');
    if (tool === 'clone' && (sampling || !sample)) {
      setSample(at);
      setSampling(false);
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrawing(true);
    if (tool === 'remove') {
      stroke.current = { tool, pointer: event.pointerId, last: at };
      dabMask(mask.current!.getContext('2d')!, at, at, radius);
      setHasMask(true);
      return;
    }
    const before = snapshot();
    const delta = tool === 'clone' && sample ? { x: sample.x - at.x, y: sample.y - at.y } : { x: 0, y: 0 };
    stroke.current = { tool, pointer: event.pointerId, last: at, before, delta, changed: tool === 'clone' };
    if (tool === 'clone') paintPixels(imageContext(), at, radius, { source: before, delta });
  }

  function moveStroke(event: PointerEvent<HTMLCanvasElement>) {
    if (!photo || previewing || panning || busy) return;
    const at = point(event);
    paintCursor(at);
    const active = stroke.current;
    if (!active || active.pointer !== event.pointerId) return;
    const from = active.last;
    if (active.tool === 'remove') {
      dabMask(mask.current!.getContext('2d')!, from, at, radius);
    } else {
      const dx = at.x - from.x;
      const dy = at.y - from.y;
      const distance = Math.hypot(dx, dy);
      if (distance === 0) return;
      // Interpolate skipped pointer positions to keep a continuous stroke.
      const steps = Math.ceil(distance / Math.max(2, radius / 2));
      const movement = { x: dx / steps, y: dy / steps };
      const ctx = imageContext();
      const action = active.tool === 'push' ? { movement, strength } : { source: active.before, delta: active.delta };
      for (let step = 1; step <= steps; step++) {
        const offset = active.tool === 'push' ? step - 1 : step;
        paintPixels(ctx, { x: from.x + movement.x * offset, y: from.y + movement.y * offset }, radius, action);
      }
      active.changed = true;
    }
    active.last = at;
  }

  function finishStroke(event: PointerEvent<HTMLCanvasElement>) {
    const active = stroke.current;
    if (!active || active.pointer !== event.pointerId) return;
    stroke.current = null;
    setDrawing(false);
    if (active.tool !== 'remove' && active.changed) recordEdit(active.before);
  }

  function fill() {
    if (worker.current) return;
    setBusy('fill');
    setError('');
    const before = snapshot();
    const ctx = mask.current!.getContext('2d', { willReadFrequently: true })!;
    const marked = ctx.getImageData(0, 0, before.width, before.height).data;
    const coverage = new Uint8Array(before.width * before.height);
    for (let i = 0; i < coverage.length; i++) coverage[i] = marked[4 * i + 3];
    const request: FillRequest = { pixels: before.data.slice(), mask: coverage, width: before.width, height: before.height };
    function fail(message: string) {
      stopWorker();
      setBusy(undefined);
      setError(message);
    }
    try {
      const instance = new Worker(new URL('../workers/retouch.worker.ts', import.meta.url), { type: 'module' });
      worker.current = { instance, timer: window.setTimeout(() => fail('清除逾時，請縮小塗選範圍再試'), 15_000) };
      instance.onmessage = ({ data }: MessageEvent<FillResponse>) => {
        if (worker.current?.instance !== instance) return;
        if ('error' in data) {
          fail(data.error);
          return;
        }
        stopWorker();
        imageContext().putImageData(new ImageData(data.pixels, before.width, before.height), 0, 0);
        recordEdit(before);
        clearMask();
        setBusy(undefined);
      };
      instance.onerror = instance.onmessageerror = () => {
        if (worker.current?.instance === instance) fail('無法完成清除，請重試');
      };
      instance.postMessage(request, { transfer: [request.pixels.buffer, request.mask.buffer] });
    } catch {
      fail('瀏覽器無法啟動物件清除');
    }
  }

  function exportImage() {
    const ticket = revision.current;
    setBusy('export');
    setError('');
    canvas.current!.toBlob((blob) => {
      if (ticket !== revision.current) return;
      setBusy(undefined);
      if (blob) setDownload(URL.createObjectURL(blob));
      else setError('無法匯出 PNG');
    }, 'image/png');
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">圖片修整</h1>
        <p className="hero__desc">局部推移、仿製像素或塗選清除物件。圖片在瀏覽器內處理。</p>
      </section>
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP"
        limits="每張最多 20 MB；較大的圖片會縮到最長邊 2,048 px" maxBytes={RETOUCH_MAX_BYTES}
        disabled={locked} current={photo?.name} onFiles={([file]) => void load(file)} />
      <section className="panel retouch-panel" aria-label="圖片修整工作台" hidden={!photo && !busy && !error}>
        {photo && <>
          <div className="retouch-controls">
            <label className="field">
              <span className="field__label">修整工具</span>
              <select className="field__input" value={tool} disabled={locked} onChange={(event) => openTool(event.currentTarget.value as Tool)}>
                {TOOLS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field__label">筆刷半徑 · {radius} px</span>
              <input type="range" min={2} max={80} value={radius} disabled={locked} onChange={(event) => setRadius(event.currentTarget.valueAsNumber)} />
            </label>
            {tool === 'push' && <label className="field">
              <span className="field__label">液化力道 · {Math.round(strength * 100)}%</span>
              <input type="range" min={10} max={100} value={strength * 100} disabled={locked} onChange={(event) => setStrength(event.currentTarget.valueAsNumber / 100)} />
            </label>}
            <label className="field">
              <span className="field__label">畫布縮放</span>
              <select className="field__input" value={zoom} disabled={locked} onChange={(event) => {
                setZoom(event.currentTarget.value);
                setPanning(false);
              }}>
                <option value="100">符合視窗</option>
                <option value="150">150%</option>
                <option value="200">200%</option>
              </select>
            </label>
          </div>
          <p className="muted" id="retouch-help">{descriptions[tool]}</p>
          <div className="retouch-actions">
            {zoom !== '100' && <button type="button" className="btn btn--secondary" disabled={locked} aria-pressed={panning}
              onClick={() => setPanning(!panning)}>移動畫布</button>}
            {tool === 'clone' && <button type="button" className="btn btn--secondary" disabled={locked || previewing} aria-pressed={sampling}
              onClick={() => setSampling(!sampling)}>{sampling ? '取消取樣' : '選擇取樣點'}</button>}
            {tool === 'remove' && <>
              <button type="button" className="btn btn--primary" disabled={!hasMask || locked || previewing} onClick={fill}>清除選取區</button>
              <button type="button" className="btn btn--secondary" disabled={!hasMask || locked} onClick={clearMask}>清空遮罩</button>
            </>}
            {busy === 'fill' && <button type="button" className="btn btn--secondary" onClick={() => { stopWorker(); setBusy(undefined); }}>停止清除</button>}
            <button type="button" className="btn btn--secondary" disabled={!counts.undo || locked} onClick={() => step('undo')}>復原</button>
            <button type="button" className="btn btn--secondary" disabled={!counts.redo || locked} onClick={() => step('redo')}>重做</button>
            <button type="button" className="btn btn--secondary" disabled={locked} aria-pressed={previewing} onClick={() => setPreviewing(!previewing)}>
              {previewing ? '回到修整' : '顯示原圖'}
            </button>
          </div>
        </>}
        <div className="retouch-viewport" hidden={!photo}>
          <div className="retouch-stage" style={photo && { '--photo-ratio': photo.width / photo.height } as CSSProperties} data-zoom={zoom} data-panning={panning} data-previewing={previewing}>
            <canvas ref={canvas} className="retouch-image" aria-label="圖片修整畫布" aria-describedby="retouch-help"
              onPointerDown={beginStroke} onPointerMove={moveStroke} onPointerUp={finishStroke} onPointerCancel={finishStroke}
              onLostPointerCapture={finishStroke} onPointerLeave={() => { if (cursor.current) cursor.current.hidden = true; }} />
            <canvas ref={mask} className="retouch-layer retouch-mask" aria-hidden="true" hidden={tool !== 'remove' || previewing} />
            <canvas ref={original} className="retouch-layer" aria-hidden="true" hidden={!previewing} />
            <span ref={cursor} className="retouch-cursor" aria-hidden="true" hidden />
            {photo && tool === 'clone' && sample && !previewing &&
              <span className="retouch-source" aria-hidden="true" style={{ left: (100 * sample.x / photo.width) + '%', top: (100 * sample.y / photo.height) + '%' }}>+</span>}
          </div>
        </div>
        {photo && <div className="retouch-actions">
          <span className="retouch-dimensions">{photo.width} × {photo.height} px</span>
          <button type="button" className="btn btn--primary" disabled={locked} onClick={exportImage}>產生 PNG</button>
          {download && <a className="btn btn--secondary" href={download} download={photo.name.replace(/\.[^.]+$/, '') + '-retouched.png'}>下載 PNG</a>}
        </div>}
        {(busy || sampling) && <p role="status">
          {busy === 'load' ? '正在開啟圖片…' : busy === 'fill' ? '正在清除物件…' : busy === 'export' ? '正在匯出…' : '請點選畫布上的取樣位置'}
        </p>}
        {error && <p role="alert" className="alert alert--error">{error}</p>}
      </section>
    </>
  );
}
