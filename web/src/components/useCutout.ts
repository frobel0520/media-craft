import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { MODEL_SIDE, type CutoutRequest, type CutoutResponse } from '../lib/cutout';
import { errorMessage } from '../lib/error-message';
import { brushPoint, dabMask, decodeRetouchImage, RETOUCH_MAX_SIDE } from '../lib/retouch-canvas';
import type { Point } from '../lib/retouch';

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('瀏覽器無法處理圖片，請重新整理頁面後再試');
  return ctx;
}

export type CutoutPhoto = {
  source: CanvasRenderingContext2D;
  /** 去背後的顏色：邊緣去掉了舊背景的顏色。 */
  subject: CanvasRenderingContext2D;
  mask: CanvasRenderingContext2D;
  name: string;
  width: number;
  height: number;
};

/** 墊在主體後面的顏色或畫面；null 是透明。 */
export type CutoutBackground = string | HTMLCanvasElement | null;

/** 把去背後的主體畫到和照片一樣大的畫布上，並墊上背景。 */
export function drawCutout(ctx: CanvasRenderingContext2D, { subject, mask, width, height }: CutoutPhoto, background: CutoutBackground) {
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(subject.canvas, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask.canvas, 0, 0);
  ctx.globalCompositeOperation = 'destination-over';
  if (typeof background === 'string') {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  } else if (background) {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(background, 0, 0, width, height);
  }
  ctx.globalCompositeOperation = 'source-over';
}

/** view：不畫東西，手機才能在圖片上捲動頁面。 */
export type CutoutBrush = 'view' | 'erase' | 'restore';

interface CutoutOptions {
  /** 開啟照片後立刻去背。 */
  auto: boolean;
  /** 顯示原圖，不套用去背結果。 */
  original: boolean;
  background: CutoutBackground;
  onOpen?: (photo: CutoutPhoto) => void;
}

/** 去背的共同部分：讀取照片、執行去背、用筆刷修正邊緣，並把結果畫在 `canvas` 上。 */
export function useCutout({ auto, original, background, onOpen }: CutoutOptions) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pending = useRef<{ worker: Worker; timer: number } | null>(null);
  const ticket = useRef(0);
  const stroke = useRef<{ id: number; last: Point } | null>(null);
  const history = useRef<ImageData[]>([]);
  const [photo, setPhoto] = useState<CutoutPhoto>();
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [brush, setBrush] = useState<CutoutBrush>('view');
  const [radius, setRadius] = useState(15);
  const [canUndo, setCanUndo] = useState(false);
  const [drawing, setDrawing] = useState(false);
  /** 遮罩每改完一次就加一，讓預覽知道要重畫。 */
  const [revision, setRevision] = useState(0);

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

  function render() {
    const target = canvas.current;
    const ctx = target?.getContext('2d');
    if (!photo || !target || !ctx) return;
    if (target.width !== photo.width) target.width = photo.width;
    if (target.height !== photo.height) target.height = photo.height;
    if (original || !ready) {
      ctx.clearRect(0, 0, target.width, target.height);
      ctx.drawImage(photo.source.canvas, 0, 0);
    } else drawCutout(ctx, photo, background);
  }

  useLayoutEffect(render, [photo, ready, revision, original, background]);

  function resetEdits() {
    history.current = [];
    setCanUndo(false);
    setBrush('view');
  }

  async function load(file: File) {
    const id = ++ticket.current;
    let opened: CutoutPhoto | undefined;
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
        opened = { source, subject: surface(width, height), mask: surface(width, height), name: file.name, width, height };
        setPhoto(opened);
        setReady(false);
        resetEdits();
        onOpen?.(opened);
      } finally {
        bitmap.close();
      }
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取圖片'));
    } finally {
      if (ticket.current === id) setBusy('');
    }
    if (opened && auto) cutout(opened);
  }

  function cutout(target: CutoutPhoto) {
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
      small.drawImage(target.source.canvas, 0, 0, MODEL_SIDE, MODEL_SIDE);
      const input = small.getImageData(0, 0, MODEL_SIDE, MODEL_SIDE);
      const worker = new Worker(new URL('../workers/cutout.worker.ts', import.meta.url), { type: 'module' });
      pending.current = { worker, timer: window.setTimeout(() => fail('去背太久已停止，請重試'), 90000) };
      worker.onmessage = ({ data }: MessageEvent<CutoutResponse>) => {
        if (pending.current?.worker !== worker) return;
        if ('error' in data) return fail(data.error);
        stop();
        setRunning(false);
        const pixels = target.mask.createImageData(target.width, target.height);
        for (let i = 0; i < data.alpha.length; i++) pixels.data[4 * i + 3] = data.alpha[i];
        target.mask.putImageData(pixels, 0, 0);
        target.subject.putImageData(new ImageData(data.colors, target.width, target.height), 0, 0);
        resetEdits();
        setReady(true);
        setRevision((count) => count + 1);
        setBusy('');
      };
      worker.onerror = worker.onmessageerror = () => {
        if (pending.current?.worker === worker) fail('無法去背，請重試；第一次使用需要網路');
      };
      const photo = target.source.getImageData(0, 0, target.width, target.height);
      const request: CutoutRequest = { input: input.data, photo: { data: photo.data, width: photo.width, height: photo.height } };
      worker.postMessage(request, [input.data.buffer, photo.data.buffer]);
    } catch {
      fail('無法去背，請重新整理頁面後再試');
    }
  }

  function cancel() {
    stop();
    setRunning(false);
    setBusy('');
  }

  function paint(event: PointerEvent<HTMLCanvasElement>) {
    if (!photo || !ready || busy || original || brush === 'view') return;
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
    render();
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    if (stroke.current?.id !== event.pointerId) return;
    stroke.current = null;
    setDrawing(false);
    setRevision((count) => count + 1);
  }

  function undo() {
    const previous = history.current.pop();
    if (!photo || !previous) return;
    photo.mask.putImageData(previous, 0, 0);
    setRevision((count) => count + 1);
    setCanUndo(history.current.length > 0);
  }

  return {
    canvas, photo, running, busy, error, ready, brush, radius, canUndo, revision, locked: !!busy || drawing,
    load, cutout, cancel, undo, setBrush, setRadius, setBusy, setError,
    /** 放在 `canvas` 上，筆刷才有作用。 */
    brushHandlers: { onPointerDown: paint, onPointerMove: paint, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish },
  };
}
