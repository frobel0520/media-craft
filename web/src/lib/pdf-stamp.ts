import {
  concatTransformationMatrix, drawObject, ParseSpeeds, PDFDocument, popGraphicsState, pushGraphicsState, type PDFImage, type PDFPage,
} from 'pdf-lib';
import type { Box, Size } from './crop-box';
import { describePdfFailure } from './pdf-files';
import { settleWidgets } from './pdf-widgets';

/** 蓋在頁面上的一張圖。位置是占「畫面上看到的頁面」的比例，左上角為原點。 */
export interface PdfStamp extends Box {
  /** 從 0 起算。 */
  page: number;
  /** 用第幾張圖。 */
  image: number;
}

const normalize = ({ x, y, width, height }: Box): Box => ({
  x: Math.min(x, x + width), y: Math.min(y, y + height), width: Math.abs(width), height: Math.abs(height),
});

/** 頁面實際顯示的範圍：裁切框與紙張重疊的部分，和預覽的算法一致。 */
export function visibleArea(crop: Box, media: Box): Box {
  const a = normalize(crop);
  const b = normalize(media);
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : b;
}

/** 一張圖放在哪裡：中心點離頁面左上角多遠，以及寬高。單位是點。 */
export interface Placement { x: number; y: number; width: number; height: number }

/**
 * 換成 PDF 的座標（左下角為原點，還沒旋轉的紙張）；回傳圖片左下角的位置與逆時針角度。
 * 頁面設定順時針轉 90 度顯示時，圖片要先逆時針轉 90 度，看起來才是正的。
 * `lean`：圖片本身要逆時針斜多少度。
 */
export function placeOnPage({ x, y, width, height }: Placement, area: Box, rotation: number, lean = 0) {
  const turn = rotation % 90 ? 0 : ((rotation % 360) + 360) % 360;
  const right = area.x + area.width;
  const top = area.y + area.height;
  const center = {
    0: { x: area.x + x, y: top - y },
    90: { x: area.x + y, y: area.y + x },
    180: { x: right - x, y: area.y + y },
    270: { x: right - y, y: top - x },
  }[turn]!;
  const angle = turn + lean;
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  return {
    x: center.x - (width * cos - height * sin) / 2,
    y: center.y - (width * sin + height * cos) / 2,
    width, height, angle, cos, sin,
  };
}

/** 畫面上的一塊範圍在紙張上的位置，單位與方向和 `placeOnPage` 的結果相同。 */
export function boundsOnPage(place: Placement, page: PDFPage): Box {
  const { x, y, width, height, cos, sin } = placeOnPage(place, areaOf(page), page.getRotation().angle);
  const [across, up] = [width * cos - height * sin, width * sin + height * cos];
  return normalize({ x, y, width: across, height: up });
}

/** 頁面顯示的範圍，用還沒旋轉的 PDF 座標。 */
export const areaOf = (page: PDFPage) => visibleArea(page.getCropBox(), page.getMediaBox());

/** 頁面在畫面上的大小，單位是點。 */
export function shownSize(page: PDFPage): Size {
  const { width, height } = areaOf(page);
  return Math.abs(page.getRotation().angle % 180) === 90 ? { width: height, height: width } : { width, height };
}

/** 把同一張圖放在頁面的一個或多個位置；圖片只存一份。 */
export function stampPage(page: PDFPage, image: PDFImage, places: Placement[], lean = 0) {
  const area = areaOf(page);
  const rotation = page.getRotation().angle;
  const name = page.node.newXObject('Mark', image.ref);
  for (const place of places) {
    const { x, y, width, height, cos, sin } = placeOnPage(place, area, rotation, lean);
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(width * cos, width * sin, -height * sin, height * cos, x, y),
      drawObject(name),
      popGraphicsState(),
    );
  }
}

/** 開啟 PDF、修改後存回，沒有動到的內容原封不動。 */
export async function editPdf(file: File, edit: (document: PDFDocument, pages: PDFPage[]) => Promise<void>) {
  try {
    const document = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
    const pages = document.getPages();
    await edit(document, pages);
    const saved = await document.save({ addDefaultPage: false, updateFieldAppearances: false, objectsPerTick: Infinity });
    return { buffer: new Uint8Array(saved).buffer, pageCount: document.getPageCount() };
  } catch (error) {
    throw describePdfFailure(file, error);
  }
}

/** 把 PNG 蓋到指定的位置。 */
export function stampPdf(file: File, images: ArrayBuffer[], stamps: PdfStamp[]) {
  return editPdf(file, async (document, pages) => {
    const embedded: PDFImage[] = [];
    for (const image of images) embedded.push(await document.embedPng(image));
    const placed = stamps.map(({ page: index, image, x, y, width, height }) => {
      const page = pages[index];
      const sheet = shownSize(page);
      return {
        page, image,
        place: { x: (x + width / 2) * sheet.width, y: (y + height / 2) * sheet.height, width: width * sheet.width, height: height * sheet.height },
      };
    });
    for (const page of new Set(placed.map((stamp) => stamp.page))) {
      settleWidgets(document, page, placed.filter((stamp) => stamp.page === page).map(({ place }) => boundsOnPage(place, page)));
    }
    for (const { page, image, place } of placed) stampPage(page, embedded[image], [place]);
  });
}
