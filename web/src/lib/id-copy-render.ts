import { PDFDocument } from 'pdf-lib';
import type { Size } from './crop-box';
import { drawCard, paperOf, placeCards, printedSize, type CopyLook, type Placed } from './id-copy';
import { A4 } from './label-sheet';
import { readPixels } from './photo-pixels';
import type { Corners } from './scan-detect';
import { renderScan } from './scan-render';

export type CopyCard = { file: File; corners: Corners };
/** 一份 PDF、整頁的 JPEG，或只留證件的 JPEG（給線上表單上傳）。 */
export type CopyOutput = 'pdf' | 'page' | 'cards';

const POINTS = 72 / 25.4;
/** 1 公釐幾點：600、300 與 400 dpi。 */
const FINE = 600 / 25.4;
const PRINT = 300 / 25.4;
const UPLOAD = 400 / 25.4;
/** 只留證件時，四周留一點白。 */
const EDGE = 5;

const canvasOf = (width: number, height: number) => {
  const context = new OffscreenCanvas(Math.round(width), Math.round(height)).getContext('2d');
  if (!context) throw new Error('記憶體不足，請關閉其他分頁後再試');
  return context;
};

async function toJpeg(canvas: OffscreenCanvas): Promise<Blob> {
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
  if (blob.type !== 'image/jpeg') throw new Error('瀏覽器無法輸出圖片');
  return blob;
}

/** 用原圖重新拉正，再蓋上用途。一次只解碼一張。 */
export async function exportCopy(cards: readonly CopyCard[], look: CopyLook, as: CopyOutput, wasmUrl: string, onDone: (count: number) => void): Promise<Blob[]> {
  const drawn: OffscreenCanvas[] = [];
  const sizes: Size[] = [];
  for (const [index, { file, corners }] of cards.entries()) {
    const { photo } = await readPixels(file, wasmUrl);
    const flat = renderScan(photo, corners, { paper: paperOf(look.kind), effect: look.effect }, 3000);
    const size = printedSize(flat, look);
    // 照片的解析度不夠時也不低於 300 dpi，上面的字才清楚。
    const dots = Math.min(FINE, Math.max(PRINT, flat.width / size.width));
    const picture = canvasOf(flat.width, flat.height);
    picture.putImageData(new ImageData(flat.data as Uint8ClampedArray<ArrayBuffer>, flat.width, flat.height), 0, 0);
    const card = canvasOf(size.width * dots, size.height * dots);
    drawCard(card, picture.canvas, card.canvas, look);
    drawn.push(card.canvas);
    sizes.push(size);
    onDone(index + 1);
  }
  const placed = placeCards(sizes, look.sideBySide);
  const pages = Array.from({ length: placed.at(-1)!.page + 1 }, (_, page) => placed.filter((place) => place.page === page));
  if (as !== 'pdf') return Promise.all(pages.map((own) => pagePicture(own, drawn, as)));
  const output = await PDFDocument.create();
  for (const own of pages) {
    const sheet = output.addPage([A4.width * POINTS, A4.height * POINTS]);
    for (const { index, x, y, width, height } of own) {
      const image = await output.embedJpg(await (await toJpeg(drawn[index]!)).arrayBuffer());
      sheet.drawImage(image, { x: x * POINTS, y: (A4.height - y - height) * POINTS, width: width * POINTS, height: height * POINTS });
    }
  }
  return [new Blob([new Uint8Array(await output.save())], { type: 'application/pdf' })];
}

function pagePicture(own: readonly Placed[], drawn: readonly OffscreenCanvas[], as: 'page' | 'cards'): Promise<Blob> {
  const box = as === 'page' ? { left: 0, top: 0, right: A4.width, bottom: A4.height } : {
    left: Math.min(...own.map(({ x }) => x)) - EDGE, top: Math.min(...own.map(({ y }) => y)) - EDGE,
    right: Math.max(...own.map(({ x, width }) => x + width)) + EDGE, bottom: Math.max(...own.map(({ y, height }) => y + height)) + EDGE,
  };
  const dots = as === 'page' ? PRINT : UPLOAD;
  const context = canvasOf((box.right - box.left) * dots, (box.bottom - box.top) * dots);
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, context.canvas.width, context.canvas.height);
  context.imageSmoothingQuality = 'high';
  for (const { index, x, y, width, height } of own) context.drawImage(drawn[index]!, (x - box.left) * dots, (y - box.top) * dots, width * dots, height * dots);
  return toJpeg(context.canvas);
}
