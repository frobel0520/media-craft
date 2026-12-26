/** SVG 的長度單位與 `viewBox`。 */

const UNITS: Record<string, number> = { px: 1, '': 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16 };
/** 長度換成 px；百分比以 `whole` 為準。寫錯或沒寫時用 `fallback`。 */
export function toPixels(text: string | null | undefined, whole: number, fallback = 0, fontSize = 16): number {
  const found = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(%|[a-z]*)\s*$/i.exec(text ?? '');
  if (!found) return fallback;
  const [value, unit] = [Number(found[1]), found[2]!.toLowerCase()];
  if (unit === '%') return (value / 100) * whole;
  if (unit === 'em' || unit === 'rem') return value * (unit === 'em' ? fontSize : 16);
  if (unit === 'ex' || unit === 'ch') return value * fontSize * 0.5;
  return value * (UNITS[unit] ?? NaN) || (UNITS[unit] ? 0 : fallback);
}

export function readViewBox(text: string | null): { x: number; y: number; width: number; height: number } | null {
  const [x, y, width, height, extra] = (text ?? '').trim().split(/[\s,]+/).map(Number);
  return width! > 0 && height! > 0 && Number.isFinite(x! + y!) && extra === undefined ? { x: x!, y: y!, width: width!, height: height! } : null;
}
