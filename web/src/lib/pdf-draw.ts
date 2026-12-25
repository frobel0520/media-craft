import { drawObject, PDFName, PDFString, popGraphicsState, pushGraphicsState, type PDFDocument, type PDFPage } from 'pdf-lib';
import { drawShape, type Pen } from './annotate';
import type { Box } from './crop-box';
import { isSheer, type PdfDrawing } from './pdf-drawing';
import { areaOf, normalize } from './pdf-page-box';
import { editPdf } from './pdf-stamp';
import { settleWidgets } from './pdf-widgets';
import type { Point } from './retouch';

const tidy = (value: number) => String(Math.round(value * 1000) / 1000);
const toRgb = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16) / 255);

/** 把畫布的動作寫成 PDF 的指令。 */
class PdfPen implements Pen {
  lineWidth = 1;
  lineCap: CanvasLineCap = 'round';
  lineJoin: CanvasLineJoin = 'round';
  fillStyle: Pen['fillStyle'] = '#000000';
  strokeStyle: Pen['strokeStyle'] = '#000000';
  readonly lines: string[] = [];
  private path: string[] = [];
  private at: Point = { x: 0, y: 0 };

  private step(operator: string, ...points: number[]) {
    this.path.push([...points.map(tidy), operator].join(' '));
    this.at = { x: points.at(-2)!, y: points.at(-1)! };
  }
  beginPath() { this.path = []; }
  moveTo(x: number, y: number) { this.step('m', x, y); }
  lineTo(x: number, y: number) { this.step('l', x, y); }
  quadraticCurveTo(viaX: number, viaY: number, x: number, y: number) {
    const toward = (from: number, via: number) => from + (via - from) * (2 / 3);
    this.step('c', toward(this.at.x, viaX), toward(this.at.y, viaY), toward(x, viaX), toward(y, viaY), x, y);
  }
  /** 只畫整圈，四段曲線就和圓幾乎一樣。 */
  ellipse(x: number, y: number, across: number, down: number) {
    const [a, b] = [across * 0.5523, down * 0.5523];
    this.step('m', x + across, y);
    this.step('c', x + across, y + b, x + a, y + down, x, y + down);
    this.step('c', x - a, y + down, x - across, y + b, x - across, y);
    this.step('c', x - across, y - b, x - a, y - down, x, y - down);
    this.step('c', x + a, y - down, x + across, y - b, x + across, y);
    this.closePath();
  }
  closePath() { this.path.push('h'); }
  stroke() {
    this.lines.push([...toRgb(String(this.strokeStyle)).map(tidy), 'RG', tidy(this.lineWidth), 'w'].join(' '), ...this.path, 'S');
  }
  fill() {
    this.lines.push([...toRgb(String(this.fillStyle)).map(tidy), 'rg'].join(' '), ...this.path, 'f');
  }
  strokeRect(x: number, y: number, width: number, height: number) { this.rectangle(x, y, width, height, () => this.stroke()); }
  fillRect(x: number, y: number, width: number, height: number) { this.rectangle(x, y, width, height, () => this.fill()); }
  private rectangle(x: number, y: number, width: number, height: number, finish: () => void) {
    this.path = [`${[x, y, width, height].map(tidy).join(' ')} re`];
    finish();
    this.path = [];
  }
}

type Matrix = [number, number, number, number, number, number];

/** 畫面上的位置換成 PDF 的座標（左下角為原點，還沒旋轉的紙張）。 */
export function sheetMatrix({ x, y, width, height }: Box, rotation: number): Matrix {
  const [right, top] = [x + width, y + height];
  const turns: Record<number, Matrix> = {
    0: [1, 0, 0, -1, x, top], 90: [0, 1, 1, 0, x, y], 180: [-1, 0, 0, 1, right, y], 270: [0, -1, -1, 0, right, top],
  };
  return turns[((rotation % 360) + 360) % 360] ?? turns[0];
}

const onPaper = ([a, b, c, d, e, f]: Matrix, { x, y }: Point): Point => ({ x: a * x + c * y + e, y: b * x + d * y + f });

/** 畫到的範圍，包含線條的粗細。 */
function reachOf(item: PdfDrawing): Box {
  const points: Point[] = item.kind === 'arrow' ? [item.from, item.to]
    : 'points' in item ? item.points
      : (item.kind === 'lines' ? item.boxes : [item.box]).flatMap(({ x, y, width, height }) => [{ x, y }, { x: x + width, y: y + height }]);
  const spare = item.kind === 'lines' ? 0.5 : item.size * (item.kind === 'arrow' ? 2.5 : 0.5) + 0.5;
  const edge = (pick: (point: Point) => number, choose: (a: number, b: number) => number) => points.map(pick).reduce((a, b) => choose(a, b));
  const [left, top] = [edge(({ x }) => x, Math.min) - spare, edge(({ y }) => y, Math.min) - spare];
  const [right, bottom] = [edge(({ x }) => x, Math.max) + spare, edge(({ y }) => y, Math.max) + spare];
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const LINE_NAMES = { highlight: 'Highlight', underline: 'Underline', strike: 'StrikeOut' } as const;

/** 註解的種類與形狀。軟體用它知道這是螢光筆還是箭頭，才能選取、改顏色或刪除。 */
function describe(item: PdfDrawing, matrix: Matrix) {
  const flat = (points: Point[]) => points.flatMap((point) => {
    const { x, y } = onPaper(matrix, point);
    return [x, y];
  });
  const BS = { Type: 'Border', W: item.size, S: 'S' };
  if (item.kind === 'lines') {
    // 四個角的順序照 Adobe 的寫法：左上、右上、左下、右下。
    const QuadPoints = item.boxes.flatMap(({ x, y, width, height }) => flat([
      { x, y }, { x: x + width, y }, { x, y: y + height }, { x: x + width, y: y + height },
    ]));
    return { Subtype: LINE_NAMES[item.style], QuadPoints };
  }
  if (item.kind === 'arrow') return { Subtype: 'Line', L: flat([item.from, item.to]), LE: ['None', 'ClosedArrow'], IC: toRgb(item.color), BS };
  if ('points' in item) return { Subtype: 'Ink', InkList: [flat(item.points)], BS };
  return { Subtype: item.kind === 'box' ? 'Square' : 'Circle', BS };
}

function drawOnPage(document: PDFDocument, page: PDFPage, items: readonly PdfDrawing[], fixed: boolean) {
  const { context } = document;
  const matrix = sheetMatrix(areaOf(page), page.getRotation().angle);
  const placed = items.map((item) => {
    const reach = reachOf(item);
    const pen = new PdfPen();
    drawShape(pen, item);
    const content = ['1 J 1 j', ...(isSheer(item) ? ['/Sheer gs'] : []), ...pen.lines].join('\n');
    const look = context.register(context.flateStream(content, {
      Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [reach.x, reach.y, reach.x + reach.width, reach.y + reach.height], Matrix: matrix,
      Resources: isSheer(item) ? { ExtGState: { Sheer: { Type: 'ExtGState', BM: 'Multiply' } } } : {},
    }));
    const [from, to] = [onPaper(matrix, reach), onPaper(matrix, { x: reach.x + reach.width, y: reach.y + reach.height })];
    return { item, look, rect: normalize({ x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y }) };
  });
  if (fixed) {
    settleWidgets(document, page, placed.map(({ rect }) => rect));
    for (const { look } of placed) page.pushOperators(pushGraphicsState(), drawObject(page.node.newXObject('Drawn', look)), popGraphicsState());
    return;
  }
  for (const { item, look, rect } of placed) {
    const { x, y, width, height } = rect;
    const annotation = context.obj({
      Type: 'Annot', Rect: [x, y, x + width, y + height], C: toRgb(item.color), F: 4, P: page.ref, AP: { N: look }, ...describe(item, matrix),
    });
    // 沒有內容也要有這一欄，有些軟體才會列在註解清單裡。
    annotation.set(PDFName.of('Contents'), PDFString.of(''));
    page.node.addAnnot(context.register(annotation));
  }
}

/** 在頁面上畫重點與記號。`fixed` 時直接畫進頁面，不然就存成別的軟體也能改、能刪的註解。 */
export function drawPdf(file: File, items: readonly PdfDrawing[], fixed: boolean) {
  return editPdf(file, async (document, pages) => {
    // 螢光筆墊在最下面，和畫面上一樣。
    const ordered = [...items.filter(isSheer), ...items.filter((item) => !isSheer(item))];
    for (const index of new Set(items.map(({ page }) => page))) {
      drawOnPage(document, pages[index], ordered.filter(({ page }) => page === index), fixed);
    }
  });
}
