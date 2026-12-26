import { contrastRatio, luminance } from './color';
import type { QrCode } from './qr-code';

export interface QrLook {
  color: string;
  /** null 是透明。 */
  background: string | null;
  /** 四周留白幾格；標準是 4 格。 */
  margin: number;
}

/** 中間的商標，會等比例放進留給它的位置。 */
export interface QrLogo {
  image: CanvasImageSource;
  width: number;
  height: number;
}

interface Hole {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 商標最多占一邊的幾成；再大就不好看，也難掃。 */
const LOGO_MAX_SHARE = 0.3;
/** 蓋掉的部分最多用掉幾成的修正能力，剩下的留給髒污與反光。 */
const LOGO_MAX_DAMAGE = 0.6;
/** 商標與周圍格子的距離。 */
const LOGO_GAP = 0.5;

/** 圖片一格是幾 px；取整數，邊緣才會銳利。 */
export function qrScale(size: number, margin: number, wanted: number): number {
  return Math.max(1, Math.round(wanted / (size + margin * 2)));
}

/** 商標可以蓋掉的範圍：在還掃得出來的前提下盡量大。放不下時是 null。 */
export function logoHole(qr: QrCode, ratio: number): Hole | null {
  let best: Hole | null = null;
  // 一邊的格數一定是奇數，挖掉奇數格才會置中。
  for (let long = 3; long <= qr.size * LOGO_MAX_SHARE; long += 2) {
    const other = Math.max(1, Math.round((long * Math.min(ratio, 1 / ratio) - 1) / 2) * 2 + 1);
    const [width, height] = ratio >= 1 ? [long, other] : [other, long];
    const hole = { x: (qr.size - width) / 2, y: (qr.size - height) / 2, width, height };
    const damaged = new Map<number, Set<number>>();
    for (let y = hole.y; y < hole.y + height; y++) {
      for (let x = hole.x; x < hole.x + width; x++) {
        const at = qr.codewordAt(x, y);
        if (at) damaged.set(at.block, (damaged.get(at.block) ?? new Set()).add(at.index));
      }
    }
    if (Math.max(0, ...[...damaged.values()].map(({ size }) => size)) > qr.correctable * LOGO_MAX_DAMAGE) break;
    best = hole;
  }
  return best;
}

const inHole = (hole: Hole | null, x: number, y: number) => (
  !!hole && x >= hole.x && y >= hole.y && x < hole.x + hole.width && y < hole.y + hole.height
);

/** 每一列連在一起的深色格子。 */
export function darkRuns(qr: QrCode, hole: Hole | null): Array<{ x: number; y: number; length: number }> {
  const runs = [];
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      const from = x;
      while (qr.isDark(x, y) && !inHole(hole, x, y)) x++;
      if (x > from) runs.push({ x: from, y, length: x - from });
    }
  }
  return runs;
}

function logoBox(hole: Hole, ratio: number) {
  const [width, height] = [hole.width - LOGO_GAP * 2, hole.height - LOGO_GAP * 2];
  const [fitWidth, fitHeight] = width / height > ratio ? [height * ratio, height] : [width, width / ratio];
  return { x: hole.x + (hole.width - fitWidth) / 2, y: hole.y + (hole.height - fitHeight) / 2, width: fitWidth, height: fitHeight };
}

export function drawQr(canvas: HTMLCanvasElement | OffscreenCanvas, qr: QrCode, look: QrLook, scale: number, logo: QrLogo | null): void {
  const { color, background, margin } = look;
  canvas.width = canvas.height = (qr.size + margin * 2) * scale;
  const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new Error('瀏覽器無法繪製圖片');
  if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  const ratio = logo ? logo.width / logo.height : 1;
  const hole = logo && logoHole(qr, ratio);
  context.fillStyle = color;
  for (const { x, y, length } of darkRuns(qr, hole)) context.fillRect((margin + x) * scale, (margin + y) * scale, length * scale, scale);
  if (logo && hole) {
    const box = logoBox(hole, ratio);
    context.imageSmoothingQuality = 'high';
    context.drawImage(logo.image, (margin + box.x) * scale, (margin + box.y) * scale, box.width * scale, box.height * scale);
  }
}

export async function qrPng(qr: QrCode, look: QrLook, scale: number, logo: QrLogo | null): Promise<File> {
  const canvas = new OffscreenCanvas(1, 1);
  drawQr(canvas, qr, look, scale, logo);
  return new File([await canvas.convertToBlob({ type: 'image/png' })], 'qr-code.png', { type: 'image/png' });
}

/** `logoUrl`：商標的 data URL，SVG 要能單獨使用，不能連到別的檔案。 */
export function qrSvg(qr: QrCode, look: QrLook, scale: number, logo: { url: string; ratio: number } | null): File {
  const { color, background, margin } = look;
  const total = qr.size + margin * 2;
  const hole = logo && logoHole(qr, logo.ratio);
  const path = darkRuns(qr, hole).map(({ x, y, length }) => `M${margin + x} ${margin + y}h${length}v1h-${length}z`).join('');
  const box = logo && hole && logoBox(hole, logo.ratio);
  const text = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${total * scale}" height="${total * scale}" viewBox="0 0 ${total} ${total}">`,
    background && `<path fill="${background}" d="M0 0h${total}v${total}H0z"/>`,
    `<path fill="${color}" shape-rendering="crispEdges" d="${path}"/>`,
    box && `<image x="${margin + box.x}" y="${margin + box.y}" width="${box.width}" height="${box.height}" href="${logo.url}"/>`,
    '</svg>',
  ].filter(Boolean).join('');
  return new File([text], 'qr-code.svg', { type: 'image/svg+xml' });
}

/** 顏色會不會讓手機掃不到；沒問題時是空字串。 */
export function colorProblem({ color, background }: QrLook): string {
  if (!background) {
    return luminance(color) > 0.4 ? '這個顏色太淺，放在白底上會掃不到，請換深一點的顏色。' : '';
  }
  if (contrastRatio(color, background) < 3) return '兩個顏色太接近，手機可能掃不到，請讓深淺差更多。';
  return luminance(color) > luminance(background) ? '背景比圖案深，有些手機掃不到，建議用淺色背景配深色圖案。' : '';
}
