import { drawWatermark, renderWatermark, type WatermarkOptions } from '../lib/watermark';
import { ImageBatch } from './ImageBatch';
import { useWatermark, WatermarkFields, type WatermarkSettings } from './WatermarkFields';

const DEFAULT_SETTINGS: WatermarkSettings = {
  kind: 'text', text: '', color: '#ffffff', textScale: 5, logoScale: 25, opacity: 60, position: 'bottom-right',
};

function drawPreview(canvas: HTMLCanvasElement, base: OffscreenCanvas, options: WatermarkOptions | null) {
  const context = canvas.getContext('2d');
  if (!context) return;
  canvas.width = base.width;
  canvas.height = base.height;
  context.drawImage(base, 0, 0);
  if (options) drawWatermark(context, canvas.width, canvas.height, options);
}

export function WatermarkWorkbench() {
  const watermark = useWatermark(DEFAULT_SETTINGS, true);
  return (
    <ImageBatch title="圖片浮水印" desc="一次替多張圖片加上文字、圖片或商標，並清除照片裡的拍攝地點與相機資訊。" what="浮水印"
      options={watermark.options} ready={watermark.ready} missing={watermark.missing}
      preview={drawPreview} render={renderWatermark} zipName="watermarked-images.zip"
      fields={(busy) => <WatermarkFields watermark={watermark} id="watermark" placeholder="例如：© 你的名字" disabled={busy} />} />
  );
}
