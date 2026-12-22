export interface SvgSettings {
  /** 移除標籤之間的空白與換行。 */
  collapseWhitespace: boolean;
  /** 有 viewBox 時移除最外層的 width／height。 */
  dropRootSize: boolean;
  /** 移除 <title> 與 <desc>。 */
  dropDescriptions: boolean;
  /** 座標保留的小數位數；null 代表不四捨五入。 */
  decimals: number | null;
}

export const DEFAULT_SVG_SETTINGS: SvgSettings = {
  collapseWhitespace: true,
  dropRootSize: false,
  dropDescriptions: false,
  decimals: null,
};

export const SVG_DECIMAL_CHOICES: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: '保留原始精度' },
  { value: 3, label: '小數 3 位（細節幾乎不變）' },
  { value: 2, label: '小數 2 位（一般圖示）' },
  { value: 1, label: '小數 1 位（較大的簡單圖形）' },
  { value: 0, label: '整數（可能明顯變形）' },
];

/** 對應 clean_svg_wasm 的 flags：位元 0–2 是開關，位元 8–11 是小數位數加一。 */
export function encodeSvgFlags(settings: SvgSettings): number {
  return (
    (settings.collapseWhitespace ? 1 : 0) |
    (settings.dropRootSize ? 2 : 0) |
    (settings.dropDescriptions ? 4 : 0) |
    (settings.decimals === null ? 0 : (settings.decimals + 1) << 8)
  );
}
