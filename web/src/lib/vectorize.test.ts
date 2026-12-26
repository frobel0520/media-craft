import { describe, expect, it } from 'vitest';
import { fitCurve, type FitOptions } from './fit-curve';
import type { Pixels } from './scan-detect';
import { traceOutlines } from './trace-outline';
import { guessKind, VECTOR_DEFAULTS, vectorize, vectorOptions, type VectorKind, type VectorSettings } from './vectorize';

type Rgba = readonly [number, number, number, number];
const WHITE: Rgba = [255, 255, 255, 255];
const BLACK: Rgba = [0, 0, 0, 255];
const BLUE: Rgba = [26, 115, 232, 255];
const RED: Rgba = [229, 57, 53, 255];

/** 每個像素取 8×8 點平均，邊緣才會有過渡色。 */
function picture(width: number, height: number, at: (x: number, y: number) => Rgba, smooth = true): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  const steps = smooth ? 8 : 1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sum = [0, 0, 0, 0];
    for (let j = 0; j < steps; j++) for (let i = 0; i < steps; i++) {
      const [r, g, b, a] = at(x + (i + 0.5) / steps, y + (j + 0.5) / steps);
      sum[0]! += r * a; sum[1]! += g * a; sum[2]! += b * a; sum[3]! += a;
    }
    data.set([sum[0]! / (sum[3]! || 1), sum[1]! / (sum[3]! || 1), sum[2]! / (sum[3]! || 1), sum[3]! / steps ** 2], (y * width + x) * 4);
  }
  return { width, height, data };
}

const trace = (image: Pixels, kind: VectorKind = 'logo', settings: Partial<VectorSettings> = {}, size: { width: number; height: number } = image) => (
  vectorize(image, size, vectorOptions(kind, { ...VECTOR_DEFAULTS[kind], ...settings })));

/** 把 SVG 的每個顏色畫成多邊形，看某一點是什麼顏色；沒有顏色是 null。 */
function reader(svg: string): (x: number, y: number) => string | null {
  const layers = [...svg.matchAll(/<path[^>]*?fill="(#\w+)"[^>]*? d="([^"]*)"/g)].map(([, fill, d]) => {
    const rings: number[][][] = [];
    let [x, y] = [0, 0];
    for (const [, letter, rest] of d!.matchAll(/([Mlcz])([^Mlcz]*)/g)) {
      const n = (rest!.match(/-?(\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
      if (letter === 'M') { [x, y] = [n[0]!, n[1]!]; rings.push([[x, y]]); } else if (letter === 'l') { x += n[0]!; y += n[1]!; rings.at(-1)!.push([x, y]); } else if (letter === 'c') {
        for (let step = 1; step <= 16; step++) {
          const t = step / 16; const s = 1 - t;
          rings.at(-1)!.push([0, 1].map((k) => [x, y][k]! + 3 * s * s * t * n[k]! + 3 * s * t * t * n[k + 2]! + t ** 3 * n[k + 4]!));
        }
        x += n[4]!; y += n[5]!;
      }
    }
    return { fill: fill!, rings };
  });
  return (px, py) => layers.filter(({ rings }) => {
    let inside = false;
    for (const ring of rings) ring.forEach(([x1, y1], i) => {
      const [x2, y2] = ring[(i + 1) % ring.length]!;
      if (y1! > py !== y2! > py && px < x1! + ((py - y1!) / (y2! - y1!)) * (x2! - x1!)) inside = !inside;
    });
    return inside;
  }).map(({ fill }) => fill).join('+') || null;
}
const letters = (svg: string) => [...svg.matchAll(/d="([^"]*)"/g)].map(([, d]) => d!.replace(/[^Mlcz]/g, ''));

describe('traceOutlines', () => {
  const labels = Uint8Array.from([1, 1, 2, 1, 3, 2, 1, 3, 2]);
  it('shares one line between neighbours and meets at junctions', () => {
    const lines = traceOutlines(labels, 3, 3, () => 0.5, () => true);
    const between = (a: number, b: number) => lines.filter(({ left, right }) => (left === a && right === b) || (left === b && right === a));
    expect(between(1, 2)).toHaveLength(1);
    expect(between(1, 3)).toHaveLength(1);
    expect(between(2, 3)).toHaveLength(1);
    // 三塊交會的地方是同一個路口。
    const inner = new Set(lines.filter(({ left, right }) => left < 9 && right < 9).flatMap(({ from, to }) => [from, to]));
    expect([...inner].filter((id) => lines.filter(({ from, to }) => from === id || to === id).length === 3).length).toBeGreaterThan(0);
  });

  it('knows which colour is on which side', () => {
    const dot = Uint8Array.from([1, 1, 1, 1, 2, 1, 1, 1, 1]);
    const ring = traceOutlines(dot, 3, 3, () => 0.5, () => true).find(({ from }) => from < 0)!;
    let area = 0;
    for (let i = 0; i < ring.points.length; i += 2) {
      const j = (i + 2) % ring.points.length;
      area += ring.points[i]! * ring.points[j + 1]! - ring.points[j]! * ring.points[i + 1]!;
    }
    // y 向下時，面積為正是順時針走，裡面在右手邊。
    expect(area > 0 ? ring.right : ring.left).toBe(2);
    expect(area > 0 ? ring.left : ring.right).toBe(1);
  });
});

describe('fitCurve', () => {
  const options: FitOptions = { line: 0.28, bow: 0.1, curve: 0.2, shortest: 8, reach: 4, relax: 0 };
  const circle = (radius: number) => Float64Array.from(Array.from({ length: Math.round(radius * 8) }, (_, i, { length } = { length: Math.round(radius * 8) }) => {
    const angle = (i / length) * Math.PI * 2;
    return [100 + Math.cos(angle) * radius, 100 + Math.sin(angle) * radius];
  }).flat());

  it('turns a circle into a few smooth curves', () => {
    const { start, pieces } = fitCurve(circle(60), true, options);
    expect(pieces.length / 6).toBeLessThanOrEqual(8);
    expect(pieces.some(Number.isNaN)).toBe(false);
    for (let i = 4; i < pieces.length; i += 6) expect(Math.hypot(pieces[i]! - 100, pieces[i + 1]! - 100)).toBeCloseTo(60, 0);
    expect(pieces.slice(-2)).toEqual([expect.closeTo(start[0], 5), expect.closeTo(start[1], 5)]);
  });

  it('keeps corners sharp and sides straight', () => {
    const side = (from: number[], to: number[]) => Array.from({ length: 40 }, (_, i) => from.map((value, k) => value + ((to[k]! - value) * i) / 40));
    const square = [side([0, 0], [40, 0]), side([40, 0], [40, 40]), side([40, 40], [0, 40]), side([0, 40], [0, 0])].flat();
    const { pieces } = fitCurve(Float64Array.from(square.flat()), true, options);
    expect(pieces.length / 6).toBe(4);
    expect(pieces.filter((_, i) => i % 6 < 4).every(Number.isNaN)).toBe(true);
  });
});

describe('vectorize', () => {
  const badge = (x: number, y: number): Rgba => (Math.hypot(x - 50, y - 50) < 30 ? (x > 40 && x < 60 && y > 40 && y < 60 ? WHITE : BLUE) : x > 90 && y > 20 && y < 80 && x < 110 ? RED : WHITE);

  it('keeps the exact colours and puts every point in exactly one shape', () => {
    const { svg, colors } = trace(picture(120, 100, badge));
    expect(new Set(colors)).toEqual(new Set(['#FFFFFF', '#1A73E8', '#E53935']));
    const at = reader(svg);
    const hex = (rgba: Rgba) => `#${rgba.slice(0, 3).map((value) => value.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
    for (let y = 2.3; y < 100; y += 5) for (let x = 2.3; x < 120; x += 5) {
      const near = [[-1, 0], [1, 0], [0, -1], [0, 1]].every(([dx, dy]) => badge(x + dx!, y + dy!) === badge(x, y));
      if (near) expect([x, y, at(x, y)]).toEqual([x, y, hex(badge(x, y))]);
    }
  });

  it('draws a rectangle with four straight lines at the right place', () => {
    const { svg } = trace(picture(60, 50, (x, y) => (x > 10.25 && x < 40.5 && y > 12 && y < 30.75 ? RED : WHITE)));
    const red = /fill="#E53935"[^>]* d="([^"]*)"/.exec(svg)![1]!;
    expect(red.replace(/[^Mlcz]/g, '')).toBe('Mllllz');
    const at = reader(svg);
    expect([at(10.05, 20), at(10.45, 20), at(40.3, 20), at(40.7, 20)]).toEqual(['#FFFFFF', '#E53935', '#E53935', '#FFFFFF']);
    expect([at(20, 30.55), at(20, 30.95)]).toEqual(['#E53935', '#FFFFFF']);
  });

  it('smooths the steps of a picture without soft edges', () => {
    const { svg } = trace(picture(160, 60, (x, y) => (y > 10 + x / 9 && y < 24 + x / 9 && x > 8 && x < 150 ? BLACK : WHITE), false));
    const lines = letters(svg).find((each) => each.length < 12)!;
    expect(lines.length).toBeLessThan(9);
  });

  it('covers the gaps between colours without making shapes fatter when enlarged', () => {
    const two = trace(picture(60, 50, (x) => (x < 30 ? RED : WHITE))).svg;
    expect(two.match(/<path [^>]*stroke="#\w+" vector-effect="non-scaling-stroke"/g)).toHaveLength(2);
    expect(trace(picture(60, 50, () => RED)).svg).not.toContain('stroke');
  });

  it('finds thin lines even though they have no flat area', () => {
    const { svg, colors } = trace(picture(100, 60, (_, y) => (Math.abs(y - 30) < 0.75 ? BLACK : BLUE)));
    expect(colors).toHaveLength(2);
    expect(reader(svg)(50, 30)).not.toBe('#1A73E8');
  });

  it('makes only the outside, or every spot of the same colour, transparent', () => {
    const image = picture(120, 100, badge);
    const outside = reader(trace(image, 'logo', { backdrop: 'outside' }).svg);
    expect([outside(5, 5), outside(50, 50), outside(30, 50)]).toEqual([null, '#FFFFFF', '#1A73E8']);
    const all = reader(trace(image, 'logo', { backdrop: 'all' }).svg);
    expect([all(5, 5), all(50, 50), all(30, 50)]).toEqual([null, null, '#1A73E8']);
  });

  it('leaves transparent areas out', () => {
    const at = reader(trace(picture(60, 60, (x, y) => (Math.hypot(x - 30, y - 30) < 20 ? RED : [0, 0, 0, 0]))).svg);
    expect([at(5, 5), at(30, 30), at(48, 30), at(52, 30)]).toEqual([null, '#E53935', '#E53935', null]);
  });

  it('splits line art into black and white, by hand or automatically', () => {
    const gray = (value: number): Rgba => [value, value, value, 255];
    const image = picture(60, 40, (x) => gray(x < 20 ? 40 : x < 40 ? 150 : 220));
    const auto = trace(image, 'mono');
    expect(auto.colors).toEqual(expect.arrayContaining(['#000000', '#FFFFFF']));
    expect(reader(auto.svg)(10, 20)).toBe('#000000');
    expect(reader(trace(image, 'mono', { threshold: 180 }).svg)(30, 20)).toBe('#000000');
    expect(reader(trace(image, 'mono', { threshold: 100, backdrop: 'all' }).svg)(30, 20)).toBeNull();
  });

  it('drops small spots unless every detail is wanted', () => {
    const spotted = picture(100, 100, (x, y) => (Math.hypot(x - 50, y - 50) < 2.4 ? BLACK : WHITE));
    expect(trace(spotted, 'logo', { detail: 100 }).colors).toHaveLength(2);
    expect(trace(spotted, 'logo', { detail: 0 }).colors).toHaveLength(1);
  });

  it('uses the size of the original picture', () => {
    const { svg } = trace(picture(60, 50, (x) => (x < 30 ? RED : WHITE)), 'logo', {}, { width: 1200, height: 1000 });
    expect(svg).toContain('width="1200" height="1000" viewBox="0 0 1200 1000"');
    expect(reader(svg)(595, 500)).toBe('#E53935');
    expect(reader(svg)(605, 500)).toBe('#FFFFFF');
  });

  it('copes with tiny and empty pictures', () => {
    expect(trace(picture(1, 1, () => RED)).colors).toEqual(['#E53935']);
    const empty = trace(picture(20, 20, () => [0, 0, 0, 0]));
    expect(empty).toMatchObject({ colors: [], shapes: 0 });
  });

  it('merges a noisy photo into larger patches', () => {
    let seed = 1;
    const noise = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const image = picture(200, 150, (x) => [60 + x / 2 + noise() * 40, 120 + noise() * 30, 200 - x / 2, 255], false);
    const photo = trace(image, 'photo');
    expect(photo.shapes).toBeLessThan(trace(image, 'logo', { colors: 30, detail: 100 }).shapes / 5);
    expect(photo.svg).not.toMatch(/NaN|Infinity/);
  });

  it('refuses a picture that would make a file nobody can open', () => {
    const more = picture(1200, 1200, (x, y) => (Math.floor(x) % 4 > 1 && Math.floor(y) % 3 === 1 ? BLACK : WHITE), false);
    expect(() => trace(more, 'logo', { detail: 100 })).toThrow('太零碎');
  });
});

describe('guessKind', () => {
  it('tells artwork, photos and scanned line art apart', () => {
    expect(guessKind(picture(60, 60, (x) => (x < 30 ? BLUE : WHITE)).data)).toBe('logo');
    expect(guessKind(picture(60, 60, (x) => (x < 30 ? BLACK : WHITE)).data)).toBe('logo');
    expect(guessKind(picture(200, 200, (x, y) => [x, y, (x + y) / 2, 255], false).data)).toBe('photo');
    const paper = (x: number, y: number) => 190 + ((x * 7 + y * 13) % 30);
    expect(guessKind(picture(200, 200, (x, y) => (Math.floor(x) % 20 === 0 ? BLACK : [paper(x, y), paper(x, y), paper(x, y), 255]), false).data)).toBe('mono');
    expect(guessKind(picture(10, 10, () => [0, 0, 0, 0]).data)).toBe('logo');
  });
});
