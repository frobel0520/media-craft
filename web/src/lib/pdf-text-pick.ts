import type { Box } from './crop-box';
import type { Point } from './retouch';

/** 頁面上的一小段橫排文字。單位是點，左上角為原點。 */
export interface TextRun {
  box: Box;
  /** 每個字左右兩邊的位置，比字數多一個。 */
  edges: number[];
}

/** 依每個字的寬度排好；`widthOf` 只看比例，加起來會剛好是整段的寬度。頭尾的空白不算。 */
export function toRun(text: string, box: Box, widthOf: (letter: string) => number): TextRun {
  const letters = Array.from(text);
  const widths = letters.map(widthOf);
  const total = widths.reduce((sum, width) => sum + width, 0) || 1;
  let done = 0;
  const all = [box.x, ...widths.map((width) => box.x + (box.width * (done += width)) / total)];
  const lead = letters.length - Array.from(text.trimStart()).length;
  const edges = all.slice(lead, lead + Array.from(text.trim()).length + 1);
  return { box: { ...box, x: edges[0], width: edges.at(-1)! - edges[0] }, edges };
}

/** 差一行比差幾個字重要，按在行與行之間時才會選到同一欄最近的那一行。 */
const LINE_WEIGHT = 10;

/** 離這個位置最近的字和字中間，像文字編輯器的游標。 */
function caretAt(runs: readonly TextRun[], { x, y }: Point): { run: number; edge: number } {
  let run = 0;
  let nearest = Infinity;
  runs.forEach(({ box }, index) => {
    const away = Math.max(box.y - y, 0, y - box.y - box.height) * LINE_WEIGHT + Math.max(box.x - x, 0, x - box.x - box.width);
    if (away < nearest) [run, nearest] = [index, away];
  });
  const { edges } = runs[run];
  const edge = edges.reduce((best, at, index) => (Math.abs(at - x) < Math.abs(edges[best] - x) ? index : best), 0);
  return { run, edge };
}

/** 從 `from` 選到 `to` 的文字，照文件裡的順序；同一行接在一起，每一行一塊。 */
export function pickText(runs: readonly TextRun[], from: Point, to: Point): Box[] {
  if (!runs.length) return [];
  const [a, b] = [caretAt(runs, from), caretAt(runs, to)].sort((one, other) => one.run - other.run || one.edge - other.edge);
  const lines: Box[] = [];
  for (let index = a.run; index <= b.run; index++) {
    const { box: { y, height }, edges } = runs[index];
    const left = edges[index === a.run ? a.edge : 0];
    const right = edges[index === b.run ? b.edge : edges.length - 1];
    if (right <= left) continue;
    const last = lines.at(-1);
    const shared = last ? Math.min(last.y + last.height, y + height) - Math.max(last.y, y) : 0;
    const gap = last ? left - last.x - last.width : 0;
    if (last && shared > Math.min(last.height, height) / 2 && gap < Math.max(last.height, height) * 1.5 && gap > -height) {
      const [top, bottom] = [Math.min(last.y, y), Math.max(last.y + last.height, y + height)];
      const end = Math.max(last.x + last.width, right);
      lines[lines.length - 1] = { x: Math.min(last.x, left), y: top, width: end - Math.min(last.x, left), height: bottom - top };
    } else lines.push({ x: left, y, width: right - left, height });
  }
  return lines;
}
