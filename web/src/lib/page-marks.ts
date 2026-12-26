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
}
export interface PdfFont { fontMatrix?: number[] | null; vertical?: boolean }
export interface PageMarks extends PageLines { letters: Letter[] }

interface State {
  matrix: Matrix;
  font: PdfFont;
  size: number;
  letterSpace: number;
  wordSpace: number;
  stretch: number;
  leading: number;
  rise: number;
}
interface Glyph { unicode: string; width: number; isSpace: boolean; vmetric?: number[] | null }

export interface OperatorList { fnArray: readonly number[]; argsArray: readonly unknown[] }
/** 這一頁用到的字型代號。 */
export const fontsIn = ({ fnArray, argsArray }: OperatorList) => [...new Set(fnArray.flatMap((operation, index) => (operation === OPS.setFont ? [(argsArray[index] as [string])[0]] : [])))];

/**
 * 從畫頁面的指令裡找出每個字的位置，以及直線與橫線：畫出來的線、很細的長方形，還有底色的邊。
 * PDF.js 的文字內容會把靠得近的兩欄接成一段，量不出欄位在哪裡，所以自己算。
 */
export function readMarks({ fnArray, argsArray }: OperatorList, view: Matrix, fontOf: (name: string) => PdfFont | undefined): PageMarks {
  const lines: PageLines = { across: [], down: [] };
  const letters: Letter[] = [];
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

  let state: State = { matrix: view, font: {}, size: 0, letterSpace: 0, wordSpace: 0, stretch: 1, leading: 0, rise: 0 };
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
        letters.push({ text: glyph.unicode, x: a * px + c * py + e, y: b * px + d * py + f, width: advance * length, size: height, angle, starts });
        starts = false;
      }
      if (font.vertical) y -= advance + space;
      else x += (advance + space * stretch) * flip;
    }
  };

  fnArray.forEach((operation, index) => {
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
      case OPS.setFont: state = { ...state, font: fontOf(args[0] as string) ?? {}, size: args[1] as number }; break;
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
        const [paint, [data]] = args as [number, [ArrayLike<number> | null]];
        if (data && (FILLS.has(paint) || STROKES.has(paint))) drawPath(paint, data, state.matrix);
      }
    }
  });
  return { across: mergeLines(lines.across), down: mergeLines(lines.down), letters };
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
