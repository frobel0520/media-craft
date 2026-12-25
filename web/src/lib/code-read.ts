import { findBarcodes, type FoundBarcode } from './barcode-read';
import { enlarge, invert, shrink, type CodeCorners, type GrayImage } from './gray-image';
import { findQrCodes } from './qr-find';

export type CodeKind = FoundBarcode['kind'] | 'qr';

export interface FoundCode {
  kind: CodeKind;
  text: string;
  corners: CodeCorners;
}

/** 讀取前照片縮到最長邊不超過這個大小。 */
export const CODE_READ_SIDE = 3200;
/** 由小到大試：大的碼縮小後雜訊少，小的碼要用原尺寸。 */
const SIDES = [800, 1600];
/** 都找不到時再縮小：雜訊很多的照片，平均之後才看得出形狀。 */
const NOISY_SIDES = [400, 250];

const middleOf = ([a, , c]: CodeCorners) => ({ x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 });

/**
 * 讀出圖片裡所有的 QR Code 與一維條碼，由上到下、由左到右。
 * 大照片用原尺寸找比較久，縮小時就找到的先用 `onFound` 交出去。
 */
export function readCodes(image: GrayImage, onFound?: (codes: FoundCode[]) => void): FoundCode[] {
  const longest = Math.max(image.width, image.height);
  const found: FoundCode[] = [];
  const collect = (codes: ReadonlyArray<Omit<FoundCode, 'kind'> & { kind?: FoundBarcode['kind'] }>, from: GrayImage) => {
    const scale = image.width / from.width;
    for (const { kind = 'qr', text, corners } of codes) {
      const placed = corners.map(({ x, y }) => ({ x: x * scale, y: y * scale })) as unknown as CodeCorners;
      const middle = middleOf(placed);
      // 同一個碼在不同大小都會讀到；同樣內容印了兩個時，兩個都留。
      const isSame = (other: FoundCode) => {
        const there = middleOf(other.corners);
        return other.kind === kind && other.text === text && Math.hypot(there.x - middle.x, there.y - middle.y) < longest / 25;
      };
      if (!found.some(isSame)) found.push({ kind, text, corners: placed });
    }
  };

  const inOrder = () => [...found].sort((a, b) => {
    const [here, there] = [middleOf(a.corners), middleOf(b.corners)];
    return Math.abs(here.y - there.y) > longest / 20 ? here.y - there.y : here.x - there.x;
  });

  for (const side of SIDES.filter((each) => each < longest)) {
    const small = shrink(image, side);
    collect(findQrCodes(small), small);
    collect(findBarcodes(small), small);
    if (found.length) onFound?.(inOrder());
  }
  collect(findQrCodes(image), image);
  collect(findBarcodes(image), image);
  for (const side of NOISY_SIDES) {
    if (found.length || side >= longest) continue;
    const tiny = shrink(image, side);
    collect(findQrCodes(tiny), tiny);
    collect(findBarcodes(tiny), tiny);
  }
  if (!found.length) {
    const small = shrink(image, SIDES.at(-1)!);
    collect(findQrCodes(invert(small)), small);
    if (!found.length && longest <= SIDES.at(-1)!) {
      const big = enlarge(image);
      collect(findQrCodes(big), big);
      collect(findBarcodes(big), big);
    }
  }
  return inOrder();
}
