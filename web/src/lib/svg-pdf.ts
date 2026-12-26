import type { PDFContext, PDFDocument, PDFPage, PDFRef } from 'pdf-lib';
import { PDFName } from 'pdf-lib';
import { embedPicture, placePicture, type RawPicture } from './pdf-picture';
import {
  apply, IDENTITY, invert, isEmpty, isFlat, join, joinPaths, moveBounds, multiply, NOWHERE, pathBounds, rectPath, segments, strokesOf, Path, type Bounds, type Matrix,
} from './svg-path';
import type { Clip, Gradient, GroupNode, Paint, PathNode, SceneNode, Stop } from './svg-scene';

/** 找得到、選得到，但看不見的文字。座標是一個字的左下角與方向。 */
export interface HiddenText { letter: string; matrix: Matrix; /** 這個字多寬，字級是 1。 */ width: number }

export interface Drawing {
  /** 整張圖的大小。 */
  width: number;
  height: number;
  nodes: SceneNode[];
  pictures: Map<Blob, RawPicture>;
  words: HiddenText[];
}

/** PDF 的字典；函式庫的型別寫不出巢狀的內容。 */
type Dict = Parameters<PDFContext['obj']>[0];
type Entries = Record<string, unknown>;
type Resources = Record<'ExtGState' | 'Pattern' | 'Shading' | 'XObject' | 'Font', Record<string, PDFRef>>;

const short = (value: number) => (Math.abs(value) < 5e-5 ? '0' : String(Number(value.toFixed(4))));
/** 縮放的倍數可能很小，要留多一點位數。 */
const precise = (value: number) => (Math.abs(value) < 1e-9 ? '0' : Math.abs(value) >= 1 ? String(Number(value.toFixed(5))) : value.toFixed(9).replace(/0+$/, '').replace(/\.$/, ''));
const written = (matrix: Matrix) => matrix.map(precise).join(' ');
const isPlain = (matrix: Matrix) => matrix.every((value, index) => Math.abs(value - IDENTITY[index]!) < 1e-9);
const colorOf = (rgb: readonly number[], operator: 'rg' | 'RG') => {
  const [r, g, b] = rgb.map((value) => short(value));
  return r === g && g === b ? `${r} ${operator === 'rg' ? 'g' : 'G'}` : `${r} ${g} ${b} ${operator}`;
};
const box = ({ left, top, right, bottom }: Bounds) => [left, top, right, bottom];

function draw(path: Path, matrix: Matrix = IDENTITY): string {
  const parts: string[] = [];
  const { points } = path;
  const place = (at: number) => apply(matrix, points[at]!, points[at + 1]!).map(short).join(' ');
  for (const { kind, at } of segments(path)) {
    if (kind === 'Z') parts.push('h');
    else if (kind === 'M') parts.push(`${place(at)} m`);
    else if (kind === 'L') parts.push(`${place(at)} l`);
    else parts.push(`${place(at)} ${place(at + 2)} ${place(at + 4)} c`);
  }
  return parts.join('\n');
}

/** 只有一點、端點又是方形的線條，PDF 不會畫；改成一條看不出來的短線。 */
function dotted(path: Path, width: number): Path {
  const [x, y] = path.points as [number, number];
  if (path.kinds.length < 2 || path.points.some((value, index) => value !== (index % 2 ? y : x))) return path;
  const dot = new Path();
  dot.move(x, y);
  dot.line(x + width / 1000, y);
  return dot;
}

/** 看得到的範圍，包含線條；估大一點沒關係。 */
export function boundsOf(node: SceneNode): Bounds {
  if (node.kind === 'image') return moveBounds({ left: 0, top: 0, right: 1, bottom: 1 }, node.matrix);
  if (node.kind === 'group') {
    const inside = node.nodes.reduce((all, one) => join(all, boundsOf(one)), NOWHERE);
    return node.clips.reduce((all, clip) => {
      const area = clipBounds(clip);
      return { left: Math.max(all.left, area.left), top: Math.max(all.top, area.top), right: Math.min(all.right, area.right), bottom: Math.min(all.bottom, area.bottom) };
    }, inside);
  }
  const { path, matrix, stroke } = node;
  const bounds = pathBounds(path, matrix);
  if (!stroke || isEmpty(bounds)) return bounds;
  const [a, b, c, d] = matrix;
  const reach = (stroke.width / 2) * (stroke.join === 0 ? stroke.miter : Math.SQRT2) * Math.max(Math.hypot(a, c), Math.hypot(b, d));
  return { left: bounds.left - reach, top: bounds.top - reach, right: bounds.right + reach, bottom: bounds.bottom + reach };
}
const clipBounds = (clip: Clip) => clip.parts.reduce((all, { path, matrix }) => join(all, pathBounds(path, matrix)), NOWHERE);

/** 重複或來回的漸層，PDF 沒有，改成把顏色重複排到夠長。 */
function unroll(gradient: Gradient, area: Bounds): Gradient {
  const back = invert(gradient.matrix);
  if (gradient.spread === 'pad' || !back || isEmpty(area)) return gradient;
  const { from, to, radial, stops, spread } = gradient;
  const { left, top, right, bottom } = area;
  const corners = [apply(back, left, top), apply(back, right, top), apply(back, left, bottom), apply(back, right, bottom)];
  let [first, last] = [0, 1];
  if (radial) {
    const covers = (turn: number) => {
      const [x, y, radius] = [0, 1, 2].map((index) => from[index]! + (to[index]! - from[index]!) * turn) as [number, number, number];
      return corners.every(([cornerX, cornerY]) => Math.hypot(cornerX - x, cornerY - y) <= radius);
    };
    while (last < 200 && !covers(last)) last++;
  } else {
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const places = corners.map(([x, y]) => ((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy));
    [first, last] = [Math.max(-100, Math.floor(Math.min(...places))), Math.min(100, Math.ceil(Math.max(...places)))];
  }
  const count = Math.max(1, last - first);
  const all: Stop[] = [];
  for (let turn = first; turn < first + count; turn++) {
    const turned = spread === 'reflect' && turn % 2 !== 0 ? [...stops].reverse().map((stop) => ({ ...stop, at: 1 - stop.at })) : stops;
    const ends = [{ ...turned[0]!, at: 0 }, ...turned, { ...turned.at(-1)!, at: 1 }];
    all.push(...ends.map((stop) => ({ ...stop, at: (turn - first + stop.at) / count })));
  }
  const along = (turn: number) => [0, 1, 2].map((index) => from[index]! + (to[index]! - from[index]!) * turn) as [number, number, number];
  return { ...gradient, spread: 'pad', from: along(first), to: along(first + count), stops: all };
}

/** 一份內容串流：頁面、群組或樣板各一份，各有自己的資源清單。 */
class Content {
  private readonly lines: string[] = [];
  private readonly resources: Partial<Resources> = {};
  private readonly names = new Map<PDFRef, string>();
  constructor(private readonly writer: SvgWriter) {}

  add(...lines: string[]) { this.lines.push(...lines); }

  use(kind: keyof Resources, ref: PDFRef): string {
    let name = this.names.get(ref);
    if (!name) {
      this.names.set(ref, name = `${kind[0]}${this.names.size}`);
      (this.resources[kind] ??= {})[name] = ref;
    }
    return `/${name}`;
  }

  /** 存成可以重複畫的物件。`group` 是有透明度的群組。 */
  form(area: Bounds, group?: Entries): PDFRef {
    const { context } = this.writer;
    return context.register(context.flateStream(this.lines.join('\n'), {
      Type: 'XObject', Subtype: 'Form', BBox: box(area), Resources: this.resources as Dict, ...(group && { Group: group }),
    } as Parameters<PDFContext['flateStream']>[1]));
  }

  tile({ width, height, matrix }: { width: number; height: number; matrix: Matrix }): PDFRef {
    const { context } = this.writer;
    return context.register(context.flateStream(this.lines.join('\n'), {
      Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, width, height], XStep: width, YStep: height, Matrix: [...matrix], Resources: this.resources as Dict,
    } as Parameters<PDFContext['flateStream']>[1]));
  }
}

const TRANSPARENT = { Type: 'Group', S: 'Transparency', CS: 'DeviceRGB' };

export class SvgWriter {
  readonly context: PDFContext;
  private readonly states = new Map<string, PDFRef>();
  private readonly images = new Map<Blob, PDFRef>();
  private readonly profiles = new Map<string, PDFRef>();
  private pictures = new Map<Blob, RawPicture>();

  constructor(private readonly document: PDFDocument) { this.context = document.context; }

  /** 畫在頁面的這個位置，單位是點，左下角為原點。 */
  drawOn(page: PDFPage, { width, height, nodes, pictures, words }: Drawing, place: { x: number; y: number; width: number; height: number }) {
    this.pictures = pictures;
    const area = { left: 0, top: 0, right: width, bottom: height };
    const content = new Content(this);
    this.nodes(nodes, content, area);
    if (words.length) this.words(words, content);
    // 混合方式只和圖裡面的東西混合，不和紙混合。
    const form = content.form(area, blends(nodes) ? { ...TRANSPARENT, I: true } : undefined);
    const name = page.node.newXObject('Svg', form);
    const matrix: Matrix = [place.width / width, 0, 0, -place.height / height, place.x, place.y + place.height];
    const stream = this.context.register(this.context.flateStream(`q ${written(matrix)} cm ${name} Do Q`));
    page.node.addContentStream(stream);
  }

  private state(entries: Record<string, unknown>): PDFRef {
    const key = JSON.stringify(entries, (_, value) => (value && typeof value === 'object' && 'objectNumber' in value ? String(value) : value));
    let ref = this.states.get(key);
    if (!ref) this.states.set(key, ref = this.context.register(this.context.obj({ Type: 'ExtGState', ...entries } as Dict)));
    return ref;
  }

  private nodes(nodes: readonly SceneNode[], content: Content, area: Bounds) {
    for (const node of nodes) {
      if (node.kind === 'path') this.path(node, content);
      else if (node.kind === 'image') this.image(node.bytes, node.matrix, content);
      else this.group(node, content, area);
    }
  }

  private image(bytes: Blob, matrix: Matrix, content: Content) {
    const picture = this.pictures.get(bytes);
    if (!picture) return;
    let ref = this.images.get(bytes);
    if (!ref) this.images.set(bytes, ref = embedPicture(this.document, picture, this.profiles));
    // PDF 的圖片是上下顛倒的。
    const turned = placePicture(picture.orientation, { x: 0, y: 0, width: 1, height: 1 });
    content.add(`q ${written(multiply(multiply(matrix, [1, 0, 0, -1, 0, 1]), turned))} cm ${content.use('XObject', ref)} Do Q`);
  }

  private group(node: GroupNode, content: Content, area: Bounds) {
    const { nodes, opacity, blend, isolate, clips, mask } = node;
    if (!nodes.length || clips.some(({ parts }) => !parts.length)) return;
    const inside = boundsOf(node);
    if (isEmpty(inside)) return;
    const [plain, hard] = [clips.map(simpleClip), [] as Clip[]];
    content.add('q');
    clips.forEach((clip, index) => { if (plain[index]) content.add(plain[index]!); else hard.push(clip); });
    // 每一種遮罩都要自己一層。
    const masks: Array<{ nodes: SceneNode[]; alpha: boolean }> = hard.map((clip) => ({ nodes: whole(clip), alpha: true }));
    if (mask) masks.push(mask);
    if (opacity === 1 && !blend && !isolate && !masks.length) this.nodes(nodes, content, area);
    else {
      const inner = new Content(this);
      this.nodes(nodes, inner, inside);
      let form = inner.form(inside, { ...TRANSPARENT, ...((isolate || blend || opacity < 1 || mask) && { I: true }) });
      masks.forEach((one, index) => {
        const last = index === masks.length - 1;
        const state = { SMask: this.softMask(one.nodes, one.alpha ? 'Alpha' : 'Luminosity', inside) };
        if (last) content.add(`${content.use('ExtGState', this.state({ ...state, ...outer(opacity, blend) }))} gs`);
        else {
          const wrapped = new Content(this);
          wrapped.add(`q ${wrapped.use('ExtGState', this.state(state))} gs ${wrapped.use('XObject', form)} Do Q`);
          form = wrapped.form(inside, { ...TRANSPARENT, I: true });
        }
      });
      if (!masks.length && (opacity < 1 || blend)) content.add(`${content.use('ExtGState', this.state(outer(opacity, blend)))} gs`);
      content.add(`${content.use('XObject', form)} Do`);
    }
    content.add('Q');
  }

  private softMask(nodes: readonly SceneNode[], kind: 'Alpha' | 'Luminosity', area: Bounds): PDFRef {
    const content = new Content(this);
    this.nodes(nodes, content, area);
    return this.context.register(this.context.obj({ Type: 'Mask', S: kind, G: content.form(area, { ...TRANSPARENT, I: true }) } as unknown as Dict));
  }

  private path(node: PathNode, content: Content) {
    const { path, matrix, rule, fill, stroke, strokeFirst } = node;
    // 半透明的樣板各家閱讀器畫得不一樣，包成一組再變淡。
    const faded = [fill, stroke?.paint].find((paint) => paint && 'tile' in paint && paint.alpha < 1);
    if (faded) {
      const half = { kind: 'path', path, matrix, rule } as const;
      const parts: GroupNode[] = [];
      const wrap = (one: PathNode, { alpha }: Paint) => parts.push({ kind: 'group', nodes: [one], opacity: 'tile' in (one.fill ?? one.stroke!.paint) ? alpha : 1, blend: '', isolate: false, clips: [] });
      const clear = (paint: Paint): Paint => ('tile' in paint ? { ...paint, alpha: 1 } : paint);
      if (fill) wrap({ ...half, fill: clear(fill) }, fill);
      if (stroke) wrap({ ...half, stroke: { ...stroke, paint: clear(stroke.paint) } }, stroke.paint);
      for (const part of strokeFirst ? parts.reverse() : parts) this.group(part, content, boundsOf(part));
      return;
    }
    const plain = isPlain(matrix);
    const strokes = strokesOf(path);
    const solidParts = strokes.filter((one) => !isFlat(one));
    const shape = draw(solidParts.length === strokes.length ? path : joinPaths(solidParts));
    const outline = stroke?.cap === 2 ? draw(joinPaths(strokes.map((one) => dotted(one, stroke.width)))) : solidParts.length === strokes.length ? shape : draw(path);
    const even = rule === 'evenodd' ? '*' : '';
    const strokeSettings = stroke && [
      `${precise(stroke.width)} w`, stroke.cap && `${stroke.cap} J`, stroke.join && `${stroke.join} j`, stroke.join === 0 && stroke.miter !== 10 && `${short(stroke.miter)} M`,
      stroke.dash.length > 0 && `[${stroke.dash.map((one) => precise(stroke.cap === 2 ? Math.max(one, stroke.width / 1000) : one)).join(' ')}] ${short(stroke.offset)} d`,
    ].filter(Boolean).join(' ');
    const solid = (paint?: Paint) => (paint && 'rgb' in paint && paint.alpha === 1 ? paint.rgb : null);
    const [inside, line] = [solid(fill), solid(stroke?.paint)];
    if (inside && line && !strokeFirst && shape === outline) {
      content.add('q', ...(plain ? [] : [`${written(matrix)} cm`]), `${colorOf(inside, 'rg')} ${colorOf(line, 'RG')} ${strokeSettings}`, shape, `B${even}`, 'Q');
      return;
    }
    const paintWith = (paint: Paint, operator: 'rg' | 'RG', settings: string, drawn: string, finish: string) => {
      if (!drawn) return;
      const before = this.paint(paint, operator, content, boundsOf(node));
      if (before) content.add('q', before, ...(plain ? [] : [`${written(matrix)} cm`]), ...(settings ? [settings] : []), drawn, finish, 'Q');
    };
    const steps = [
      () => { if (fill) paintWith(fill, 'rg', '', shape, `f${even}`); },
      () => { if (stroke) paintWith(stroke.paint, 'RG', strokeSettings || '', outline, 'S'); },
    ];
    for (const step of strokeFirst ? steps.reverse() : steps) step();
  }

  /** 設定顏色、漸層或樣板；回傳要先寫的指令。 */
  private paint(paint: Paint, operator: 'rg' | 'RG', content: Content, area: Bounds): string | null {
    const states: Record<string, unknown> = paint.alpha < 1 ? { [operator === 'rg' ? 'ca' : 'CA']: Number(paint.alpha.toFixed(4)) } : {};
    let color: string;
    if ('rgb' in paint) color = colorOf(paint.rgb, operator);
    else {
      const names = operator === 'rg' ? ['cs', 'scn'] : ['CS', 'SCN'];
      let pattern: PDFRef;
      if ('tile' in paint) {
        const inner = new Content(this);
        const { tile } = paint;
        this.nodes(tile.nodes, inner, { left: 0, top: 0, right: tile.width, bottom: tile.height });
        pattern = inner.tile(tile);
      } else {
        const gradient = unroll(paint.gradient, area);
        pattern = this.context.register(this.context.obj({ Type: 'Pattern', PatternType: 2, Shading: this.shading(gradient, false), Matrix: [...gradient.matrix] } as Dict));
        // 透明度也跟著變的漸層：另外做一張只有深淺的當遮罩。
        if (gradient.stops.some(({ alpha }) => alpha < 1)) {
          const shade = new Content(this);
          const gray = this.context.register(this.context.obj({ Type: 'Pattern', PatternType: 2, Shading: this.shading(gradient, true), Matrix: [...gradient.matrix] } as Dict));
          shade.add(`/Pattern cs ${shade.use('Pattern', gray)} scn`, draw(rectPath(area.left, area.top, area.right - area.left, area.bottom - area.top)), 'f');
          const form = shade.form(area, { ...TRANSPARENT, I: true });
          states.SMask = this.context.register(this.context.obj({ Type: 'Mask', S: 'Luminosity', G: form } as unknown as Dict));
        }
      }
      color = `/Pattern ${names[0]} ${content.use('Pattern', pattern)} ${names[1]}`;
    }
    return Object.keys(states).length ? `${content.use('ExtGState', this.state(states))} gs ${color}` : color;
  }

  /** 不透明度也寫成 RGB 的灰色：寫成單純的灰階時，Ghostscript 會多換算一次亮度，畫得太淡。 */
  private shading({ radial, from, to, stops }: Gradient, alphaOnly: boolean): PDFRef {
    const value = ({ rgb, alpha }: Stop) => (alphaOnly ? [alpha, alpha, alpha] : [...rgb]).map((one) => Number(one.toFixed(4)));
    const all = [...(stops[0]!.at > 0 ? [{ ...stops[0]!, at: 0 }] : []), ...stops, ...(stops.at(-1)!.at < 1 ? [{ ...stops.at(-1)!, at: 1 }] : [])];
    // 頭尾兩個顏色排在同一個位置時，留一點點寬度，延伸出去的顏色才會對。
    const last = all.length - 1;
    if (last > 1 && all[1]!.at === 0) all.splice(1, 1, { ...all[1]!, at: 0.0001 });
    if (last > 1 && all[last - 1]!.at === 1) all.splice(last - 1, 1, { ...all[last - 1]!, at: 0.9999 });
    const pieces = all.slice(1).flatMap((stop, index) => (stop.at - all[index]!.at > 1e-6 ? [{ start: all[index]!, end: stop }] : []));
    const functions = pieces.map(({ start, end }) => ({ FunctionType: 2, Domain: [0, 1], C0: value(start), C1: value(end), N: 1 }));
    const whole = functions.length === 1 ? functions[0] : {
      FunctionType: 3, Domain: [0, 1], Functions: functions, Bounds: pieces.slice(1).map(({ start }) => start.at), Encode: functions.flatMap(() => [0, 1]),
    };
    return this.context.register(this.context.obj({
      ShadingType: radial ? 3 : 2, ColorSpace: 'DeviceRGB', Coords: radial ? [...from, ...to] : [from[0], from[1], to[0], to[1]],
      Function: whole, Extend: [true, true],
    } as Dict));
  }

  /** 看不見的字，讓整張圖還是可以搜尋與複製。字型裡每個字都是空白的。 */
  private words(words: readonly HiddenText[], content: Content) {
    const { context } = this;
    const letters = [...new Set(words.map(({ letter }) => letter))];
    const codes = new Map(letters.map((letter, index) => [letter, index]));
    const fonts: PDFRef[] = [];
    for (let start = 0; start < letters.length; start += 256) {
      const some = letters.slice(start, start + 256);
      const hex = (value: number, digits: number) => value.toString(16).padStart(digits, '0').toUpperCase();
      const unicode = (letter: string) => Array.from({ length: letter.length }, (_, index) => hex(letter.charCodeAt(index), 4)).join('');
      const lines: string[] = [];
      for (let at = 0; at < some.length; at += 100) {
        const part = some.slice(at, at + 100);
        lines.push(`${part.length} beginbfchar`, ...part.map((letter, index) => `<${hex(at + index, 2)}> <${unicode(letter)}>`), 'endbfchar');
      }
      const map = [
        '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapType 2 def /CMapName /Words def', '1 begincodespacerange <00> <FF> endcodespacerange', ...lines, 'endcmap end end',
      ].join('\n');
      // 範圍要寫出來，Chrome 的閱讀器會略過沒有大小的字。
      const blank = context.register(context.flateStream('1000 0 0 -200 1000 800 d1'));
      const names = some.map((_, index) => `g${index}`);
      fonts.push(context.register(context.obj({
        Type: 'Font', Subtype: 'Type3', FontBBox: [0, -200, 1000, 800], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], FirstChar: 0, LastChar: some.length - 1,
        Widths: some.map(() => 1000), CharProcs: Object.fromEntries(names.map((name) => [name, blank])), Resources: {},
        Encoding: { Type: 'Encoding', Differences: [0, ...names.map((name) => PDFName.of(name))] }, ToUnicode: context.register(context.flateStream(map)),
      } as unknown as Dict)));
    }
    content.add('BT 3 Tr');
    let now = -1;
    for (const { letter, matrix, width } of words) {
      const code = codes.get(letter)!;
      const font = code >> 8;
      if (font !== now) content.add(`${content.use('Font', fonts[font]!)} 1 Tf`);
      now = font;
      // 每個字都是一個字級寬，用橫向縮放換成真正的寬度。
      content.add(`${short(width * 100)} Tz ${written(matrix)} Tm <${(code & 255).toString(16).padStart(2, '0')}> Tj`);
    }
    content.add('ET');
  }
}

const outer = (opacity: number, blend: string) => ({ ...(opacity < 1 && { ca: Number(opacity.toFixed(4)) }), ...(blend && { BM: blend }) });
const blends = (nodes: readonly SceneNode[]): boolean => nodes.some((node) => node.kind === 'group' && (!!node.blend || blends(node.nodes)));

/** 一般的裁切；好幾個形狀疊在一起時，PDF 的裁切算出來會不對，回傳 null 改用遮罩。 */
function simpleClip({ parts }: Clip): string | null {
  if (parts.some(({ clips }) => clips.length)) return null;
  if (parts.length > 1) {
    if (parts.length > 200 || new Set(parts.map(({ rule }) => rule)).size > 1) return null;
    const areas = parts.map(({ path, matrix }) => pathBounds(path, matrix));
    const touches = (one: Bounds, other: Bounds) => one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;
    if (areas.some((area, index) => areas.slice(index + 1).some((other) => touches(area, other)))) return null;
  }
  return [...parts.map(({ path, matrix }) => draw(path, matrix)), `W${parts[0]!.rule === 'evenodd' ? '*' : ''} n`].join('\n');
}

const whole = (clip: Clip): SceneNode[] => clip.parts.map(({ path, matrix, rule, clips }) => {
  const shape: PathNode = { kind: 'path', path, matrix, rule, fill: { rgb: [0, 0, 0], alpha: 1 } };
  return clips.length ? { kind: 'group', nodes: [shape], opacity: 1, blend: '', isolate: false, clips } : shape;
});
