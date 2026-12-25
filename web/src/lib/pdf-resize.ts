import {
  clip, concatTransformationMatrix, endPath, popGraphicsState, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream,
  pushGraphicsState, rectangle, type PDFContext, type PDFObject, type PDFPage,
} from 'pdf-lib';
import { areaOf, shownSize } from './pdf-page-box';
import { planPaper, type PaperOptions } from './pdf-paper';
import { RESOURCES } from './pdf-resources';
import { editPdf } from './pdf-stamp';

const name = (value: string) => PDFName.of(value);
const PATTERN = name('Pattern');
const MATRIX = name('Matrix');
const CONTENTS = name('Contents');

/** 放大幾倍，再往右、往上移多少點。 */
interface Move { scale: number; x: number; y: number }

const numberOf = (value: PDFObject | undefined, fallback: number) => (value instanceof PDFNumber ? value.asNumber() : fallback);
/** 照 x、y、x、y… 的順序換算；`null` 之類不是數字的留著。 */
function movePoints(points: PDFArray, { scale, x, y }: Move) {
  for (let at = 0; at < points.size(); at++) {
    const value = points.lookup(at);
    if (value instanceof PDFNumber) points.set(at, PDFNumber.of(value.asNumber() * scale + (at % 2 ? y : x)));
  }
}

/** 底紋與漸層的位置是照整頁算的，不會跟著內容縮放，要另外改；共用的不能直接改。 */
function movePatterns(page: PDFPage, { scale, x, y }: Move, made: Map<string, PDFRef>) {
  const { node } = page;
  const { context } = node;
  const resources = node.Resources();
  const patterns = resources?.lookup(PATTERN);
  if (!resources || !(patterns instanceof PDFDict)) return;
  const own = patterns.clone();
  for (const [key, entry] of patterns.entries()) {
    const pattern = context.lookup(entry);
    const old = pattern instanceof PDFRawStream ? pattern.dict : pattern;
    if (!(old instanceof PDFDict)) continue;
    const id = entry instanceof PDFRef ? `${entry.tag}/${scale}/${x}/${y}` : '';
    let moved = made.get(id);
    if (!moved) {
      const dict = old.clone();
      const matrix = dict.lookup(MATRIX);
      const [a, b, c, d, e, f] = [1, 0, 0, 1, 0, 0].map((value, at) => numberOf(matrix instanceof PDFArray ? matrix.lookup(at) : undefined, value));
      dict.set(MATRIX, context.obj([a * scale, b * scale, c * scale, d * scale, e * scale + x, f * scale + y]));
      moved = context.register(pattern instanceof PDFRawStream ? PDFRawStream.of(dict, pattern.contents) : dict);
      if (id) made.set(id, moved);
    }
    own.set(key, moved);
  }
  const changed = resources.clone();
  changed.set(PATTERN, own);
  node.set(RESOURCES, changed);
}

/** 連結、註解與表單欄位的位置。外觀會自動跟著範圍縮放。 */
function moveAnnotations(page: PDFPage, move: Move, done: Set<PDFDict>) {
  const { node } = page;
  const notes = node.lookup(name('Annots'));
  for (const entry of notes instanceof PDFArray ? notes.asArray() : []) {
    const note = node.context.lookup(entry);
    if (!(note instanceof PDFDict) || done.has(note)) continue;
    done.add(note);
    for (const key of ['Rect', 'QuadPoints', 'Vertices', 'L', 'CL']) {
      const points = note.lookup(name(key));
      if (points instanceof PDFArray) movePoints(points, move);
    }
    const strokes = note.lookup(name('InkList'));
    for (const stroke of strokes instanceof PDFArray ? strokes.asArray() : []) {
      const points = node.context.lookup(stroke);
      if (points instanceof PDFArray) movePoints(points, move);
    }
    const inset = note.lookup(name('RD'));
    if (inset instanceof PDFArray) movePoints(inset, { ...move, x: 0, y: 0 });
  }
}

/** 每種目的地後面接的數字是左右（x）還是上下（y）。 */
const TARGETS = new Map([['XYZ', 'xy'], ['FitH', 'y'], ['FitBH', 'y'], ['FitV', 'x'], ['FitBV', 'x'], ['FitR', 'xyxy']].map(([key, axes]) => [name(key), axes]));

/** 書籤與連結會跳到頁面上的某個位置，跟著改才會跳到同一段。 */
function moveTargets(context: PDFContext, moves: ReadonlyMap<PDFRef, Move>) {
  function visit(value: PDFObject) {
    if (value instanceof PDFStream) return visit(value.dict);
    if (value instanceof PDFDict) return value.values().forEach(visit);
    if (!(value instanceof PDFArray)) return;
    const [target, way] = [value.size() > 1 ? value.get(0) : undefined, value.size() > 1 ? value.get(1) : undefined];
    const move = target instanceof PDFRef ? moves.get(target) : undefined;
    const axes = way instanceof PDFName ? TARGETS.get(way) : undefined;
    if (!move || !axes) return value.asArray().forEach(visit);
    for (const [index, axis] of [...axes].entries()) {
      const at = index + 2;
      const number = at < value.size() ? value.lookup(at) : undefined;
      if (number instanceof PDFNumber) value.set(at, PDFNumber.of(number.asNumber() * move.scale + move[axis as 'x' | 'y']));
    }
  }
  for (const [, value] of context.enumerateIndirectObjects()) visit(value);
}

/** 把每一頁放到同一種紙上。文字、連結、書籤與表單都保留，只是跟著放大或縮小。 */
export function resizePdf(file: File, options: PaperOptions) {
  return editPdf(file, async ({ context }, pages) => {
    const moves = new Map<PDFRef, Move>();
    const patterns = new Map<string, PDFRef>();
    const notes = new Set<PDFDict>();
    /** 有的 PDF 用自訂的單位，不是一點。 */
    const units = pages.map(({ node }) => numberOf(node.lookup(name('UserUnit')), 1));
    const sizes = pages.map((page, index) => {
      const { width, height } = shownSize(page);
      return { width: width * units[index], height: height * units[index] };
    });
    for (const [index, page] of pages.entries()) {
      const plan = planPaper(sizes[index], sizes[0], options);
      if (!plan || moves.has(page.ref)) continue;
      const { node } = page;
      const area = areaOf(page);
      const sideways = Math.abs(page.getRotation().angle % 180) === 90;
      const [width, height] = sideways ? [plan.sheet.height, plan.sheet.width] : [plan.sheet.width, plan.sheet.height];
      const scale = (plan.box.width / sizes[index].width) * units[index];
      // 內容放在正中間，所以轉幾度都一樣算。
      const move = { scale, x: (width - area.width * scale) / 2 - area.x * scale, y: (height - area.height * scale) / 2 - area.y * scale };
      moves.set(page.ref, move);
      const contents = node.get(CONTENTS);
      const streams = node.lookup(CONTENTS);
      if (contents) {
        const start = context.contentStream([
          pushGraphicsState(),
          concatTransformationMatrix(scale, 0, 0, scale, move.x, move.y),
          // 裁切掉的內容還在，紙變大後不能露出來。
          rectangle(area.x, area.y, area.width, area.height), clip(), endPath(),
          pushGraphicsState(),
        ]);
        const end = context.contentStream([popGraphicsState(), popGraphicsState()]);
        // 好幾頁可能共用同一份清單，所以另外做一份。
        node.set(CONTENTS, context.obj([context.register(start), ...(streams instanceof PDFArray ? streams.asArray() : [contents]), context.register(end)]));
      }
      movePatterns(page, move, patterns);
      moveAnnotations(page, move, notes);
      for (const key of ['BleedBox', 'TrimBox', 'ArtBox', 'UserUnit', 'Thumb']) node.delete(name(key));
      page.setMediaBox(0, 0, width, height);
      page.setCropBox(0, 0, width, height);
    }
    moveTargets(context, moves);
  });
}
