import { describe, expect, it } from 'vitest';
import {
  ellipsePath, invert, isFlat, joinPaths, linesPath, moveBounds, multiply, parsePath, parseTransform, pathBounds, pathLength, rectPath, segments, strokesOf, type Matrix, type Path,
} from './svg-path';

const steps = (path: Path) => [...segments(path)].map(({ kind, at }) => [kind, ...path.points.slice(at, at + (kind === 'C' ? 6 : kind === 'Z' ? 0 : 2)).map((value) => Math.round(value * 100) / 100)].join(' '));
const round = (matrix: Matrix) => matrix.map((value) => Math.round(value * 1000) / 1000 + 0);

describe('parsePath', () => {
  it('reads absolute and relative commands, and repeated numbers without a command', () => {
    expect(steps(parsePath('M10 10 20 10l0 10H5v-5z'))).toEqual(['M 10 10', 'L 20 10', 'L 20 20', 'L 5 20', 'L 5 15', 'Z']);
    expect(steps(parsePath('m1-2.5.5.5'))).toEqual(['M 1 -2.5', 'L 1.5 -2']);
  });

  it('turns smooth and quadratic curves into cubic ones', () => {
    expect(steps(parsePath('M0 0C0 10 10 10 10 0S20-10 20 0'))).toEqual(['M 0 0', 'C 0 10 10 10 10 0', 'C 10 -10 20 -10 20 0']);
    expect(steps(parsePath('M0 0Q15 15 30 0T60 0'))).toEqual(['M 0 0', 'C 10 10 20 10 30 0', 'C 40 -10 50 -10 60 0']);
  });

  it('draws arcs along the circle, with flags written without spaces', () => {
    const half = parsePath('M0 10a10 10 0 0120 0');
    expect(pathBounds(half)).toMatchObject({ left: 0, right: 20, bottom: 10 });
    expect(pathBounds(half).top).toBeCloseTo(0, 2);
    expect(pathLength(half)).toBeCloseTo(Math.PI * 10, 1);
  });

  it('keeps what comes before a mistake', () => {
    expect(steps(parsePath('M0 0L10 10L20'))).toEqual(['M 0 0', 'L 10 10']);
    expect(steps(parsePath('L10 10'))).toEqual([]);
    expect(steps(parsePath('M0 0 L 5 5 x 9 9'))).toEqual(['M 0 0', 'L 5 5']);
  });
});

describe('shapes', () => {
  it('measures ellipses, rounded rectangles and polygons', () => {
    expect(pathBounds(ellipsePath(10, 20, 5, 8))).toEqual({ left: 5, top: 12, right: 15, bottom: 28 });
    expect(pathBounds(rectPath(1, 2, 30, 10, 99, 3))).toEqual({ left: 1, top: 2, right: 31, bottom: 12 });
    expect(steps(linesPath('0,0 10,0 10,10 5', true))).toEqual(['M 0 0', 'L 10 0', 'L 10 10', 'Z']);
  });

  it('measures a curve by where it goes, not by its handles', () => {
    expect(pathBounds(parsePath('M0 0C0 40 30 40 30 0')).bottom).toBeCloseTo(30, 5);
  });

  it('tells lines that have no area apart', () => {
    expect(isFlat(parsePath('M0 0L10 0L5 0Z'))).toBe(true);
    expect(isFlat(parsePath('M0 0L10 0L5 1Z'))).toBe(false);
  });

  it('splits and joins the separate strokes of a path', () => {
    const parts = strokesOf(parsePath('M0 0H5M10 0V5Z'));
    expect(parts.map(steps)).toEqual([['M 0 0', 'L 5 0'], ['M 10 0', 'L 10 5', 'Z']]);
    expect(steps(joinPaths(parts))).toEqual(['M 0 0', 'L 5 0', 'M 10 0', 'L 10 5', 'Z']);
  });
});

describe('transforms', () => {
  it('reads the functions SVG and CSS use', () => {
    expect(round(parseTransform('translate(10) scale(2,3)'))).toEqual([2, 0, 0, 3, 10, 0]);
    expect(round(parseTransform('rotate(90 10 10)'))).toEqual([0, 1, -1, 0, 20, 0]);
    expect(round(parseTransform('matrix(1 2 3 4 5 6)'))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(round(parseTransform('skewX(45)'))).toEqual([1, 0, 1, 1, 0, 0]);
    expect(round(parseTransform(null))).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('undoes a transform, unless it flattens everything', () => {
    const matrix: Matrix = [2, 1, 0, 3, 5, 7];
    expect(round(multiply(matrix, invert(matrix)!))).toEqual([1, 0, 0, 1, 0, 0]);
    expect(invert([1, 1, 1, 1, 0, 0])).toBeNull();
    expect(moveBounds({ left: 0, top: 0, right: 2, bottom: 1 }, [0, 1, -1, 0, 0, 0])).toEqual({ left: -1, top: 0, right: 0, bottom: 2 });
  });
});
