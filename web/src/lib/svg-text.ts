import { fitCurve } from './fit-curve';
import { withSvgImage } from './rasterize-svg';
import { multiply, Path, type Bounds, type Matrix } from './svg-path';
import { linesOf, type Rgb, type SceneNode, type TextJob } from './svg-scene';
import type { HiddenText } from './svg-pdf';
import { traceOutlines } from './trace-outline';

const SVG = 'http://www.w3.org/2000/svg';
/** 決定字怎麼排的樣式；顏色另外處理。 */
const STYLES = [
  'font-family', 'font-size', 'font-size-adjust', 'font-stretch', 'font-style', 'font-weight', 'font-kerning', 'font-optical-sizing', 'font-feature-settings', 'font-variation-settings',
  'font-variant-caps', 'font-variant-ligatures', 'font-variant-numeric', 'font-variant-position', 'font-variant-east-asian', 'letter-spacing', 'word-spacing', 'text-anchor', 'dominant-baseline',
  'alignment-baseline', 'baseline-shift', 'writing-mode', 'text-orientation', 'direction', 'unicode-bidi', 'text-decoration-style', 'white-space', 'display',
];
/** 字先畫成一個字至少這麼多 px 再描邊；愈大愈準，也愈慢。 */
const LETTER = 110;
/** 很大的字至少放大這麼多倍。 */
const LEAST_SCALE = 2;
const MAX_PIXELS = 36_000_000;
const MAX_SIDE = 12_000;
const TRACE = { line: 0.2, bow: 0.08, curve: 0.16, shortest: 8, reach: 4, relax: 0 };

/** 把 SVG 畫到這麼大的畫布上。 */
export const paintSvg = (source: string, width: number, height: number) => withSvgImage(source, (image) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('瀏覽器無法繪製圖片');
  context.drawImage(image, 0, 0, width, height);
  return context;
});

export interface PlainText {
  /** 只有這段文字的 SVG 內容，樣式都寫在裡面。 */
  text: Element;
  /** 文字沿著走的路徑。 */
  defs: Element | null;
  /** 原本的每一段對應到複製品的哪一段。 */
  copies: Map<Element, Element>;
}

/** 複製一份不靠外面的樣式也長得一樣的文字。 */
export function copyText(element: Element, styleOf: (element: Element) => CSSStyleDeclaration, find: (id: string) => Element | null): PlainText {
  const document = element.ownerDocument;
  const text = element.cloneNode(true) as SVGElement;
  const originals = [element, ...element.querySelectorAll('*')];
  const twins = [text, ...text.querySelectorAll<SVGElement>('*')];
  const copies = new Map<Element, Element>();
  let defs: Element | null = null;
  originals.forEach((original, index) => {
    const twin = twins[index]!;
    copies.set(original, twin);
    const style = styleOf(original);
    for (const name of ['class', 'style', 'id', 'transform', 'clip-path', 'mask', 'filter', 'opacity']) twin.removeAttribute(name);
    for (const name of STYLES) {
      const value = style.getPropertyValue(name);
      if (value) twin.style.setProperty(name, value);
    }
    twin.style.setProperty('text-decoration-line', linesOf(original, element, styleOf) || 'none');
    if (original.localName !== 'textPath') return;
    const target = find((original.getAttribute('href') ?? original.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '').replace(/^#/, ''));
    if (!target) return;
    defs ??= document.createElementNS(SVG, 'defs');
    const path = target.cloneNode(true) as Element;
    path.id = `path-${defs.children.length}`;
    defs.append(path);
    twin.setAttribute('href', `#${path.id}`);
  });
  return { text, defs, copies };
}

interface Ink { alpha: Uint8Array; left: number; top: number; width: number; height: number; /** 有顏色的像素（表情符號）不能描成單色的外框。 */ colorful: boolean }

/** 有畫東西的範圍，四周留 1 px；什麼都沒有時回傳 null。 */
function readInk({ data, width, height }: ImageData): Ink | null {
  let [left, top, right, bottom, colorful] = [width, height, -1, -1, false];
  for (let row = 0, at = 0; row < height; row++) {
    for (let column = 0; column < width; column++, at += 4) {
      if (data[at + 3]! < 128) continue;
      if (column < left) left = column;
      if (column > right) right = column;
      if (row < top) top = row;
      bottom = row;
      if (data[at]! + data[at + 1]! + data[at + 2]! > 60) colorful = true;
    }
  }
  if (right < 0) return null;
  [left, top] = [left - 1, top - 1];
  const size = { left, top, width: right - left + 2, height: bottom - top + 2 };
  const alpha = new Uint8Array(size.width * size.height);
  for (let row = Math.max(0, -top); row < size.height && row + top < height; row++) {
    for (let column = Math.max(0, -left); column < size.width && column + left < width; column++) alpha[row * size.width + column] = data[((row + top) * width + column + left) * 4 + 3]!;
  }
  return { alpha, ...size, colorful };
}

/** 沿著不透明度一半的地方描邊；交界的位置依兩邊的深淺算，比 1 px 更細。 */
export function traceInk({ alpha, width, height, left: moveX, top: moveY }: Omit<Ink, 'colorful'>): Path {
  const labels = alpha.map((value) => (value >= 128 ? 1 : 2));
  const cross = (p: number, q: number) => (alpha[p] === alpha[q] ? 0.5 : Math.min(0.98, Math.max(0.02, (127.5 - alpha[p]!) / (alpha[q]! - alpha[p]!))));
  const path = new Path();
  // 半個像素的百分之一就夠細，位數少檔案也小。
  const [x, y] = [moveX, moveY].map((move) => (value: number) => Math.round((value + move) * 50) / 50) as [(value: number) => number, (value: number) => number];
  for (const { points, left, right } of traceOutlines(labels, width, height, cross, () => true)) {
    if (left !== 1 && right !== 1) continue;
    const { start, pieces } = fitCurve(points, true, TRACE);
    path.move(x(start[0]), y(start[1]));
    for (let at = 0; at < pieces.length; at += 6) {
      const [x1, y1, x2, y2, endX, endY] = pieces.slice(at, at + 6) as [number, number, number, number, number, number];
      if (Number.isNaN(x1)) path.line(x(endX), y(endY));
      else path.curve(x(x1), y(y1), x(x2), y(y2), x(endX), y(endY));
    }
    path.close();
  }
  return path;
}

export interface TextTools {
  /** 已經放進文件的 SVG，用來量文字。 */
  bench: SVGSVGElement;
  styleOf: (element: Element) => CSSStyleDeclaration;
  find: (id: string) => Element | null;
  /** SVG 自己帶的字型。 */
  fontFaces: string;
}

/** 把一段文字變成外框，加進指定的地方；回傳看不見但可以搜尋的字。 */
export async function outlineText(job: TextJob, { bench, styleOf, find, fontFaces }: TextTools): Promise<HiddenText[]> {
  const { text, defs, copies } = copyText(job.element, styleOf, find);
  bench.setAttribute('viewBox', `0 0 ${job.viewport.width} ${job.viewport.height}`);
  bench.setAttribute('width', String(job.viewport.width));
  bench.setAttribute('height', String(job.viewport.height));
  bench.replaceChildren(...(defs ? [defs] : []), text);
  const measured = text as SVGTextElement;
  const { x, y, width, height } = measured.getBBox();
  const box: Bounds = { left: x, top: y, right: x + width, bottom: y + height };
  if (!(width > 0 || height > 0)) return [];
  const sizes = [...copies.values()].map((one) => parseFloat((one as SVGElement).style.fontSize) || 16);
  const largest = Math.max(...sizes);
  // 字可能超出量到的範圍，自帶的字型量不準，所以多留一些。
  const spare = largest * 0.6 + (fontFaces ? width * 0.4 : 0);
  const area = { left: box.left - spare, top: box.top - spare, right: box.right + spare, bottom: box.bottom + spare };
  const [wide, tall] = [area.right - area.left, area.bottom - area.top];
  const scale = Math.min(Math.max(LEAST_SCALE, LETTER / Math.min(...sizes.filter((size) => size > largest / 8))), Math.sqrt(MAX_PIXELS / (wide * tall)), MAX_SIDE / wide, MAX_SIDE / tall);
  if (!(scale * largest >= 10)) throw new Error('文字太多');
  const [columns, rows] = [Math.max(1, Math.ceil(wide * scale)), Math.max(1, Math.ceil(tall * scale))];
  const place = multiply(job.matrix, [1 / scale, 0, 0, 1 / scale, area.left, area.top]);
  for (const run of job.runs) {
    const chosen = new Set(run.elements.map((element) => copies.get(element)));
    for (const [original, twin] of copies) {
      const { style } = twin as SVGElement;
      // 外層的底線畫在裡面的字底下，所以裡面的字要留著，但不上色。
      let lined = false;
      for (let at = original; at !== job.element && !lined;) lined = chosen.has(copies.get(at = at.parentElement!)) && !!linesOf(at, job.element, styleOf);
      // 最外層藏起來時，Firefox 連裡面的字都不畫，所以只是不上色。
      style.setProperty('visibility', twin === text || chosen.has(twin) || lined ? 'visible' : 'hidden');
      style.setProperty('fill', chosen.has(twin) ? '#000' : 'none');
      style.setProperty('stroke', 'none');
    }
    const source = `<svg xmlns="${SVG}" width="${columns}" height="${rows}" viewBox="${area.left} ${area.top} ${columns / scale} ${rows / scale}">${
      fontFaces ? `<style>${fontFaces.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</style>` : ''}<svg width="${job.viewport.width}" height="${job.viewport.height}" overflow="visible">${[...bench.children].map((child) => new XMLSerializer().serializeToString(child)).join('')}</svg></svg>`;
    const context = await paintSvg(source, columns, rows);
    const ink = readInk(context.getImageData(0, 0, columns, rows));
    if (!ink) continue;
    if ('nodes' in job.into && ink.colorful) {
      const canvas = context.canvas;
      const bytes = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/png'); });
      if (bytes) job.into.nodes.push({ kind: 'image', bytes, matrix: multiply(place, [columns, 0, 0, rows, 0, 0]) });
      continue;
    }
    const path = traceInk(ink);
    if ('clip' in job.into) {
      job.into.clip.parts.push({ path, matrix: place, rule: 'evenodd', clips: job.into.clips });
      continue;
    }
    const paints = run.paint(box);
    // 線條的粗細以文字的座標計算，所以外框也換算回去。
    const local = new Path();
    local.kinds = path.kinds;
    const digits = 10 ** Math.ceil(Math.log10(scale * 50));
    const settle = (value: number) => Math.round(value * digits) / digits;
    for (let at = 0; at < path.points.length; at += 2) local.points.push(settle(path.points[at]! / scale + area.left), settle(path.points[at + 1]! / scale + area.top));
    if (paints.fill || paints.stroke) job.into.nodes.push({ kind: 'path', path: local, matrix: job.matrix, rule: 'evenodd', ...paints });
  }
  return 'nodes' in job.into ? hiddenLetters(measured, job.matrix, copies.values()) : [];
}

/** 每個字的位置。合在一起的字（例如連字）只有第一個有位置。 */
function hiddenLetters(text: SVGTextElement, matrix: Matrix, parts: Iterable<Element>): HiddenText[] {
  const found: HiddenText[] = [];
  const letters = text.textContent ?? '';
  // 前後與連續的空白不算字，瀏覽器的編號和原始內容對不起來時就不加。
  const count = text.getNumberOfChars();
  const plain = count === letters.length ? letters : letters.replace(/[\t\n\r ]+/g, ' ').trim();
  if (plain.length !== count) return found;
  const size = Math.max(...[...parts].map((one) => parseFloat((one as SVGElement).style.fontSize) || 16));
  const vertical = /^(vertical|tb)/.test(text.style.writingMode);
  // 直排時 Chrome 說中文字沒有長度，後面的字也跟著往前擠，這裡補回來。
  let lost = 0;
  for (let index = 0; index < count; index++) {
    const code = plain.codePointAt(index)!;
    const letter = String.fromCodePoint(code);
    try {
      const start = text.getStartPositionOfChar(index);
      const end = text.getEndPositionOfChar(index);
      const turn = (text.getRotationOfChar(index) * Math.PI) / 180;
      const length = Math.hypot(end.x - start.x, end.y - start.y);
      const [cos, sin] = [Math.cos(turn) * size, Math.sin(turn) * size];
      if (vertical && Math.abs(turn) < 0.01) {
        // 直排又站著的字，位置在字的上緣中間。
        found.push({ letter, width: 1, matrix: multiply(matrix, [size, 0, 0, -size, start.x - size / 2, start.y + lost + size * 0.88]) });
        if (!length) lost += size;
      } else if (length > 0) found.push({ letter, width: length / size, matrix: multiply(matrix, [cos, sin, sin, -cos, start.x, start.y + lost]) });
    } catch { /* 沒有畫出來的字 */ }
    if (letter.length > 1) index++;
  }
  return found;
}

/** 印出來一吋至少這麼多點。 */
const EFFECT_DPI = 300;

/** 畫面上看不到，但特效可能會用到的；藏起來會失效。 */
const RESOURCES = /^(defs|style|linearGradient|radialGradient|pattern|clipPath|mask|marker|filter|symbol|title|desc)$/;

/** 只留下這個元素，其他都不畫；它外面的透明度與裁切由 PDF 處理。 */
export function isolate(root: SVGElement, element: Element): SVGElement {
  const steps: number[] = [];
  for (let at = element; at !== root; at = at.parentElement!) steps.unshift([...at.parentElement!.children].indexOf(at));
  const copy = root.cloneNode(true) as SVGElement;
  let at: Element = copy;
  for (const step of steps) {
    for (const [index, child] of [...at.children].entries()) if (index !== step && 'style' in child && !RESOURCES.test(child.localName)) (child as SVGElement).style.setProperty('display', 'none', 'important');
    for (const [name, value] of [['opacity', '1'], ['clip-path', 'none'], ['mask', 'none'], ['filter', 'none'], ['mix-blend-mode', 'normal']]) (at as SVGElement).style.setProperty(name!, value!, 'important');
    at = at.children[step]!;
  }
  (at as SVGElement).style.setProperty('mix-blend-mode', 'normal', 'important');
  return copy;
}

/** 只有一種顏色（例如流程圖裡的字）時，回傳那個顏色。 */
function onlyColor(data: Uint8ClampedArray): Rgb | null {
  let color: number[] | null = null;
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3]! < 250) continue;
    const here = [data[at]!, data[at + 1]!, data[at + 2]!];
    if (!color) color = here;
    else if (here.some((value, index) => Math.abs(value - color![index]!) > 12)) return null;
  }
  return color && color.map((value) => value / 255) as unknown as Rgb;
}

/** 把元素畫成圖，只留看得到的範圍；單色的描成線條，其他存成圖片。先畫一張小的找範圍，再畫清楚的。 */
export async function paintEffect(root: SVGElement, element: Element, size: { width: number; height: number }): Promise<SceneNode | null> {
  const body = new XMLSerializer().serializeToString(isolate(root, element));
  const paint = (left: number, top: number, width: number, height: number, columns: number, rows: number) => paintSvg(
    `<svg xmlns="${SVG}" width="${columns}" height="${rows}" viewBox="${left} ${top} ${width} ${height}">${body}</svg>`, columns, rows);
  const small = Math.min(1, 600 / Math.max(size.width, size.height));
  const [columns, rows] = [Math.max(1, Math.ceil(size.width * small)), Math.max(1, Math.ceil(size.height * small))];
  const { data } = (await paint(0, 0, size.width, size.height, columns, rows)).getImageData(0, 0, columns, rows);
  let [left, top, right, bottom] = [columns, rows, -1, -1];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (!data[(row * columns + column) * 4 + 3]) continue;
      [left, right, top, bottom] = [Math.min(left, column), Math.max(right, column), Math.min(top, row), Math.max(bottom, row)];
    }
  }
  if (right < 0) return null;
  const [toX, toY] = [size.width / columns, size.height / rows];
  const area = { x: Math.max(0, left - 1) * toX, y: Math.max(0, top - 1) * toY, right: Math.min(columns, right + 2) * toX, bottom: Math.min(rows, bottom + 2) * toY };
  const [width, height] = [area.right - area.x, area.bottom - area.y];
  const draw = async (wanted: number) => {
    const scale = Math.min(wanted, Math.sqrt(16_000_000 / (width * height)), 8192 / Math.max(width, height));
    const [wide, tall] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
    return { context: await paint(area.x, area.y, width, height, wide, tall), wide, tall };
  };
  if (element.localName === 'foreignObject') {
    const { context, wide, tall } = await draw(8);
    const pixels = context.getImageData(0, 0, wide, tall);
    const [rgb, ink] = [onlyColor(pixels.data), readInk(pixels)];
    if (rgb && ink) return { kind: 'path', path: traceInk(ink), matrix: [width / wide, 0, 0, height / tall, area.x, area.y], rule: 'evenodd', fill: { rgb, alpha: 1 } };
  }
  const { context: { canvas } } = await draw(EFFECT_DPI / 96);
  const bytes = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/png'); });
  return bytes && { kind: 'image', bytes, matrix: [width, 0, 0, height, area.x, area.y] };
}

/** 嵌入的網頁內容裡每個字的位置，讓它也能搜尋。 */
export function pageLetters(root: SVGElement, element: Element): HiddenText[] {
  const found: HiddenText[] = [];
  const document = root.ownerDocument;
  const origin = root.getBoundingClientRect();
  const walker = document.createTreeWalker(element, 4 /* 文字 */);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue!;
    for (let at = 0; at < text.length;) {
      const letter = String.fromCodePoint(text.codePointAt(at)!);
      range.setStart(node, at);
      range.setEnd(node, at += letter.length);
      const { left, bottom, width, height } = range.getBoundingClientRect();
      if (width > 0 && height > 0) found.push({ letter: /\s/.test(letter) ? ' ' : letter, width: width / height, matrix: [height, 0, 0, -height, left - origin.left, bottom - origin.top - height * 0.2] });
    }
  }
  return found;
}
