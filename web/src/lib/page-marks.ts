import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** 頁面上的一條直線或橫線；`at` 是線的位置，`from` 到 `to` 是長度方向。 */
export interface Line { at: number; from: number; to: number }
export interface PageLines { across: Line[]; down: Line[] }

/** PDF.js 路徑資料裡，每一種筆畫的代號。 */
const DrawOPS = { moveTo: 0, lineTo: 1, curveTo: 2, closePath: 4 };

type Matrix = readonly number[];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (a: Matrix, b: Matrix): Matrix => [
  a[0]! * b[0]! + a[2]! * b[1]!, a[1]! * b[0]! + a[3]! * b[1]!, a[0]! * b[2]! + a[2]! * b[3]!, a[1]! * b[2]! + a[3]! * b[3]!,
  a[0]! * b[4]! + a[2]! * b[5]! + a[4]!, a[1]! * b[4]! + a[3]! * b[5]! + a[5]!,
];
/** 比這個細的長方形是線，單位是點。 */
const THIN = 3;
/** 比這個短的不是格線，可能是字的一部分或裝飾。 */
const SHORT = 4;

const FILLS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const STROKES = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const IMAGES = new Set([
  OPS.shadingFill, OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat,
  OPS.paintImageMaskXObjectGroup, OPS.paintInlineImageXObjectGroup,
]);
/** 不畫文字；指定 `only` 時，其他圖形也不畫。設定位置與裁切範圍的指令都要留著。 */
export function isDrawn({ fnArray, argsArray }: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }, index: number, only?: readonly number[], except?: ReadonlySet<number>): boolean {
  const operation = fnArray[index]!;
  if (operation === OPS.showText) return false;
  if (except?.has(index)) return false;
  if (!only || only.includes(index)) return true;
  const paint = operation === OPS.constructPath ? (argsArray[index] as [number])[0] : null;
  return !IMAGES.has(operation) && (paint === null || !(FILLS.has(paint) || STROKES.has(paint)));
}

type Point = readonly [number, number];
/** 一筆路徑裡的每一段，已經換成頁面上的位置；有曲線的不要。 */
function outlinesOf(data: ArrayLike<number>, matrix: Matrix): Array<{ points: Point[]; closed: boolean }> {
  const found: Array<{ points: Point[]; closed: boolean; curved: boolean }> = [];
  const place = (x: number, y: number): Point => [matrix[0]! * x + matrix[2]! * y + matrix[4]!, matrix[1]! * x + matrix[3]! * y + matrix[5]!];
  for (let at = 0; at < data.length;) {
    const kind = data[at++];
    const last = found.at(-1);
    if (kind === DrawOPS.moveTo) found.push({ points: [place(data[at++]!, data[at++]!)], closed: false, curved: false });
    else if (kind === DrawOPS.lineTo) last?.points.push(place(data[at++]!, data[at++]!));
    else if (kind === DrawOPS.closePath) {
      if (last) last.closed = true;
    } else {
      at += kind === DrawOPS.curveTo ? 6 : 4;
      if (last) last.curved = true;
    }
  }
  return found.filter(({ curved, points }) => !curved && points.length > 1);
}

/** 是不是一個或好幾個正的長方形：沒有曲線，也沒有斜線。 */
function isBox(data: ArrayLike<number>): boolean {
  const outlines = outlinesOf(data, IDENTITY);
  let drawn = 0;
  for (let at = 0; at < data.length; at += data[at] === DrawOPS.curveTo ? 7 : data[at] === DrawOPS.closePath ? 1 : data[at]! < 2 ? 3 : 5) if (data[at] === DrawOPS.moveTo) drawn++;
  return outlines.length === drawn && outlines.every(({ points }) => points.every(([x, y], index) => {
    const [px, py] = points[index - 1] ?? [x, y];
    return Math.abs(x - px) < 0.01 || Math.abs(y - py) < 0.01;
  }));
}

/** 頁面上的一個字：`x`、`y` 是基線的起點，`angle` 是書寫方向。 */
export interface Letter {
  text: string;
  x: number;
  y: number;
  width: number;
  size: number;
  angle: number;
  /** 重新定位之後的第一個字。 */
  starts: boolean;
  /** 後面另外加寬的字距。 */
  space?: number;
  look?: LetterLook;
}
/** 字的樣子；同一段設定畫出來的字共用同一個。 */
export interface LetterLook { font: PdfFont; /** `#rrggbb`；用圖樣或漸層上色時是 null。 */ color: string | null; /** 字型沒有粗體時，加一圈外框當粗體。 */ outlined: boolean; /** 看不到的字：掃描檔辨識出來的文字疊在影像上。 */ hidden?: boolean }
export interface PdfFont { fontMatrix?: number[] | null; vertical?: boolean; bold?: boolean; black?: boolean; italic?: boolean; fallbackName?: string; name?: string }
export interface PageMarks extends PageLines { letters: Letter[] }

export interface Area { left: number; top: number; right: number; bottom: number }
/** 畫在頁面上、不是文字的東西：圖片、直的橫的線、長方形，以及其他形狀。 */
export interface Shape extends Area { kind: 'image' | 'line' | 'box' | 'path'; /** 填滿的顏色，線條是線的顏色；只有外框或用漸層時是 null。 */ color: string | null; /** 圖片原本的寬度，單位是像素。 */ pixels?: number; /** 頁面的第幾個繪圖指令。 */ drawn?: number }
export interface PageContent extends PageMarks { shapes: Shape[] }

interface State {
  matrix: Matrix;
  font: PdfFont;
  size: number;
  letterSpace: number;
  wordSpace: number;
  stretch: number;
  leading: number;
  rise: number;
  look: LetterLook;
  /** 線的顏色。 */
  stroke: string | null;
  clip: Area;
}
const EVERYWHERE: Area = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
/** 只在這個範圍裡看得到的部分；完全看不到時是 null。 */
export function overlap(a: Area, b: Area): Area | null {
  const both = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
  return both.right >= both.left && both.bottom >= both.top ? both : null;
}
/** 長方形經過轉換之後的範圍。 */
function areaOf([left, top, right, bottom]: ArrayLike<number> & Iterable<number>, matrix: Matrix): Area {
  const corners = [[left!, top!], [right!, top!], [left!, bottom!], [right!, bottom!]] as const;
  const [xs, ys] = [corners.map(([x, y]) => matrix[0]! * x + matrix[2]! * y + matrix[4]!), corners.map(([x, y]) => matrix[1]! * x + matrix[3]! * y + matrix[5]!)];
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}
const UNIT = [0, 0, 1, 1];
interface Glyph { unicode: string; width: number; isSpace: boolean; vmetric?: number[] | null }

export interface OperatorList { fnArray: readonly number[]; argsArray: readonly unknown[] }
/** 這一頁用到的字型代號。 */
export const fontsIn = ({ fnArray, argsArray }: OperatorList) => [...new Set(fnArray.flatMap((operation, index) => (operation === OPS.setFont ? [(argsArray[index] as [string])[0]] : [])))];

/**
 * 從畫頁面的指令裡找出每個字的位置，以及直線與橫線：畫出來的線、很細的長方形，還有底色的邊。
 * PDF.js 的文字內容會把靠得近的兩欄接成一段，量不出欄位在哪裡，所以自己算。
 */
export function readMarks({ fnArray, argsArray }: OperatorList, view: Matrix, fontOf: (name: string) => PdfFont | undefined): PageContent {
  const lines: PageLines = { across: [], down: [] };
  const letters: Letter[] = [];
  const shapes: Shape[] = [];
  const add = ([x1, y1]: Point, [x2, y2]: Point) => {
    const [width, height] = [Math.abs(x2 - x1), Math.abs(y2 - y1)];
    if (width >= SHORT && height < width * 0.02 + 0.3) lines.across.push({ at: (y1 + y2) / 2, from: Math.min(x1, x2), to: Math.max(x1, x2) });
    else if (height >= SHORT && width < height * 0.02 + 0.3) lines.down.push({ at: (x1 + x2) / 2, from: Math.min(y1, y2), to: Math.max(y1, y2) });
  };
  const drawPath = (paint: number, data: ArrayLike<number>, matrix: Matrix) => {
    for (const { points, closed } of outlinesOf(data, matrix)) {
      const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
      const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const square = points.length >= 4 && points.every(([x, y]) => (Math.abs(x - left) < 0.3 || Math.abs(x - right) < 0.3) && (Math.abs(y - top) < 0.3 || Math.abs(y - bottom) < 0.3));
      const middle = [(left + right) / 2, (top + bottom) / 2] as const;
      if (square && bottom - top <= THIN && right - left > THIN) add([left, middle[1]], [right, middle[1]]);
      else if (square && right - left <= THIN && bottom - top > THIN) add([middle[0], top], [middle[0], bottom]);
      else if (square) {
        // 底色的邊也當作格線：有些表格用深淺不同的底色分列。
        for (const y of [top, bottom]) add([left, y], [right, y]);
        for (const x of [left, right]) add([x, top], [x, bottom]);
      } else if (STROKES.has(paint)) {
        points.slice(1).forEach((point, at) => add(points[at]!, point));
        if (closed) add(points.at(-1)!, points[0]!);
      }
    }
  };

  let state: State = { matrix: view, font: {}, size: 0, letterSpace: 0, wordSpace: 0, stretch: 1, leading: 0, rise: 0, look: { font: {}, color: '#000000', outlined: false }, stroke: '#000000', clip: EVERYWHERE };
  let clipping = false;
  let current = 0;
  /** 遮罩裡畫的東西看不到。 */
  const groups: boolean[] = [];
  const draw = (kind: Shape['kind'], area: Area, more: Partial<Shape> = {}) => {
    const seen = groups.includes(true) ? null : overlap(area, state.clip);
    if (seen) shapes.push({ kind, color: null, drawn: current, ...more, ...seen });
  };
  const image = (pixels: unknown, ...steps: Matrix[]) => {
    const area = areaOf(UNIT, steps.reduce(multiply, state.matrix));
    // 只看得到一部分的圖片，像素也只算那一部分。
    const shown = overlap(area, state.clip);
    draw('image', area, typeof pixels === 'number' && shown && area.right > area.left ? { pixels: (pixels * (shown.right - shown.left)) / (area.right - area.left) } : {});
  };
  const saved: State[] = [];
  let textMatrix: Matrix = IDENTITY;
  let [x, y, lineX, lineY] = [0, 0, 0, 0];
  let starts = true;
  const move = (dx: number, dy: number) => {
    x = lineX += dx;
    y = lineY += dy;
    starts = true;
  };
  const startAt = (matrix: Matrix) => {
    textMatrix = matrix;
    x = y = lineX = lineY = 0;
    starts = true;
  };
  const write = (glyphs: ReadonlyArray<Glyph | number>) => {
    const { font, size, letterSpace, wordSpace, stretch, rise } = state;
    const [a, b, c, d, e, f] = multiply(state.matrix, textMatrix) as [number, number, number, number, number, number];
    const unit = Math.abs(size) * (font.fontMatrix?.[0] || 0.001);
    const flip = size < 0 ? -1 : 1;
    // 直書時字往下排，方向轉 90 度。
    const along = font.vertical ? [-c, -d] as const : [a * flip, b * flip] as const;
    const length = Math.hypot(...along);
    const height = Math.abs(size) * (font.vertical ? Math.hypot(a, b) : Math.hypot(c, d));
    const angle = (Math.atan2(along[1], along[0]) * 180) / Math.PI;
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        const shift = (-glyph * Math.abs(size)) / 1000;
        if (font.vertical) y += shift;
        else x += shift * stretch * flip;
        continue;
      }
      const space = letterSpace + (glyph.isSpace ? wordSpace : 0);
      const advance = font.vertical ? Math.abs((glyph.vmetric?.[0] ?? 1000) * unit) : glyph.width * unit * stretch;
      if (glyph.unicode) {
        const [px, py] = [x, y + rise];
        letters.push({ text: glyph.unicode, x: a * px + c * py + e, y: b * px + d * py + f, width: advance * length, size: height, angle, starts, space: space * (font.vertical ? 1 : stretch) * length, look: state.look });
        starts = false;
      }
      if (font.vertical) y -= advance + space;
      else x += (advance + space * stretch) * flip;
    }
  };

  fnArray.forEach((operation, index) => {
    current = index;
    const args = (argsArray[index] ?? []) as unknown[];
    const [value] = args as number[];
    switch (operation) {
      case OPS.save: saved.push(state); break;
      case OPS.restore: state = saved.pop() ?? state; break;
      case OPS.transform: state = { ...state, matrix: multiply(state.matrix, args as number[]) }; break;
      case OPS.paintFormXObjectBegin:
        saved.push(state);
        if (args[0]) state = { ...state, matrix: multiply(state.matrix, args[0] as number[]) };
        break;
      case OPS.paintFormXObjectEnd: state = saved.pop() ?? state; break;
      case OPS.setFont: {
        const font = fontOf(args[0] as string) ?? {};
        state = { ...state, font, size: args[1] as number, look: { ...state.look, font } };
        break;
      }
      case OPS.setTextRenderingMode: state = { ...state, look: { ...state.look, outlined: value === 2, hidden: value === 3 || value === 7 } }; break;
      case OPS.setFillRGBColor: state = { ...state, look: { ...state.look, color: args[0] as string } }; break;
      case OPS.setStrokeRGBColor: state = { ...state, stroke: args[0] as string }; break;
      case OPS.setStrokeColorN: case OPS.setStrokeTransparent: state = { ...state, stroke: null }; break;
      case OPS.setFillColorN: case OPS.setFillTransparent: state = { ...state, look: { ...state.look, color: null } }; break;
      case OPS.beginGroup: groups.push(Boolean((args[0] as { smask?: unknown } | undefined)?.smask)); break;
      case OPS.endGroup: groups.pop(); break;
      case OPS.clip: case OPS.eoClip: clipping = true; break;
      case OPS.shadingFill: draw('box', state.clip); break;
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintImageMaskXObject: case OPS.paintSolidColorImageMask:
        image(typeof value === 'object' ? (value as { width?: number } | null)?.width : args[1]);
        break;
      case OPS.paintImageXObjectRepeat: case OPS.paintImageMaskXObjectRepeat: {
        const [, scaleX, skewX, skewY, scaleY] = operation === OPS.paintImageXObjectRepeat ? [0, args[1], 0, 0, args[2]] as number[] : args as number[];
        const places = args.at(-1) as ArrayLike<number>;
        for (let at = 0; at < places.length; at += 2) image(undefined, [scaleX!, skewX!, skewY!, scaleY!, places[at]!, places[at + 1]!]);
        break;
      }
      case OPS.paintImageMaskXObjectGroup: case OPS.paintInlineImageXObjectGroup:
        for (const { transform } of args.at(-1) as Array<{ transform: Matrix }>) image(undefined, transform);
        break;
      case OPS.setCharSpacing: state = { ...state, letterSpace: value! }; break;
      case OPS.setWordSpacing: state = { ...state, wordSpace: value! }; break;
      case OPS.setHScale: state = { ...state, stretch: value! / 100 }; break;
      case OPS.setLeading: state = { ...state, leading: value! }; break;
      case OPS.setTextRise: state = { ...state, rise: value! }; break;
      case OPS.beginText: startAt(IDENTITY); break;
      case OPS.setTextMatrix: startAt(args[0] as number[]); break;
      case OPS.moveText: move(value!, args[1] as number); break;
      case OPS.setLeadingMoveText:
        state = { ...state, leading: -(args[1] as number) };
        move(value!, args[1] as number);
        break;
      case OPS.nextLine: move(0, -state.leading); break;
      case OPS.showText: write(args[0] as Array<Glyph | number>); break;
      case OPS.constructPath: {
        const [paint, [data], bounds] = args as [number, [ArrayLike<number> | null], (ArrayLike<number> & Iterable<number>) | null];
        const painted = FILLS.has(paint) || STROKES.has(paint);
        if (data && painted) drawPath(paint, data, state.matrix);
        if (data && bounds) {
          const area = areaOf(bounds, state.matrix);
          if (painted) {
            const thin = Math.min(area.right - area.left, area.bottom - area.top) <= THIN;
            draw(thin ? 'line' : isBox(data) ? 'box' : 'path', area, { color: FILLS.has(paint) ? state.look.color : thin ? state.stroke : null });
          }
          if (clipping) state = { ...state, clip: overlap(state.clip, area) ?? { left: 0, top: 0, right: -1, bottom: -1 } };
        }
        clipping = false;
      }
    }
  });
  return { across: mergeLines(lines.across), down: mergeLines(lines.down), letters, shapes };
}

/** 同一條線常常分成好幾段畫，或重複畫兩次；接成一條。 */
export function mergeLines(lines: readonly Line[], slack = 1.5): Line[] {
  const groups: Line[][] = [];
  for (const line of [...lines].sort((a, b) => a.at - b.at)) {
    const last = groups.at(-1);
    if (last && line.at - last[0]!.at <= slack) last.push(line);
    else groups.push([line]);
  }
  return groups.flatMap((group) => {
    const joined: Line[] = [];
    for (const line of group.sort((a, b) => a.from - b.from)) {
      const last = joined.at(-1);
      if (last && line.from - last.to <= 2) last.to = Math.max(last.to, line.to);
      else joined.push({ ...line });
    }
    return joined;
  });
}

/** 線在 `from` 到 `to` 這一段，蓋住了多少比例。 */
export function covered(lines: readonly Line[], at: number, from: number, to: number, slack = 2): number {
  let sum = 0;
  for (const line of lines) if (Math.abs(line.at - at) <= slack) sum += Math.max(0, Math.min(line.to, to) - Math.max(line.from, from));
  return sum / Math.max(0.01, to - from);
}

/** 文字轉了 90 度的倍數時，線用同樣的方法轉成正的；見 `placeWords`。 */
export function turnLines({ across, down }: PageLines, turn: number): PageLines {
  const mirror = ({ at, from, to }: Line, flipAt: boolean, flipAlong: boolean): Line => ({ at: flipAt ? -at : at, from: flipAlong ? -to : from, to: flipAlong ? -from : to });
  if (turn === 90) return { across: down.map((line) => mirror(line, true, false)), down: across.map((line) => mirror(line, false, true)) };
  if (turn === 270) return { across: down.map((line) => mirror(line, false, true)), down: across.map((line) => mirror(line, true, false)) };
  if (turn === 180) return { across: across.map((line) => mirror(line, true, true)), down: down.map((line) => mirror(line, true, true)) };
  return { across: [...across], down: [...down] };
}
