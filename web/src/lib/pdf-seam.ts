import {
  clip, concatTransformationMatrix, drawObject, endPath, popGraphicsState, pushGraphicsState, rectangle, type PDFImage, type PDFPage,
} from 'pdf-lib';
import type { Box, Size } from './crop-box';
import { areaOf, pageScale, shownSize } from './pdf-page-box';
import { boundsOnPage, editPdf, placeOnPage, type Placement } from './pdf-stamp';
import { settleWidgets } from './pdf-widgets';

/** 騎縫章：一個章切成好幾份，每一頁的紙邊各蓋一份，錯開排好才看得到完整的章。 */
export interface SeamOptions {
  /** 章的高度，單位是公分。 */
  height: number;
  /** 上下的位置：0 是最上面，100 是最下面。 */
  level: number;
  side: 'right' | 'left';
  /** 一個章最多分給幾頁；頁數更多時蓋好幾個章。 */
  most: number;
  /** 雙面列印時只蓋在正面，也就是奇數頁。 */
  fronts: boolean;
  /** 往內移一點，印表機才印得到。 */
  inset: boolean;
}

export const SEAM_MOST = { min: 2, max: 50 };
export const SEAM_HEIGHT = { min: 1, max: 12 };
const POINTS_PER_CM = 72 / 2.54;
/** 多數印表機印不到最外面 4 公釐左右。 */
const INSET = 0.5 * POINTS_PER_CM;

/** 每個章分給哪幾頁（從 0 起算）。平均分配，最後一個章才不會只剩一頁。 */
export function seamGroups(pageCount: number, { most, fronts }: Pick<SeamOptions, 'most' | 'fronts'>): number[][] {
  const pages = Array.from({ length: pageCount }, (_, index) => index).filter((index) => !fronts || index % 2 === 0);
  if (pages.length < 2) return [];
  // 每個章至少兩頁：三頁、每個章最多兩頁時，寧可三頁一個章。
  const count = Math.max(1, Math.min(Math.ceil(pages.length / most), Math.floor(pages.length / 2)));
  return Array.from({ length: count }, (_, index) => pages.slice(
    Math.round((index * pages.length) / count), Math.round(((index + 1) * pages.length) / count),
  ));
}

/**
 * 一頁上的那一份：`strip` 是露出來的範圍，`whole` 是整個章的位置（大部分在範圍外）。單位是點，左上角為原點。
 * 右邊是第一頁最左；從左邊錯開時第一頁疊在最上面，所以是第一頁最右。
 */
export function seamStrip(sheet: Size, ratio: number, options: SeamOptions, index: number, count: number): { strip: Box; whole: Box } {
  const scale = pageScale(sheet);
  const inset = options.inset ? INSET * scale : 0;
  let height = Math.min(options.height * POINTS_PER_CM * scale, sheet.height);
  let width = (height * ratio) / count;
  // 很寬的章分給很少頁時，一份不超過半張紙。
  const shrink = Math.min(1, sheet.width / 2 / width);
  height *= shrink;
  width *= shrink;
  const y = (sheet.height - height) * (options.level / 100);
  const x = options.side === 'right' ? sheet.width - inset - width : inset;
  const part = options.side === 'right' ? index : count - 1 - index;
  return { strip: { x, y, width, height }, whole: { x: x - part * width, y, width: width * count, height } };
}

const placement = ({ x, y, width, height }: Box): Placement => ({ x: x + width / 2, y: y + height / 2, width, height });

function drawStrip(page: PDFPage, image: PDFImage, { strip, whole }: ReturnType<typeof seamStrip>) {
  const { x, y, width, height } = boundsOnPage(placement(strip), page);
  const place = placeOnPage(placement(whole), areaOf(page), page.getRotation().angle);
  page.pushOperators(
    pushGraphicsState(),
    rectangle(x, y, width, height), clip(), endPath(),
    concatTransformationMatrix(place.width * place.cos, place.width * place.sin, -place.height * place.sin, place.height * place.cos, place.x, place.y),
    drawObject(page.node.newXObject('Seam', image.ref)),
    popGraphicsState(),
  );
}

/** 替每一頁蓋上自己的那一份，其餘內容原封不動。章只存一張，用裁切的方式露出一部分。 */
export function seamPdf(file: File, png: ArrayBuffer, options: SeamOptions) {
  return editPdf(file, async (document, pages) => {
    const image = await document.embedPng(png);
    for (const group of seamGroups(pages.length, options)) {
      for (const [index, at] of group.entries()) {
        const page = pages[at];
        const parts = seamStrip(shownSize(page), image.width / image.height, options, index, group.length);
        settleWidgets(document, page, [boundsOnPage(placement(parts.strip), page)]);
        drawStrip(page, image, parts);
      }
    }
  });
}
