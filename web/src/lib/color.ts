/** 「#rrggbb」的紅、綠、藍，各 0–255。 */
export function rgbOf(hex: string): [number, number, number] {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
}

/** 相對亮度，0 是黑、1 是白（WCAG 2 的定義）。 */
export function luminance(hex: string): number {
  const [red, green, blue] = rgbOf(hex).map((value) => {
    const share = value / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** 兩個顏色的對比，1（一樣）到 21（黑與白）。 */
export function contrastRatio(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

export type Rgb = readonly [number, number, number];

export const COLOR_FORMATS = [{ id: 'hex', label: 'HEX' }, { id: 'rgb', label: 'RGB' }, { id: 'hsl', label: 'HSL' }] as const;
export type ColorFormat = (typeof COLOR_FORMATS)[number]['id'];

export const hexOf = (rgb: Rgb) => `#${rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`.toUpperCase();

/** 可以直接貼進設計軟體或 CSS 的寫法。 */
export function formatColor(rgb: Rgb, format: ColorFormat): string {
  if (format === 'hex') return hexOf(rgb);
  if (format === 'rgb') return `rgb(${rgb.join(', ')})`;
  const [red, green, blue] = rgb.map((value) => value / 255);
  const high = Math.max(red, green, blue);
  const spread = high - Math.min(red, green, blue);
  const light = high - spread / 2;
  const turn = !spread ? 0 : high === red ? ((green - blue) / spread + 6) % 6 : high === green ? (blue - red) / spread + 2 : (red - green) / spread + 4;
  const saturation = spread ? spread / (1 - Math.abs(2 * light - 1)) : 0;
  return `hsl(${Math.round(turn * 60) % 360}, ${Math.round(saturation * 100)}%, ${Math.round(light * 100)}%)`;
}
