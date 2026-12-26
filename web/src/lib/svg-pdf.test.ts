// @vitest-environment jsdom
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { SvgWriter, type HiddenText } from './svg-pdf';
import { expandUses, moveNodes, readScene, type GroupNode, type PathNode, type ReadColor, type SceneNode } from './svg-scene';

/** 測試環境沒有完整的樣式計算，這裡只看屬性、`style` 與繼承，足夠分辨有沒有讀對。 */
const DEFAULTS: Record<string, string> = {
  fill: 'black', stroke: 'none', 'stroke-width': '1', 'fill-opacity': '1', 'stroke-opacity': '1', 'fill-rule': 'nonzero', 'clip-rule': 'nonzero', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter',
  'stroke-miterlimit': '4', 'stroke-dasharray': 'none', 'stroke-dashoffset': '0', visibility: 'visible', color: 'black', 'font-size': '16px', 'paint-order': 'normal',
  'marker-start': 'none', 'marker-mid': 'none', 'marker-end': 'none', 'color-interpolation': 'sRGB',
};
const OWN: Record<string, string> = { opacity: '1', 'clip-path': 'none', mask: 'none', filter: 'none', display: 'inline', 'mix-blend-mode': 'normal', isolation: 'auto', overflow: 'visible', transform: 'none', 'stop-color': 'black', 'stop-opacity': '1' };
function styleOf(element: Element): CSSStyleDeclaration {
  const read = (name: string): string => {
    const written = (one: Element) => (one as SVGElement).style?.getPropertyValue(name) || one.getAttribute(name);
    if (name in OWN) return (name === 'transform' ? null : written(element)) ?? OWN[name]!;
    if (!(name in DEFAULTS)) return '';
    for (let at: Element | null = element; at; at = at.parentElement) if (written(at)) return written(at)!;
    return DEFAULTS[name]!;
  };
  return new Proxy({}, {
    get: (_, key) => (key === 'getPropertyValue' ? read : read(String(key).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`))),
  }) as CSSStyleDeclaration;
}
const COLORS: Record<string, readonly [number, number, number]> = { black: [0, 0, 0], white: [1, 1, 1], red: [1, 0, 0], lime: [0, 1, 0], blue: [0, 0, 1] };
const readColor: ReadColor = (value) => (COLORS[value] ? { rgb: COLORS[value], alpha: 1 } : null);

function scene(inside: string, attributes = 'width="100" height="50"') {
  const root = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inside}</svg>`, 'image/svg+xml').documentElement as unknown as SVGSVGElement;
  const find = (id: string) => root.querySelector(`[id="${id}"]`);
  const size = { width: Number(root.getAttribute('width')), height: Number(root.getAttribute('height')) };
  const uses = expandUses(root, find, size);
  return readScene({ root, uses, size, find, styleOf, readColor, languages: ['zh-TW'] });
}
/** 攤平群組，只看畫了哪些形狀。 */
const paths = (nodes: readonly SceneNode[]): PathNode[] => nodes.flatMap((node) => (node.kind === 'group' ? paths(node.nodes) : node.kind === 'path' ? [node] : []));
const groups = (nodes: readonly SceneNode[]): GroupNode[] => nodes.flatMap((node) => (node.kind === 'group' ? [node, ...groups(node.nodes)] : []));

/** 做成 PDF 再讀回來，回傳所有畫圖指令與資源。 */
async function draw(inside: string, words: HiddenText[] = []) {
  const { nodes } = scene(inside);
  const document = await PDFDocument.create();
  const page = document.addPage([75, 37.5]);
  new SvgWriter(document).drawOn(page, { width: 100, height: 50, nodes, pictures: new Map(), words }, { x: 0, y: 0, width: 75, height: 37.5 });
  const saved = await PDFDocument.load(await document.save({ useObjectStreams: false }));
  const objects = saved.context.enumerateIndirectObjects().map(([, object]) => object);
  const streams = objects.filter((object) => object instanceof PDFRawStream).map((stream) => ({ dict: stream.dict.toString(), text: new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode()) }));
  return { text: streams.map(({ text }) => text).join('\n'), dicts: [...objects.map(String), ...streams.map(({ dict }) => dict)].join('\n') };
}

describe('readScene', () => {
  it('scales the view box into the page and passes styles down', () => {
    const [node] = paths(scene('<g fill="red" transform="translate(5 0)"><rect width="10" height="5"/></g>', 'width="100" height="50" viewBox="0 0 50 25"').nodes);
    expect(node!.matrix).toEqual([2, 0, 0, 2, 10, 0]);
    expect(node!.fill).toEqual({ rgb: [1, 0, 0], alpha: 1 });
    expect(node!.stroke).toBeUndefined();
  });

  it('draws what <use> points at, and gives up on circles', () => {
    const { nodes } = scene('<defs><rect id="r" width="4" height="4"/><g id="loop"><use href="#loop"/><rect width="1" height="1"/></g></defs><use href="#r" x="10" y="20" fill="lime"/><use href="#loop"/>');
    const [first, ...rest] = paths(nodes);
    expect(first!.matrix.slice(4)).toEqual([10, 20]);
    expect(first!.fill).toMatchObject({ rgb: [0, 1, 0] });
    expect(rest).toHaveLength(1);
  });

  it('leaves out hidden parts and definitions', () => {
    const { nodes } = scene('<defs><rect width="9" height="9"/></defs><g display="none"><rect width="1" height="1"/></g><rect visibility="hidden" width="2" height="2"/><symbol><rect width="3" height="3"/></symbol><rect width="0" height="4"/>');
    expect(paths(nodes)).toHaveLength(0);
  });

  it('follows gradients through their links, and keeps groups that fade together', () => {
    const { nodes } = scene('<defs><linearGradient id="a"><stop offset="0" stop-color="red"/><stop offset="50%" stop-color="blue" stop-opacity=".5"/></linearGradient><linearGradient id="b" href="#a" x2="0" y2="1" spreadMethod="reflect"/></defs><g opacity=".5"><rect width="10" height="5" fill="url(#b)"/></g>');
    const [node] = paths(nodes);
    expect(node!.fill).toMatchObject({ gradient: { radial: false, from: [0, 0, 0], to: [0, 1000, 0], spread: 'reflect', stops: [{ at: 0, rgb: [1, 0, 0], alpha: 1 }, { at: 0.5, rgb: [0, 0, 1], alpha: 0.5 }] } });
    expect(groups(nodes).map(({ opacity }) => opacity)).toContain(0.5);
  });

  it('reads clips and masks, and turns filters and text into later work', () => {
    const { nodes, effects, texts } = scene('<clipPath id="c"><circle r="5"/></clipPath><mask id="m"><rect width="10" height="10" fill="white"/></mask><rect clip-path="url(#c)" width="10" height="10"/><rect mask="url(#m)" width="10" height="10"/><filter id="f"/><rect filter="url(#f)" width="10" height="10"/><text>字</text>');
    const found = groups(nodes);
    expect(found.some(({ clips }) => clips[0]?.parts.length === 1)).toBe(true);
    expect(found.some(({ mask }) => mask && !mask.alpha && paths(mask.nodes).length === 1)).toBe(true);
    expect(effects).toHaveLength(1);
    expect(texts).toHaveLength(1);
  });

  it('puts markers on the corners of a line, turned to its direction', () => {
    const { nodes } = scene('<marker id="arrow" orient="auto" markerWidth="4" markerHeight="4" markerUnits="userSpaceOnUse"><path d="M0 0L4 0L0 4Z" fill="red"/></marker><path d="M0 0V20" stroke="black" fill="none" marker-end="url(#arrow)"/>');
    const marker = paths(nodes).at(-1)!;
    expect(marker.fill).toMatchObject({ rgb: [1, 0, 0] });
    expect(marker.matrix.map((value) => Math.round(value) + 0)).toEqual([0, 1, -1, 0, 0, 20]);
  });

  it('moves everything, clips and masks included', () => {
    const { nodes } = scene('<clipPath id="c"><rect width="5" height="5"/></clipPath><rect clip-path="url(#c)" width="10" height="10"/>');
    const moved = moveNodes(nodes, [1, 0, 0, 1, 7, 8]);
    expect(paths(moved)[0]!.matrix.slice(4)).toEqual([7, 8]);
    expect(groups(moved).find(({ clips }) => clips.length)!.clips[0]!.parts[0]!.matrix.slice(4)).toEqual([7, 8]);
  });
});

describe('SvgWriter', () => {
  it('writes shapes as lines and curves, upside up', async () => {
    const { text } = await draw('<path d="M1 2L30 4C5 6 7 8 9 10Z" fill="red" stroke="blue" stroke-width="2" stroke-dasharray="3 1"/>');
    expect(text).toContain('0.75 0 0 -0.75 0 37.5 cm');
    for (const part of ['1 2 m', '30 4 l', '5 6 7 8 9 10 c', '1 0 0 rg', '0 0 1 RG', '2 w', '[3 1] 0 d']) expect(text).toContain(part);
    expect(text).not.toContain('BI');
  });

  it('keeps gradients, patterns, masks and see-through parts as PDF features instead of pictures', async () => {
    const { dicts } = await draw('<linearGradient id="g"><stop stop-color="red" stop-opacity=".2"/><stop offset="1" stop-color="blue"/></linearGradient><pattern id="p" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="2" height="2"/></pattern><mask id="m"><rect width="50" height="50" fill="white"/></mask><rect width="20" height="20" fill="url(#g)"/><rect width="20" height="20" fill="url(#p)"/><rect mask="url(#m)" width="20" height="20"/><rect opacity=".5" width="20" height="20"/>');
    for (const part of ['/ShadingType 2', '/PatternType 1', '/S /Luminosity', '/ca 0.5']) expect(dicts).toContain(part);
    expect(dicts).not.toContain('/Subtype /Image');
  });

  it('adds invisible letters that can still be searched', async () => {
    const { text, dicts } = await draw('<rect width="1" height="1"/>', [{ letter: '字', width: 1, matrix: [10, 0, 0, -10, 5, 20] }]);
    expect(text).toContain('3 Tr');
    expect(text).toMatch(/<5B57>/i);
    expect(dicts).toContain('/ToUnicode');
  });
});
