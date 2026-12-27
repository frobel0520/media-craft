import { describe, expect, it } from 'vitest';
import { diff, type Change } from './text-diff';

const list = (text: string) => Int32Array.from(text, (letter) => letter.charCodeAt(0));
/** 照找到的不同把前面那份改成後面那份。 */
function apply(a: Int32Array, b: Int32Array, changes: readonly Change[]): number[] {
  let at = 0;
  const parts = changes.flatMap(({ from, to, start, end }) => {
    const kept = a.subarray(at, from);
    at = to;
    return [kept, b.subarray(start, end)];
  });
  return [...parts, a.subarray(at)].flatMap((part) => Array.from(part));
}
const amount = (changes: readonly Change[]) => changes.reduce((sum, { from, to, start, end }) => sum + to - from + end - start, 0);
const random = (seed: number) => () => (seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x3c6ef372 | 0) >>> 8;

describe('finding what changed', () => {
  it('finds nothing in the same text, and everything when one side is empty', () => {
    expect(diff(list('abc'), list('abc'))).toEqual([]);
    expect(diff(list(''), list('ab'))).toEqual([{ from: 0, to: 0, start: 0, end: 2 }]);
    expect(diff(list('ab'), list(''))).toEqual([{ from: 0, to: 2, start: 0, end: 0 }]);
  });

  it('needs as few letters as possible', () => {
    const next = random(5);
    for (let round = 0; round < 400; round++) {
      const make = () => Int32Array.from({ length: next() % 14 }, () => next() % 4);
      const [a, b] = [make(), make()];
      const changes = diff(a, b);
      expect(apply(a, b, changes)).toEqual([...b]);
      const same = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) same[i]![j] = a[i - 1] === b[j - 1] ? same[i - 1]![j - 1]! + 1 : Math.max(same[i - 1]![j]!, same[i]![j - 1]!);
      expect(amount(changes)).toBe(a.length + b.length - 2 * same[a.length]![b.length]!);
    }
  });

  it('finds a few edits in a very long text, and stays quick when all of it is new', () => {
    const next = random(9);
    const a = Int32Array.from({ length: 300_000 }, () => next() % 3000);
    const b = [...a];
    b.splice(250_000, 3);
    b.splice(120_000, 0, 1, 2, 3, 4);
    b[7] = 9999;
    const changes = diff(a, Int32Array.from(b));
    expect(apply(a, Int32Array.from(b), changes)).toEqual(b);
    expect(amount(changes)).toBe(9);
    // 全部不同時最慢。整套測試一起跑時每一項都會變慢，所以不用太長的內容。
    const before = a.slice(0, 100_000);
    const other = Int32Array.from({ length: 100_000 }, () => next() % 3000);
    const start = performance.now();
    expect(apply(before, other, diff(before, other))).toEqual([...other]);
    expect(performance.now() - start).toBeLessThan(8000);
  });
});
