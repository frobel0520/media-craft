import { degrees, ParseSpeeds, PDFDocument, type PDFPage } from 'pdf-lib';
import { describePdfFailure } from './pdf-files';

/** 蓋在頁面上的一張圖。位置是占「畫面上看到的頁面」的比例，左上角為原點。 */
export interface PdfStamp {
  /** 從 0 起算。 */
  page: number;
  /** 用第幾張圖。 */
  image: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Rect { x: number; y: number; width: number; height: number }

const normalize = ({ x, y, width, height }: Rect): Rect => ({
  x: Math.min(x, x + width), y: Math.min(y, y + height), width: Math.abs(width), height: Math.abs(height),
});

/** 頁面實際顯示的範圍：裁切框與紙張重疊的部分，和預覽的算法一致。 */
export function visibleArea(crop: Rect, media: Rect): Rect {
  const a = normalize(crop);
  const b = normalize(media);
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : b;
}

/**
 * 換成 PDF 的座標（左下角為原點，還沒旋轉的紙張）。
 * 頁面設定順時針轉 90 度顯示時，圖片要先逆時針轉 90 度，看起來才是正的。
 */
export function placeOnPage(stamp: Omit<PdfStamp, 'page' | 'image'>, area: Rect, rotation: number): Rect & { angle: number } {
  const angle = rotation % 90 ? 0 : ((rotation % 360) + 360) % 360;
  const sideways = angle % 180 !== 0;
  const shown = sideways ? { width: area.height, height: area.width } : area;
  const width = stamp.width * shown.width;
  const height = stamp.height * shown.height;
  /** 圖片左下角離畫面左邊與上面多遠。 */
  const left = stamp.x * shown.width;
  const down = stamp.y * shown.height + height;
  const right = area.x + area.width;
  const top = area.y + area.height;
  const corner = {
    0: { x: area.x + left, y: top - down },
    90: { x: area.x + down, y: area.y + left },
    180: { x: right - left, y: area.y + down },
    270: { x: right - down, y: top - left },
  }[angle]!;
  return { ...corner, width, height, angle };
}

function stampPage(page: PDFPage, stamp: PdfStamp, image: Parameters<PDFPage['drawImage']>[0]) {
  const area = visibleArea(page.getCropBox(), page.getMediaBox());
  const { angle, ...place } = placeOnPage(stamp, area, page.getRotation().angle);
  page.drawImage(image, { ...place, rotate: degrees(angle) });
}

/** 把 PNG 蓋到頁面上，其餘內容原封不動。 */
export async function stampPdf(file: File, images: ArrayBuffer[], stamps: PdfStamp[]) {
  try {
    const document = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
    const pages = document.getPages();
    const embedded = [];
    for (const image of images) embedded.push(await document.embedPng(image));
    for (const stamp of stamps) stampPage(pages[stamp.page], stamp, embedded[stamp.image]);
    const saved = await document.save({ addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
    return { buffer: new Uint8Array(saved).buffer, pageCount: pages.length };
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}
