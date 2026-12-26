import {
  apply, determinant, ellipsePath, IDENTITY, invert, isEmpty, join, linesPath, moveBounds, multiply, NOWHERE, parsePath, parseTransform, Path, pathBounds, pathLength, rectPath, segments,
  type Bounds, type Matrix,
} from './svg-path';
import { readViewBox, toPixels } from './svg-units';

/** SVG 讀成的圖形，之後畫進 PDF。所有的 `matrix` 都換算到整張圖的座標，樣板與遮罩裡的則換算到它自己的座標。 */

export type Rgb = readonly [r: number, g: number, b: number];
export interface Stop { at: number; rgb: Rgb; alpha: number }
export interface Gradient {
  radial: boolean;
  /** 起點與終點；放射狀的是兩個圓，最後一個數字是半徑。 */
  from: readonly [number, number, number];
  to: readonly [number, number, number];
  stops: Stop[];
  spread: 'pad' | 'reflect' | 'repeat';
  matrix: Matrix;
}
export interface Tile { matrix: Matrix; width: number; height: number; nodes: SceneNode[] }
export type Paint = { alpha: number } & ({ rgb: Rgb } | { gradient: Gradient } | { tile: Tile });
export interface Stroke { paint: Paint; width: number; cap: 0 | 1 | 2; join: 0 | 1 | 2; miter: number; dash: number[]; offset: number }
export type Rule = 'nonzero' | 'evenodd';

export interface PathNode { kind: 'path'; path: Path; matrix: Matrix; rule: Rule; fill?: Paint; stroke?: Stroke; /** 先畫線條再填色。 */ strokeFirst?: boolean }
export interface ImageNode { kind: 'image'; bytes: Blob; /** 邊長 1 的正方形要放在哪裡，左上角為原點。 */ matrix: Matrix }
/** 裁切範圍：這些形狀合起來的地方才看得到。 */
export interface Clip { parts: Array<{ path: Path; matrix: Matrix; rule: Rule; clips: Clip[] }> }
export interface GroupNode {
  kind: 'group';
  nodes: SceneNode[];
  opacity: number;
  /** PDF 的混合方式名稱；一般的是空字串。 */
  blend: string;
  isolate: boolean;
  clips: Clip[];
  mask?: { nodes: SceneNode[]; alpha: boolean };
}
export type SceneNode = PathNode | ImageNode | GroupNode;

/** 瀏覽器才知道怎麼排的文字，以及 PDF 沒有的效果；讀完整張圖之後再一個個畫。 */
export interface TextJob {
  element: Element;
  matrix: Matrix;
  viewport: Size;
  /** 每一種顏色各自畫；`elements` 是用這種顏色的那幾段字。 */
  runs: Array<{ elements: Element[]; paint: (box: Bounds) => Pick<PathNode, 'fill' | 'stroke' | 'strokeFirst'> }>;
  /** 畫好的放進這裡。 */
  into: { nodes: SceneNode[] } | { clip: Clip; clips: Clip[] };
}
export interface EffectJob { element: Element; into: SceneNode[] }
export interface Scene { width: number; height: number; nodes: SceneNode[]; texts: TextJob[]; effects: EffectJob[]; /** 沒有照原樣畫的東西。 */ missing: Set<string> }

interface Size { width: number; height: number }
interface Context {
  matrix: Matrix;
  viewport: Size;
  /** 正在用的標記、樣板與遮罩，避免繞圈。 */
  using: ReadonlySet<Element>;
  /** `context-fill` 與 `context-stroke` 指的那個圖形。 */
  painter?: { style: CSSStyleDeclaration; box: () => Bounds; context: Context };
}

const SVG = 'http://www.w3.org/2000/svg';
const XLINK = 'http://www.w3.org/1999/xlink';
export const MAX_ELEMENTS = 200_000;
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const CONTAINERS = new Set(['g', 'a', 'svg', 'switch', 'symbol']);
const BLENDS: Record<string, string> = {
  multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten', 'color-dodge': 'ColorDodge', 'color-burn': 'ColorBurn', 'hard-light': 'HardLight',
  'soft-light': 'SoftLight', difference: 'Difference', exclusion: 'Exclusion', hue: 'Hue', saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity',
};

export const hrefOf = (element: Element) => (element.getAttribute('href') ?? element.getAttributeNS(XLINK, 'href') ?? '').trim();
/** `url("#id") 其他` 裡的 id 與後面的字。 */
function readUrl(value: string): { id: string; rest: string } | null {
  const found = /^url\(\s*["']?[^"')]*?#([^"')]+)["']?\s*\)\s*(.*)$/s.exec(value);
  return found && { id: decodeURIComponent(found[1]!), rest: found[2]! };
}

const diagonal = ({ width, height }: Size) => Math.hypot(width, height) / Math.SQRT2;

/** 內容怎麼放進這個大小的框，依 `preserveAspectRatio`。 */
export function fitBox(box: { x: number; y: number; width: number; height: number }, { width, height }: Size, align: string | null): { matrix: Matrix; slice: boolean } {
  const [place = 'xMidYMid', how] = (align ?? '').replace(/^\s*defer\s+/, '').trim().split(/\s+/).filter(Boolean);
  let [scaleX, scaleY] = [width / box.width, height / box.height];
  if (place !== 'none') scaleX = scaleY = how === 'slice' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
  const share = (axis: 'x' | 'Y') => ({ Min: 0, Mid: 0.5, Max: 1 })[new RegExp(`${axis}(Min|Mid|Max)`).exec(place)?.[1] ?? 'Mid']!;
  const matrix: Matrix = [
    scaleX, 0, 0, scaleY, (width - box.width * scaleX) * share('x') - box.x * scaleX, (height - box.height * scaleY) * share('Y') - box.y * scaleY,
  ];
  return { matrix, slice: place !== 'none' && how === 'slice' };
}

/**
 * 把每個 `<use>` 換成它引用的內容，才讀得到裡面每個圖形的樣式。
 * 回傳換上去的那些群組。
 */
export function expandUses(root: Element, find: (id: string) => Element | null, size: Size): Set<Element> {
  const uses = new Set<Element>();
  let left = MAX_ELEMENTS - root.getElementsByTagName('*').length;
  const document = root.ownerDocument;
  const expand = (use: Element, seen: readonly Element[]) => {
    const group = document.createElementNS(SVG, 'g');
    uses.add(group);
    for (const { name, value, namespaceURI } of [...use.attributes]) {
      if (!/^(x|y|width|height|href|xlink:href)$/.test(name)) group.setAttributeNS(namespaceURI, name, value);
    }
    const target = find(hrefOf(use).replace(/^#/, ''));
    if (target && target.namespaceURI === SVG && !seen.includes(target) && !target.contains(use)) {
      left -= target.getElementsByTagName('*').length + 2;
      if (left < 0) throw new Error('這個 SVG 重複引用太多次，內容太多，無法轉換');
      const place = document.createElementNS(SVG, 'g');
      if (use.hasAttribute('x') || use.hasAttribute('y')) {
        const frame = use.parentElement?.closest('svg[viewBox]')?.getAttribute('viewBox') ?? null;
        const { width, height } = readViewBox(frame) ?? size;
        place.setAttribute('transform', `translate(${toPixels(use.getAttribute('x'), width)} ${toPixels(use.getAttribute('y'), height)})`);
      }
      let copy = target.cloneNode(true) as Element;
      if (copy.localName === 'symbol' || copy.localName === 'svg') {
        if (copy.localName === 'symbol') {
          const svg = document.createElementNS(SVG, 'svg');
          for (const { name, value, namespaceURI } of [...copy.attributes]) svg.setAttributeNS(namespaceURI, name, value);
          svg.append(...copy.childNodes);
          copy = svg;
        }
        for (const side of ['width', 'height']) if (use.hasAttribute(side)) copy.setAttribute(side, use.getAttribute(side)!);
      }
      place.append(copy);
      group.append(place);
      const inner = copy.localName === 'use' ? [copy] : [...copy.querySelectorAll('use')];
      use.replaceWith(group);
      for (const next of inner) expand(next, [...seen, target]);
    } else use.replaceWith(group);
  };
  for (const use of [...root.querySelectorAll('use')]) if (root.contains(use)) expand(use, []);
  return uses;
}

/** 這一段字自己加的底線、刪除線；最外層的連同外面的群組一起算，因為會一路畫進來。 */
export function linesOf(part: Element, text: Element, styleOf: (element: Element) => CSSStyleDeclaration): string {
  const lines = new Set<string>();
  for (let at: Element | null = part; at?.namespaceURI === SVG; at = part === text ? at.parentElement : null) {
    for (const line of styleOf(at).getPropertyValue('text-decoration-line').split(' ')) if (line && line !== 'none') lines.add(line);
  }
  return [...lines].join(' ');
}

/** 讀出瀏覽器認得的任何顏色寫法。 */
export type ReadColor = (value: string) => { rgb: Rgb; alpha: number } | null;

export interface SceneSource {
  /** 已經放進文件、`<use>` 都展開的 SVG。 */
  root: Element;
  /** 展開 `<use>` 換上去的群組。 */
  uses: ReadonlySet<Element>;
  size: Size;
  find: (id: string) => Element | null;
  styleOf: (element: Element) => CSSStyleDeclaration;
  readColor: ReadColor;
  /** 使用者的語言，決定 `<switch>` 選哪一個。 */
  languages: readonly string[];
}

export function readScene({ root, uses, size, find, styleOf, readColor, languages }: SceneSource): Scene {
  const scene: Scene = { ...size, nodes: [], texts: [], effects: [], missing: new Set() };

  /** 樣式表也能設定位置與大小；沒有的瀏覽器讀屬性。 */
  function length(element: Element, name: string, whole: number, fallback = 0): number {
    const style = styleOf(element);
    const styled = /^(x|y|cx|cy|r|rx|ry|width|height)$/.test(name) ? style.getPropertyValue(name) : '';
    const text = styled && styled !== 'auto' && styled !== 'none' ? styled : element.getAttribute(name);
    return toPixels(text, whole, fallback, parseFloat(style.fontSize) || 16);
  }

  function transformOf(element: Element, style: CSSStyleDeclaration, attribute = 'transform'): Matrix {
    const values = /^matrix(3d)?\(([^)]+)\)/.exec(style.transform ?? '');
    if (!values) return parseTransform(element.getAttribute(attribute));
    const all = values[2]!.split(',').map(Number);
    const matrix = (values[1] ? [all[0], all[1], all[4], all[5], all[12], all[13]] : all) as unknown as Matrix;
    const [x = 0, y = 0] = (style.transformOrigin ?? '').split(' ').map((part) => parseFloat(part) || 0);
    return x || y ? multiply(multiply([1, 0, 0, 1, x, y], matrix), [1, 0, 0, 1, -x, -y]) : matrix;
  }

  function shapePath(element: Element, { width, height }: Size): Path {
    const across = (name: string, fallback?: number) => length(element, name, width, fallback);
    const down = (name: string, fallback?: number) => length(element, name, height, fallback);
    switch (element.localName) {
      case 'rect': {
        const [wide, tall] = [across('width'), down('height')];
        if (!(wide > 0 && tall > 0)) return new Path();
        const [rx, ry] = [across('rx', NaN), down('ry', NaN)];
        return rectPath(across('x'), down('y'), wide, tall, Math.max(0, rx >= 0 ? rx : ry || 0), Math.max(0, ry >= 0 ? ry : rx || 0));
      }
      case 'circle': {
        const radius = length(element, 'r', diagonal({ width, height }));
        return radius > 0 ? ellipsePath(across('cx'), down('cy'), radius, radius) : new Path();
      }
      case 'ellipse': {
        const [rx, ry] = [across('rx', NaN), down('ry', NaN)];
        const [wide, tall] = [rx >= 0 ? rx : ry, ry >= 0 ? ry : rx];
        return wide > 0 && tall > 0 ? ellipsePath(across('cx'), down('cy'), wide, tall) : new Path();
      }
      case 'line': {
        const path = new Path();
        path.move(across('x1'), down('y1'));
        path.line(across('x2'), down('y2'));
        return path;
      }
      case 'polyline': case 'polygon': return linesPath(element.getAttribute('points') ?? '', element.localName === 'polygon');
      default: {
        const styled = /^path\(\s*(?:nonzero\s*,\s*)?["'](.*)["']\s*\)$/s.exec(styleOf(element).getPropertyValue('d'));
        return parsePath(styled?.[1] ?? element.getAttribute('d') ?? '');
      }
    }
  }

  /** 不含線條的範圍，以自己的座標計算；漸層與裁切常以它為準。 */
  function boxOf(element: Element, viewport: Size, matrix: Matrix = IDENTITY): Bounds {
    if (SHAPES.has(element.localName)) return pathBounds(shapePath(element, viewport), matrix);
    if (element.localName === 'text' || element.localName === 'foreignObject') {
      try {
        const { x, y, width, height } = (element as SVGGraphicsElement).getBBox();
        return moveBounds({ left: x, top: y, right: x + width, bottom: y + height }, matrix);
      } catch { return NOWHERE; }
    }
    if (element.localName === 'image') {
      const [x, y] = [length(element, 'x', viewport.width), length(element, 'y', viewport.height)];
      return moveBounds({ left: x, top: y, right: x + length(element, 'width', viewport.width), bottom: y + length(element, 'height', viewport.height) }, matrix);
    }
    if (!CONTAINERS.has(element.localName)) return NOWHERE;
    let bounds = NOWHERE;
    for (const child of element.children) {
      const style = styleOf(child);
      if (child.namespaceURI !== SVG || style.display === 'none') continue;
      const inner = enter(child, style, { matrix, viewport, using: new Set() });
      bounds = join(bounds, boxOf(child, inner.viewport, inner.matrix));
    }
    return bounds;
  }

  /** 進到這個元素裡面之後的座標；內層的 `<svg>` 有自己的框。 */
  function enter(element: Element, style: CSSStyleDeclaration, context: Context): Context & { clip?: Clip } {
    let matrix = multiply(context.matrix, transformOf(element, style));
    const { viewport } = context;
    if (element.localName !== 'svg') return { ...context, matrix };
    const outermost = element === root;
    const frame = outermost ? size : { width: length(element, 'width', viewport.width, viewport.width), height: length(element, 'height', viewport.height, viewport.height) };
    if (!outermost) matrix = multiply(matrix, [1, 0, 0, 1, length(element, 'x', viewport.width), length(element, 'y', viewport.height)]);
    const clips = !outermost && style.overflow !== 'visible' && style.overflow !== 'auto' ? { clip: { parts: [{ path: rectPath(0, 0, frame.width, frame.height), matrix, rule: 'nonzero' as const, clips: [] }] } } : {};
    const box = readViewBox(element.getAttribute('viewBox'));
    if (!box) return { ...context, matrix, viewport: frame, ...clips };
    return { ...context, matrix: multiply(matrix, fitBox(box, frame, element.getAttribute('preserveAspectRatio')).matrix), viewport: { width: box.width, height: box.height }, ...clips };
  }

  /** 沿著 `href` 找屬性：自己沒寫的，用被引用的那一個。 */
  function chain(element: Element): Element[] {
    const found = [element];
    for (let next = find(hrefOf(element).replace(/^#/, '')); next && !found.includes(next) && found.length < 20; next = find(hrefOf(next).replace(/^#/, ''))) found.push(next);
    return found;
  }

  /** 漸層與樣板的旋轉、縮放；沒寫或寫錯的，用被引用的那一個。 */
  function turnOf(all: readonly Element[], attribute: string): Matrix {
    const one = all.find((each) => parseTransform(each.getAttribute(attribute)) !== IDENTITY);
    return one ? transformOf(one, styleOf(one), attribute) : IDENTITY;
  }

  const boxMatrix = ({ left, top, right, bottom }: Bounds): Matrix => [right - left, 0, 0, bottom - top, left, top];

  function readGradient(element: Element, alpha: number, box: Bounds, { matrix, viewport }: Context): Paint | null | undefined {
    const all = chain(element).filter(({ localName }) => localName === 'linearGradient' || localName === 'radialGradient');
    const radial = element.localName === 'radialGradient';
    const attribute = (name: string, among = all) => among.find((one) => one.hasAttribute(name))?.getAttribute(name);
    const alike = all.filter(({ localName }) => localName === element.localName);
    const stops: Stop[] = [];
    for (const stop of all.find((one) => [...one.children].some(({ localName }) => localName === 'stop'))?.children ?? []) {
      if (stop.localName !== 'stop') continue;
      const style = styleOf(stop);
      const color = readColor(style.getPropertyValue('stop-color') || 'black');
      const opacity = style.getPropertyValue('stop-opacity');
      const offset = stop.getAttribute('offset') ?? '';
      const at = Math.min(1, Math.max(stops.at(-1)?.at ?? 0, /[\d.]\s*%?\s*$/.test(offset) ? toPixels(offset, 1) : 0));
      stops.push({ at, rgb: color?.rgb ?? [0, 0, 0], alpha: (color?.alpha ?? 1) * (opacity === '' ? 1 : toPixels(opacity, 1, 1)) });
    }
    if (!stops.length) return null;
    const last = stops.at(-1)!;
    const flat: Paint = { rgb: last.rgb, alpha: last.alpha * alpha };
    if (stops.length === 1) return flat;
    const byBox = attribute('gradientUnits') !== 'userSpaceOnUse';
    if (byBox && !(box.right > box.left && box.bottom > box.top)) return undefined;
    const fontSize = parseFloat(styleOf(element).fontSize) || 16;
    const value = (name: string, fallback: string, whole: number) => toPixels(attribute(name, alike) ?? fallback, byBox ? 1 : whole, toPixels(fallback, byBox ? 1 : whole), fontSize);
    const { width, height } = viewport;
    const spread = attribute('spreadMethod');
    let place = multiply(byBox ? multiply(matrix, boxMatrix(box)) : matrix, turnOf(all, 'gradientTransform'));
    if (Math.abs(determinant(place)) < 1e-12) return flat;
    let [from, to]: Array<readonly [number, number, number]> = [];
    if (radial) {
      const radius = value('r', '50%', diagonal(viewport));
      const [cx, cy] = [value('cx', '50%', width), value('cy', '50%', height)];
      if (!(radius > 0)) return flat;
      const inner = Math.max(0, value('fr', '0%', diagonal(viewport)));
      const [fx, fy] = [attribute('fx', alike) === undefined ? cx : value('fx', '50%', width), attribute('fy', alike) === undefined ? cy : value('fy', '50%', height)];
      [from, to] = [[fx, fy, inner], [cx, cy, radius]];
    } else {
      [from, to] = [[value('x1', '0%', width), value('y1', '0%', height), 0], [value('x2', '100%', width), value('y2', '0%', height), 0]];
      if (from![0] === to![0] && from![1] === to![1]) return flat;
    }
    if (styleOf(element).getPropertyValue('color-interpolation').toLowerCase() === 'linearrgb') stops.splice(0, stops.length, ...brighten(stops));
    // 座標太小時有些閱讀器會算錯，先放大。
    const large = byBox ? 1000 : 1;
    place = multiply(place, [1 / large, 0, 0, 1 / large, 0, 0]);
    const grow = (point: readonly [number, number, number]) => point.map((one) => one * large) as unknown as readonly [number, number, number];
    return { alpha, gradient: { radial, from: grow(from!), to: grow(to!), stops, spread: spread === 'reflect' || spread === 'repeat' ? spread : 'pad', matrix: place } };
  }

  function readTile(element: Element, alpha: number, box: Bounds, context: Context): Paint | null | undefined {
    if (context.using.has(element)) return undefined;
    const all = chain(element).filter(({ localName }) => localName === 'pattern');
    const attribute = (name: string) => all.find((one) => one.hasAttribute(name))?.getAttribute(name) ?? null;
    const byBox = attribute('patternUnits') !== 'userSpaceOnUse';
    const { width, height } = context.viewport;
    const value = (name: string, whole: number) => toPixels(attribute(name), byBox ? 1 : whole);
    const [wide, tall] = byBox ? [box.right - box.left, box.bottom - box.top] : [1, 1];
    if (byBox && !(wide > 0 && tall > 0)) return undefined;
    const frame = { width: value('width', width) * wide, height: value('height', height) * tall };
    if (!(frame.width > 0 && frame.height > 0)) return null;
    const [x, y] = [value('x', width) * wide + (byBox ? box.left : 0), value('y', height) * tall + (byBox ? box.top : 0)];
    const holder = all.find((one) => one.children.length);
    if (!holder) return null;
    const view = readViewBox(attribute('viewBox'));
    let inner = IDENTITY;
    if (view) inner = fitBox(view, frame, attribute('preserveAspectRatio')).matrix;
    else if (attribute('patternContentUnits') === 'objectBoundingBox') inner = [box.right - box.left, 0, 0, box.bottom - box.top, 0, 0];
    const nodes: SceneNode[] = [];
    children(holder, { matrix: inner, viewport: view ?? context.viewport, using: new Set([...context.using, element]) }, nodes);
    const matrix = multiply(multiply(context.matrix, turnOf(all, 'patternTransform')), [1, 0, 0, 1, x, y]);
    return Math.abs(determinant(matrix)) < 1e-12 ? null : { alpha, tile: { matrix, ...frame, nodes } };
  }

  function readPaint(value: string, opacity: string, box: () => Bounds, context: Context): Paint | null {
    const alpha = Math.min(1, Math.max(0, opacity === '' ? 1 : toPixels(opacity, 1, 1)));
    if (!value || value === 'none' || !alpha) return null;
    if (value === 'context-fill' || value === 'context-stroke') {
      const { painter } = context;
      return painter ? readPaint(painter.style.getPropertyValue(value.slice(8)), opacity, painter.box, painter.context) : null;
    }
    const url = readUrl(value);
    if (url) {
      const server = find(url.id);
      const paint = server?.localName === 'linearGradient' || server?.localName === 'radialGradient' ? readGradient(server, alpha, box(), context)
        : server?.localName === 'pattern' ? readTile(server, alpha, box(), context) : undefined;
      // 用不了的時候，改用後面寫的顏色。
      return paint === undefined ? readPaint(url.rest, opacity, box, context) : paint;
    }
    const color = readColor(value);
    return color && color.alpha > 0 ? { rgb: color.rgb, alpha: alpha * color.alpha } : null;
  }

  function paintsOf(style: CSSStyleDeclaration, box: () => Bounds, context: Context): Pick<PathNode, 'fill' | 'stroke' | 'strokeFirst'> {
    const get = (name: string) => style.getPropertyValue(name);
    const fill = readPaint(get('fill') || 'black', get('fill-opacity'), box, context);
    const diagonalSize = diagonal(context.viewport);
    const width = toPixels(get('stroke-width') || '1', diagonalSize, 1);
    const paint = width > 0 ? readPaint(get('stroke'), get('stroke-opacity'), box, context) : null;
    let dash = (get('stroke-dasharray') || 'none').split(/[\s,]+/).map((part) => toPixels(part, diagonalSize, NaN));
    if (dash.some((part) => !(part >= 0)) || dash.every((part) => part === 0)) dash = [];
    if (dash.length % 2) dash = [...dash, ...dash];
    const order = orderOf(style);
    return {
      ...(fill && { fill }), ...(order.indexOf('stroke') < order.indexOf('fill') && { strokeFirst: true }),
      ...(paint && {
        stroke: {
          paint, width, dash, offset: toPixels(get('stroke-dashoffset'), diagonalSize), miter: Math.max(1, Number(get('stroke-miterlimit')) || 4),
          cap: get('stroke-linecap') === 'round' ? 1 : get('stroke-linecap') === 'square' ? 2 : 0, join: get('stroke-linejoin') === 'round' ? 1 : get('stroke-linejoin') === 'bevel' ? 2 : 0,
        },
      }),
    };
  }

  /** 沒寫到的照原本的順序接在後面。 */
  function orderOf(style: CSSStyleDeclaration): string[] {
    const written = style.getPropertyValue('paint-order').split(' ').filter((name) => /^(fill|stroke|markers)$/.test(name));
    return [...written, ...['fill', 'stroke', 'markers'].filter((name) => !written.includes(name))];
  }

  function drawShape(element: Element, style: CSSStyleDeclaration, context: Context, into: SceneNode[]) {
    const path = shapePath(element, context.viewport);
    if (!path.kinds || style.visibility === 'hidden' || style.visibility === 'collapse') return;
    let known: Bounds | undefined;
    const box = () => (known ??= pathBounds(path));
    const paints = paintsOf(style, box, context);
    const rule = style.getPropertyValue('fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero';
    const marked = /^(path|line|polyline|polygon)$/.test(element.localName);
    const markersFirst = orderOf(style)[0] === 'markers';
    if (marked && markersFirst) markers(path, style, box, context, into);
    if (paints.stroke?.dash.length && element.hasAttribute('pathLength')) {
      const said = Number(element.getAttribute('pathLength'));
      const scale = said > 0 ? pathLength(path) / said : 1;
      paints.stroke = { ...paints.stroke, dash: said === 0 ? [] : paints.stroke.dash.map((one) => one * scale), offset: paints.stroke.offset * scale };
    }
    if (paints.stroke && style.getPropertyValue('vector-effect') === 'non-scaling-stroke') {
      // 線條不跟著縮放：先把形狀換算到整張圖的座標再畫線。
      if (paints.fill) into.push({ kind: 'path', path, matrix: context.matrix, rule, fill: paints.fill });
      const moved = new Path();
      moved.kinds = path.kinds;
      for (let index = 0; index < path.points.length; index += 2) moved.points.push(...apply(context.matrix, path.points[index]!, path.points[index + 1]!));
      into.push({ kind: 'path', path: moved, matrix: IDENTITY, rule, stroke: paints.stroke });
    } else if (paints.fill || paints.stroke) into.push({ kind: 'path', path, matrix: context.matrix, rule, ...paints });
    if (marked && !markersFirst) markers(path, style, box, context, into);
  }

  function markers(path: Path, style: CSSStyleDeclaration, box: () => Bounds, outside: Context, into: SceneNode[]) {
    const context: Context = { ...outside, painter: { style, box, context: outside } };
    const [start, mid, end] = ['marker-start', 'marker-mid', 'marker-end'].map((name) => {
      const url = readUrl(style.getPropertyValue(name));
      const marker = url && find(url.id);
      return marker?.localName === 'marker' && !context.using.has(marker) ? marker : null;
    });
    if (!start && !mid && !end) return;
    /** 每個頂點，以及線條進來與出去的方向。 */
    const spots: Array<{ x: number; y: number; into?: number; out?: number }> = [];
    let first = 0;
    for (const { kind, at, from } of segments(path)) {
      const { points } = path;
      const direction = (toX: number, toY: number, fromX: number, fromY: number) => (toX === fromX && toY === fromY ? undefined : Math.atan2(toY - fromY, toX - fromX));
      if (kind === 'M') {
        first = spots.length;
        spots.push({ x: points[at]!, y: points[at + 1]! });
        continue;
      }
      const head = spots[first]!;
      const curve = kind === 'C' || kind === 'c';
      const [x, y] = kind === 'Z' ? [head.x, head.y] : [points[at + (curve ? 4 : 0)]!, points[at + (curve ? 5 : 1)]!];
      const leave = curve ? direction(points[at]!, points[at + 1]!, ...from) ?? direction(points[at + 2]!, points[at + 3]!, ...from) ?? direction(x, y, ...from) : direction(x, y, ...from);
      const arrive = curve ? direction(x, y, points[at + 2]!, points[at + 3]!) ?? direction(x, y, points[at]!, points[at + 1]!) ?? direction(x, y, ...from) : leave;
      const before = spots.at(-1)!;
      before.out ??= leave;
      if (kind === 'c') continue;
      spots.push({ x, y, into: arrive });
      if (kind === 'Z') {
        head.into ??= arrive;
        spots.at(-1)!.out = head.out;
      }
    }
    const width = toPixels(style.getPropertyValue('stroke-width') || '1', diagonal(context.viewport), 1);
    spots.forEach((spot, index) => {
      const middle = spot.into === undefined || spot.out === undefined ? spot.into ?? spot.out ?? 0 : Math.atan2(Math.sin(spot.into) + Math.sin(spot.out), Math.cos(spot.into) + Math.cos(spot.out));
      if (start && index === 0) drawMarker(start, spot, middle, true, width, context, into);
      if (mid && index > 0 && index < spots.length - 1) drawMarker(mid, spot, middle, false, width, context, into);
      if (end && index === spots.length - 1) drawMarker(end, spot, middle, false, width, context, into);
    });
  }

  function drawMarker(marker: Element, { x, y }: { x: number; y: number }, angle: number, start: boolean, strokeWidth: number, context: Context, into: SceneNode[]) {
    const style = styleOf(marker);
    const get = (name: string) => marker.getAttribute(name);
    const frame = { width: toPixels(get('markerWidth'), context.viewport.width, 3), height: toPixels(get('markerHeight'), context.viewport.height, 3) };
    if (!(frame.width > 0 && frame.height > 0)) return;
    const orient = get('orient') ?? '0';
    const unit = { turn: 2 * Math.PI, grad: Math.PI / 200, rad: 1 }[/(turn|grad|rad)\s*$/.exec(orient)?.[1] ?? ''] ?? Math.PI / 180;
    const turn = orient === 'auto' ? angle : orient === 'auto-start-reverse' ? angle + (start ? Math.PI : 0) : (parseFloat(orient) || 0) * unit;
    const scale = get('markerUnits') === 'userSpaceOnUse' ? 1 : strokeWidth;
    const [cos, sin] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
    const view = readViewBox(get('viewBox'));
    const fit = view ? fitBox(view, frame, get('preserveAspectRatio')).matrix : IDENTITY;
    const reference = (name: string, whole: number, origin: number, outer: number) => {
      const word = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 }[get(name) ?? ''];
      return word === undefined ? toPixels(get(name), outer) : origin + word * whole;
    };
    const inside = view ?? { x: 0, y: 0, ...frame };
    const [refX, refY] = apply(fit, reference('refX', inside.width, inside.x, context.viewport.width), reference('refY', inside.height, inside.y, context.viewport.height));
    const base = multiply(multiply(context.matrix, [cos, sin, -sin, cos, x, y]), [1, 0, 0, 1, -refX, -refY]);
    const nodes: SceneNode[] = [];
    children(marker, { ...context, matrix: multiply(base, fit), viewport: { width: inside.width, height: inside.height }, using: new Set([...context.using, marker]) }, nodes);
    const clips = style.overflow === 'visible' || style.overflow === 'auto' ? [] : [{ parts: [{ path: rectPath(0, 0, frame.width, frame.height), matrix: base, rule: 'nonzero' as const, clips: [] }] }];
    into.push({ kind: 'group', nodes, opacity: 1, blend: '', isolate: false, clips });
  }

  /** 每一種顏色的字各自成一組；線條與填色的設定由所在的那一段決定。 */
  function drawText(element: Element, context: Context, into: TextJob['into']) {
    const runs = new Map<string, TextJob['runs'][number]>();
    for (const part of [element, ...element.querySelectorAll('*')]) {
      if (![...part.childNodes].some((node) => node.nodeType === 3 && node.nodeValue!.trim()) && !linesOf(part, element, styleOf)) continue;
      const style = styleOf(part);
      if (style.visibility === 'hidden' || style.visibility === 'collapse') continue;
      // 其中幾個字比較淡。
      let faded = 1;
      for (let at = part; at !== element; at = at.parentElement!) {
        const own = styleOf(at);
        faded *= Number(own.opacity || 1);
        if ([own.filter, own.clipPath, own.getPropertyValue('mask-image') || own.getPropertyValue('mask')].some((value) => value && !/^none/.test(value))) scene.missing.add('加在幾個字上的遮罩或特效');
      }
      if (!faded) continue;
      const fade = (paints: Pick<PathNode, 'fill' | 'stroke' | 'strokeFirst'>) => (faded === 1 ? paints : {
        ...paints, ...(paints.fill && { fill: { ...paints.fill, alpha: paints.fill.alpha * faded } }),
        ...(paints.stroke && { stroke: { ...paints.stroke, paint: { ...paints.stroke.paint, alpha: paints.stroke.paint.alpha * faded } } }),
      });
      const key = faded + ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'paint-order'].map((name) => style.getPropertyValue(name)).join('|');
      const run = runs.get(key) ?? { elements: [], paint: (box: Bounds) => fade(paintsOf(style, () => box, context)) };
      run.elements.push(part);
      runs.set(key, run);
    }
    if (runs.size) scene.texts.push({ element, matrix: context.matrix, viewport: context.viewport, runs: [...runs.values()], into });
  }

  function drawImage(element: Element, style: CSSStyleDeclaration, { matrix, viewport }: Context, into: SceneNode[]) {
    const href = hrefOf(element);
    if (!href || style.visibility === 'hidden') return;
    const data = /^data:([^;,]*)([^,]*),(.*)$/s.exec(href);
    if (!data) {
      scene.missing.add('連到其他檔案的圖片');
      return;
    }
    let bytes: Blob;
    try {
      const text = /;\s*base64/i.test(data[2]!) ? atob(decodeURIComponent(data[3]!).replace(/\s+/g, '')) : unescape(data[3]!);
      bytes = new Blob([Uint8Array.from(text, (letter) => letter.charCodeAt(0))], { type: data[1]! });
    } catch {
      scene.missing.add('壞掉的圖片');
      return;
    }
    const [x, y] = [length(element, 'x', viewport.width), length(element, 'y', viewport.height)];
    // 沒寫的那一邊依圖片的比例；瀏覽器還沒解碼時會說是 0。
    const side = (name: 'width' | 'height') => length(element, name, viewport[name]) || (element.hasAttribute(name) ? 0 : NaN);
    const frame = { width: side('width'), height: side('height') };
    // 真正的大小要解碼才知道，先記下框，之後再換算。
    into.push({ kind: 'image', bytes, matrix: multiply(matrix, [1, 0, 0, 1, x, y]), frame, align: element.getAttribute('preserveAspectRatio') } as FramedImage);
  }

  function readClip(id: string, box: () => Bounds, context: Context): Clip | null {
    const element = find(id);
    if (element?.localName !== 'clipPath' || context.using.has(element)) return null;
    const style = styleOf(element);
    let matrix = multiply(context.matrix, transformOf(element, style));
    if (element.getAttribute('clipPathUnits') === 'objectBoundingBox') {
      const bounds = box();
      if (isEmpty(bounds)) return { parts: [] };
      matrix = multiply(matrix, boxMatrix(bounds));
    }
    const inner: Context = { matrix, viewport: context.viewport, using: new Set([...context.using, element]) };
    // 裁切範圍自己也可以再被裁切。
    const outer = clipsOf(style, () => boxOf(element, context.viewport), inner);
    const clip: Clip = { parts: [] };
    const visit = (child: Element, at: Context, clips: Clip[], used = false) => {
      const childStyle = styleOf(child);
      if (child.namespaceURI !== SVG || childStyle.display === 'none') return;
      const place = enter(child, childStyle, at);
      const own = [...clips, ...clipsOf(childStyle, () => boxOf(child, place.viewport), place)];
      // 一般的群組不能當裁切範圍；展開的 `<use>` 多包了兩層，要往裡面找。
      if (uses.has(child)) for (const next of child.children) visit(next, place, own, true);
      else if (used) for (const next of child.children) visit(next, place, own);
      else if (childStyle.visibility === 'hidden') return;
      else if (child.localName === 'text') drawText(child, place, { clip, clips: own });
      else if (SHAPES.has(child.localName)) {
        const path = shapePath(child, place.viewport);
        if (path.kinds) clip.parts.push({ path, matrix: place.matrix, rule: childStyle.getPropertyValue('clip-rule') === 'evenodd' ? 'evenodd' : 'nonzero', clips: own });
      }
    };
    for (const child of element.children) visit(child, inner, outer);
    return clip;
  }

  function clipsOf(style: CSSStyleDeclaration, box: () => Bounds, context: Context): Clip[] {
    const value = style.clipPath || style.getPropertyValue('clip-path');
    if (!value || value === 'none') return [];
    const url = readUrl(value);
    if (!url) {
      const clip = basicShape(value, frameOf(value, style, box(), context.viewport), context);
      if (clip) return [clip];
      scene.missing.add('部分裁切形狀');
      return [];
    }
    const clip = readClip(url.id, box, context);
    return clip ? [clip] : [];
  }

  /** 形狀以哪個框計算：預設連線條一起算。 */
  function frameOf(value: string, style: CSSStyleDeclaration, box: Bounds, { width, height }: Size): Bounds {
    if (/\bview-box\b/.test(value)) return { left: 0, top: 0, right: width, bottom: height };
    if (/\b(fill|padding|content)-box\b/.test(value) || !style.stroke || style.stroke === 'none' || isEmpty(box)) return box;
    const reach = toPixels(style.strokeWidth, diagonal({ width, height }), 1) / 2;
    return { left: box.left - reach, top: box.top - reach, right: box.right + reach, bottom: box.bottom + reach };
  }

  /** CSS 的 `circle()`、`ellipse()`、`inset()` 與 `polygon()`。 */
  function basicShape(value: string, box: Bounds, { matrix }: Context): Clip | null {
    const found = /^(circle|ellipse|inset|polygon)\((.*)\)/s.exec(value);
    if (!found || isEmpty(box)) return null;
    const [width, height] = [box.right - box.left, box.bottom - box.top];
    const [body = '', place] = found[2]!.split(/\s*at\s+/);
    const parts = body.trim().split(/\s+/).filter(Boolean);
    const words: Record<string, string> = { left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%' };
    const [atX, atY] = (place ?? '50% 50%').trim().split(/\s+/).map((one) => words[one] ?? one);
    const [cx, cy] = [box.left + toPixels(atX, width), box.top + toPixels(atY ?? '50%', height)];
    const reach = (text: string | undefined, whole: number, near: number, far: number) => (text === 'farthest-side' ? far : !text || text === 'closest-side' ? near : toPixels(text, whole));
    const sides = [cx - box.left, box.right - cx, cy - box.top, box.bottom - cy].map(Math.abs) as [number, number, number, number];
    let path: Path;
    let rule: Rule = 'nonzero';
    if (found[1] === 'circle') {
      const radius = reach(parts[0], Math.hypot(width, height) / Math.SQRT2, Math.min(...sides), Math.max(...sides));
      path = ellipsePath(cx, cy, radius, radius);
    } else if (found[1] === 'ellipse') {
      path = ellipsePath(cx, cy, reach(parts[0], width, Math.min(sides[0], sides[1]), Math.max(sides[0], sides[1])), reach(parts[1], height, Math.min(sides[2], sides[3]), Math.max(sides[2], sides[3])));
    } else if (found[1] === 'inset') {
      const [edges = '', corner] = body.split(/\s*round\s*/);
      const values = edges.trim().split(/\s+/);
      const [top, right = top, bottom = top, left = right] = values;
      const [x, y] = [box.left + toPixels(left, width), box.top + toPixels(top, height)];
      const radius = toPixels(corner?.trim().split(/\s+/)[0], width);
      path = rectPath(x, y, Math.max(0, box.right - toPixels(right, width) - x), Math.max(0, box.bottom - toPixels(bottom, height) - y), radius, radius);
    } else {
      path = new Path();
      for (const [index, point] of body.replace(/^\s*(nonzero|evenodd)\s*,/, (_, word: Rule) => { rule = word; return ''; }).split(',').entries()) {
        const [x, y] = point.trim().split(/\s+/);
        path[index ? 'line' : 'move'](box.left + toPixels(x, width), box.top + toPixels(y, height));
      }
      path.close();
    }
    return { parts: [{ path, matrix, rule, clips: [] }] };
  }

  function readMask(style: CSSStyleDeclaration, box: () => Bounds, context: Context): GroupNode['mask'] | null {
    const value = [style.getPropertyValue('mask-image'), style.getPropertyValue('mask'), style.getPropertyValue('-webkit-mask-image')].find((one) => one && one !== 'none') ?? '';
    const url = readUrl(value);
    const element = url && find(url.id);
    if (element?.localName !== 'mask') return null;
    if (context.using.has(element)) return null;
    const bounds = box();
    const get = (name: string) => element.getAttribute(name);
    const byBox = get('maskUnits') !== 'userSpaceOnUse';
    const contentByBox = get('maskContentUnits') === 'objectBoundingBox';
    if ((byBox || contentByBox) && isEmpty(bounds)) return { nodes: [], alpha: false };
    const { width, height } = context.viewport;
    const [wide, tall] = byBox ? [1, 1] : [width, height];
    const region = rectPath(toPixels(get('x') ?? '-10%', wide), toPixels(get('y') ?? '-10%', tall), toPixels(get('width') ?? '120%', wide), toPixels(get('height') ?? '120%', tall));
    const inner: Context = { ...context, matrix: contentByBox ? multiply(context.matrix, boxMatrix(bounds)) : context.matrix, using: new Set([...context.using, element]) };
    const own = styleOf(element);
    const nodes: SceneNode[] = [];
    children(element, inner, nodes);
    const mode = style.getPropertyValue('mask-mode');
    const alpha = mode === 'alpha' || (mode !== 'luminance' && own.getPropertyValue('mask-type') === 'alpha');
    const clip: Clip = { parts: [{ path: region, matrix: byBox ? multiply(context.matrix, boxMatrix(bounds)) : context.matrix, rule: 'nonzero', clips: [] }] };
    return { alpha, nodes: [{ kind: 'group', nodes, opacity: 1, blend: '', isolate: false, clips: [clip, ...clipsOf(own, box, inner)] }] };
  }

  const isSpoken = (element: Element) => {
    const wanted = element.getAttribute('systemLanguage');
    return wanted === null || wanted.split(',').some((one) => !!one.trim() && languages.some((mine) => mine.toLowerCase().startsWith(one.trim().toLowerCase())));
  };

  function children(element: Element, context: Context, into: SceneNode[]) {
    for (const child of element.children) draw(child, context, into);
  }

  function draw(element: Element, context: Context, into: SceneNode[]) {
    const name = element.localName;
    if (element.namespaceURI !== SVG || !(SHAPES.has(name) || CONTAINERS.has(name) || name === 'text' || name === 'image' || name === 'foreignObject') || name === 'symbol') return;
    const style = styleOf(element);
    if (style.display === 'none' || (element !== root && !isSpoken(element))) return;
    const place = enter(element, style, context);
    if (uses.has(element)) place.painter = { style, box: () => boxOf(element, place.viewport), context: { ...place } };
    // 尺寸變成 0 的不畫。
    if (Math.abs(determinant(place.matrix)) < 1e-12) return;
    let nodes = into;
    // 遮罩、裁切與透明度用的是還沒進到內層 `<svg>` 的座標。
    const outside = name === 'svg' ? { ...context, matrix: multiply(context.matrix, transformOf(element, style)) } : place;
    let known: Bounds | undefined;
    const box = () => (known ??= name === 'svg'
      ? moveBounds(boxOf(element, place.viewport, place.matrix), invert(outside.matrix) ?? IDENTITY) : boxOf(element, place.viewport));
    const filter = style.filter || style.getPropertyValue('filter');
    if ((filter && filter !== 'none' && context.using.size === 0) || name === 'foreignObject') {
      if (context.using.size) scene.missing.add('樣板或遮罩裡的網頁內容');
      else {
        const group: GroupNode = { kind: 'group', nodes: [], opacity: 1, blend: BLENDS[style.getPropertyValue('mix-blend-mode')] ?? '', isolate: false, clips: [] };
        into.push(group);
        scene.effects.push({ element, into: group.nodes });
      }
      return;
    }
    if (filter && filter !== 'none') scene.missing.add('樣板或遮罩裡的特效');
    const opacity = Math.min(1, Math.max(0, style.opacity === '' ? 1 : Number(style.opacity)));
    if (!opacity) return;
    const mixed = style.getPropertyValue('mix-blend-mode');
    const blend = BLENDS[mixed] ?? '';
    if (mixed.startsWith('plus-')) scene.missing.add('部分混合方式');
    const isolate = style.getPropertyValue('isolation') === 'isolate';
    const clips = [...clipsOf(style, box, outside), ...(place.clip ? [place.clip] : [])];
    const mask = readMask(style, box, outside);
    if (opacity < 1 || blend || isolate || clips.length || mask) {
      nodes = [];
      into.push({ kind: 'group', nodes, opacity, blend, isolate, clips, ...(mask && { mask }) });
    }
    if (SHAPES.has(name)) drawShape(element, style, place, nodes);
    else if (name === 'text') drawText(element, place, { nodes });
    else if (name === 'image') drawImage(element, style, place, nodes);
    else if (name === 'switch') {
      const suits = (child: Element) => {
        return child.namespaceURI === SVG && isSpoken(child) && !child.getAttribute('requiredExtensions') && (SHAPES.has(child.localName) || CONTAINERS.has(child.localName) || child.localName === 'text' || child.localName === 'image');
      };
      const chosen = [...element.children].find(suits);
      if (chosen) draw(chosen, place, nodes);
    } else children(element, place, nodes);
  }

  const ground = readColor(styleOf(root).backgroundColor);
  if (ground?.alpha) scene.nodes.push({ kind: 'path', path: rectPath(0, 0, size.width, size.height), matrix: IDENTITY, rule: 'nonzero', fill: ground });
  draw(root, { matrix: IDENTITY, viewport: size, using: new Set() }, scene.nodes);
  return scene;
}

/** 在線性的亮度裡漸變，比較亮；PDF 只會直接漸變，所以中間多排幾個顏色。 */
function brighten(stops: readonly Stop[]): Stop[] {
  const open = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  const shut = (value: number) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
  return stops.flatMap((stop, index) => {
    const next = stops[index + 1];
    if (!next || next.at <= stop.at) return [stop];
    return Array.from({ length: 12 }, (_, step): Stop => {
      const share = step / 12;
      const mix = (from: number, to: number) => from + (to - from) * share;
      return { at: mix(stop.at, next.at), alpha: mix(stop.alpha, next.alpha), rgb: stop.rgb.map((value, side) => shut(mix(open(value), open(next.rgb[side]!)))) as unknown as Rgb };
    });
  });
}

/** 整組圖形再套用一次位置。 */
export function moveNodes(nodes: readonly SceneNode[], by: Matrix): SceneNode[] {
  const clip = (one: Clip): Clip => ({ parts: one.parts.map((part) => ({ ...part, matrix: multiply(by, part.matrix), clips: part.clips.map(clip) })) });
  const paint = (one: Paint): Paint => ('gradient' in one ? { ...one, gradient: { ...one.gradient, matrix: multiply(by, one.gradient.matrix) } }
    : 'tile' in one ? { ...one, tile: { ...one.tile, matrix: multiply(by, one.tile.matrix) } } : one);
  return nodes.map((node): SceneNode => {
    if (node.kind === 'image') return { ...node, matrix: multiply(by, node.matrix) };
    if (node.kind === 'group') return { ...node, nodes: moveNodes(node.nodes, by), clips: node.clips.map(clip), ...(node.mask && { mask: { ...node.mask, nodes: moveNodes(node.mask.nodes, by) } }) };
    const { fill, stroke } = node;
    return { ...node, matrix: multiply(by, node.matrix), ...(fill && { fill: paint(fill) }), ...(stroke && { stroke: { ...stroke, paint: paint(stroke.paint) } }) };
  });
}

/** 還沒解碼的圖片：先記下要放進哪個框。 */
export interface FramedImage extends ImageNode { frame: Size; align: string | null }

/** 知道圖片多大之後，換算成邊長 1 的正方形要放在哪裡；超出框的裁掉。 */
export function placeImage({ matrix, frame, align }: Pick<FramedImage, 'matrix' | 'frame' | 'align'>, { width, height }: Size): { matrix: Matrix; clips: Clip[] } | null {
  const wide = frame.width >= 0 ? frame.width : frame.height >= 0 ? (frame.height * width) / height : width;
  const tall = frame.height >= 0 ? frame.height : (wide * height) / width;
  if (!(wide > 0 && tall > 0)) return null;
  const fit = fitBox({ x: 0, y: 0, width, height }, { width: wide, height: tall }, align);
  return {
    matrix: multiply(multiply(matrix, fit.matrix), [width, 0, 0, height, 0, 0]),
    clips: fit.slice ? [{ parts: [{ path: rectPath(0, 0, wide, tall), matrix, rule: 'nonzero', clips: [] }] }] : [],
  };
}
