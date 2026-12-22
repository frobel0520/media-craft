export interface FaviconOptions {
  siteName: string;
  /** #rrggbb；iPhone 與 Android 主畫面圖示不支援透明，要有底色。 */
  background: string;
  /** 主畫面圖示四邊的留白比例，0–0.3。 */
  padding: number;
  /** 圖示放在網站的哪個路徑。 */
  path: string;
}

export const DEFAULT_FAVICON_OPTIONS: FaviconOptions = {
  siteName: '我的網站',
  background: '#ffffff',
  padding: 0.1,
  path: '/',
};

/** Android 會把圖示裁成圓形等形狀，只保證中央直徑 80% 的圓看得見；正方形要連四角都在圓內，邊長是 0.8 ÷ √2。 */
const MASKABLE_MAX_CONTENT = 0.56;

export interface IconSpec {
  size: number;
  name: string;
  type: 'image/x-icon' | 'image/png';
  /** 有值代表要鋪底色，數字是圖案占邊長的比例。 */
  filledContent: number | null;
}

export function iconSpecs({ padding }: FaviconOptions): IconSpec[] {
  const content = 1 - 2 * Math.min(0.3, Math.max(0, padding));
  return [
    { size: 32, name: 'favicon.ico', type: 'image/x-icon', filledContent: null },
    { size: 192, name: 'icon-192.png', type: 'image/png', filledContent: null },
    { size: 512, name: 'icon-512.png', type: 'image/png', filledContent: null },
    { size: 180, name: 'apple-touch-icon.png', type: 'image/png', filledContent: content },
    { size: 512, name: 'icon-maskable-512.png', type: 'image/png', filledContent: Math.min(content, MASKABLE_MAX_CONTENT) },
  ];
}

/** 補齊前後斜線；空白視為網站根目錄。 */
export function normalizePath(path: string): string {
  const parts = path.trim().split('/').filter(Boolean).map(encodeURIComponent);
  return parts.length > 0 ? `/${parts.join('/')}/` : '/';
}

export function buildManifest(options: FaviconOptions): string {
  const base = normalizePath(options.path);
  const name = options.siteName.trim() || DEFAULT_FAVICON_OPTIONS.siteName;
  const manifest = {
    name,
    short_name: name,
    start_url: '/',
    display: 'standalone',
    background_color: options.background,
    theme_color: options.background,
    icons: [
      { src: `${base}icon-192.png`, sizes: '192x192', type: 'image/png' },
      { src: `${base}icon-512.png`, sizes: '512x512', type: 'image/png' },
      { src: `${base}icon-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** 路徑經過 encodeURIComponent，底色只接受 #rrggbb，貼進網頁不會破壞標籤。 */
export function buildHtmlSnippet(options: FaviconOptions): string {
  const base = normalizePath(options.path);
  const color = /^#[0-9a-f]{6}$/i.test(options.background) ? options.background : DEFAULT_FAVICON_OPTIONS.background;
  return [
    `<link rel="icon" href="${base}favicon.ico" sizes="32x32">`,
    `<link rel="icon" href="${base}icon-192.png" type="image/png" sizes="192x192">`,
    `<link rel="apple-touch-icon" href="${base}apple-touch-icon.png">`,
    `<link rel="manifest" href="${base}site.webmanifest">`,
    `<meta name="theme-color" content="${color}">`,
  ].join('\n');
}
