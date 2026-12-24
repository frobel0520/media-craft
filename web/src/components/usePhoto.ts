import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Size } from '../lib/crop-box';
import { editedName } from '../lib/edited-name';
import { errorMessage } from '../lib/error-message';
import type { Point } from '../lib/retouch';
import { readPhoto } from '../lib/retouch-canvas';

export type Photo = { name: string; type: string; width: number; height: number; bitmap: ImageBitmap; preview: HTMLCanvasElement };

/** 預覽的最長邊；下載時才用原尺寸重畫。 */
const PREVIEW_SIDE = 2048;

/** 指標在圖片上的位置，以原圖像素計算；超出圖片時取最近的邊。 */
export function pointAt(event: { clientX: number; clientY: number }, canvas: HTMLElement, { width, height }: Size): Point {
  const shown = canvas.getBoundingClientRect();
  return {
    x: Math.min(width, Math.max(0, ((event.clientX - shown.left) / shown.width) * width)),
    y: Math.min(height, Math.max(0, ((event.clientY - shown.top) / shown.height) * height)),
  };
}

/** 開啟一張圖片，在縮小的畫布上編輯，再以原尺寸與原格式存檔。`onOpen` 在換成新圖片時清掉舊的編輯。 */
export function usePhoto(canvas: RefObject<HTMLCanvasElement | null>, onOpen: () => void) {
  const ticket = useRef(0);
  const open = useRef<ImageBitmap | null>(null);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [busy, setBusy] = useState<'load' | 'export' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => () => {
    ticket.current++;
    open.current?.close();
  }, []);

  async function load(file: File) {
    const mine = ++ticket.current;
    setBusy('load');
    setError('');
    try {
      const { bitmap, type } = await readPhoto(file);
      if (mine !== ticket.current) {
        bitmap.close();
        return;
      }
      open.current?.close();
      open.current = bitmap;
      const { width, height } = bitmap;
      const scale = Math.min(1, PREVIEW_SIDE / Math.max(width, height));
      const preview = document.createElement('canvas');
      canvas.current!.width = preview.width = Math.max(1, Math.round(width * scale));
      canvas.current!.height = preview.height = Math.max(1, Math.round(height * scale));
      const ctx = preview.getContext('2d')!;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, preview.width, preview.height);
      setPhoto({ name: file.name, type, width, height, bitmap, preview });
      onOpen();
    } catch (failure) {
      if (mine === ticket.current) setError(errorMessage(failure, '無法開啟圖片'));
    } finally {
      if (mine === ticket.current) setBusy(null);
    }
  }

  /** `draw` 把編輯畫到已經有原圖的畫布上。重新繪製的圖片不含 EXIF、GPS 與縮圖。 */
  async function save(suffix: string, draw: (ctx: CanvasRenderingContext2D) => void) {
    if (!photo) return;
    setBusy('export');
    setError('');
    const output = document.createElement('canvas');
    try {
      output.width = photo.width;
      output.height = photo.height;
      const ctx = output.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('無法處理這麼大的圖片，請先縮小尺寸再試');
      ctx.drawImage(photo.bitmap, 0, 0);
      draw(ctx);
      const blob = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, photo.type, 0.92));
      if (!blob) throw new Error('無法輸出圖片，請先縮小尺寸再試');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = editedName(photo.name, blob.type, suffix);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (failure) {
      setError(errorMessage(failure, '無法輸出圖片，請重試'));
    } finally {
      output.width = output.height = 0;
      setBusy(null);
    }
  }

  return { photo, busy, error, clearError: () => setError(''), load, save };
}
