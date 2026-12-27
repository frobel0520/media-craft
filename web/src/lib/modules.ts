export type ModuleId = 'image' | 'cutout' | 'id-photo' | 'id-copy' | 'sticker' | 'retouch' | 'redact' | 'annotate' | 'video' | 'video-noise' | 'video-shots' | 'svg' | 'favicon' | 'qr-code' | 'barcode' | 'labels' | 'code-reader' | 'colors' | 'vector' | 'raw' | 'video-batch' | 'video-merge' | 'video-layout' | 'video-key' | 'video-steady' | 'video-split' | 'subtitle' | 'gif' | 'gif-edit' | 'gif-maker' | 'gif-convert' | 'photo-video' | 'audio-video' | 'audio' | 'audio-batch' | 'audio-merge' | 'audio-mix' | 'audio-split' | 'audio-tags' | 'pdf' | 'watermark' | 'collage' | 'split' | 'frame' | 'scan' | 'info' | 'rename' | 'duplicates' | 'photo-notes';

export interface ToolModule {
  id: ModuleId;
  /** 側欄、頂列、分頁標題與頁面標題共用同一個名稱。 */
  label: string;
}

/** 首頁與側欄用同一套分類、同一個順序。 */
export const CATEGORY_TITLES = ['圖片', '影片', 'GIF', '音訊', 'PDF', '其他'] as const;
/** 首頁的分頁標題；`index.html` 與 `site.webmanifest` 要一樣。 */
export const SITE_TITLE = 'media-craft · 圖片、影片與 PDF 工具，檔案不上傳';

export type CategoryTitle = (typeof CATEGORY_TITLES)[number];

export const MODULE_GROUPS: ReadonlyArray<{ title: CategoryTitle; modules: readonly ToolModule[] }> = [
  {
    title: '圖片',
    modules: [
      { id: 'image', label: '圖片壓縮與轉檔' },
      { id: 'cutout', label: '圖片去背' },
      { id: 'id-photo', label: '製作證件照' },
      { id: 'id-copy', label: '製作證件影本' },
      { id: 'retouch', label: '移除雜物與修圖' },
      { id: 'annotate', label: '圖片加文字與標註' },
      { id: 'watermark', label: '圖片加浮水印' },
      { id: 'redact', label: '圖片打碼' },
      { id: 'collage', label: '圖片拼貼與長圖' },
      { id: 'split', label: '圖片分割' },
      { id: 'frame', label: '圖片邊框與圓角' },
      { id: 'sticker', label: '製作貼圖' },
      { id: 'vector', label: '圖片轉 SVG' },
      { id: 'raw', label: '相機 RAW 轉 JPG' },
      { id: 'duplicates', label: '找出重複的照片' },
      { id: 'photo-notes', label: '修改照片日期與 DPI' },
      { id: 'colors', label: '查圖片色碼' },
    ],
  },
  {
    title: '影片',
    modules: [
      { id: 'video', label: '影片工具' },
      { id: 'video-merge', label: '合併影片' },
      { id: 'video-split', label: '影片切成好幾段' },
      { id: 'video-layout', label: '影片並排與子母畫面' },
      { id: 'video-steady', label: '影片防手震' },
      { id: 'video-noise', label: '影片去雜訊' },
      { id: 'video-shots', label: '影片自動截圖' },
      { id: 'video-key', label: '影片綠幕去背' },
      { id: 'photo-video', label: '照片做成影片' },
      { id: 'video-batch', label: '批次處理影片' },
      { id: 'subtitle', label: '字幕檔轉檔與調整' },
    ],
  },
  {
    title: 'GIF',
    modules: [
      { id: 'gif', label: '壓縮 GIF' },
      { id: 'gif-edit', label: 'GIF 編輯與轉檔' },
      { id: 'gif-maker', label: '合成與合併 GIF' },
      { id: 'gif-convert', label: 'GIF、WebP 互轉' },
    ],
  },
  {
    title: '音訊',
    modules: [
      { id: 'audio', label: '音訊工具' },
      { id: 'audio-merge', label: '合併音訊' },
      { id: 'audio-mix', label: '錄音加配樂' },
      { id: 'audio-split', label: '音訊切成好幾段' },
      { id: 'audio-batch', label: '批次轉換音訊' },
      { id: 'audio-tags', label: '修改歌曲資訊與封面' },
      { id: 'audio-video', label: '音訊轉影片' },
    ],
  },
  {
    title: 'PDF',
    modules: [
      { id: 'pdf', label: 'PDF 工具' },
      { id: 'scan', label: '拍照轉掃描檔' },
    ],
  },
  {
    title: '其他',
    modules: [
      { id: 'qr-code', label: '產生 QR Code' },
      { id: 'barcode', label: '產生條碼' },
      { id: 'labels', label: 'QR Code 與條碼貼紙' },
      { id: 'code-reader', label: '讀取 QR Code 與條碼' },
      { id: 'svg', label: '清理與壓縮 SVG' },
      { id: 'favicon', label: '產生網站圖示' },
      { id: 'info', label: '查看檔案資訊' },
      { id: 'rename', label: '批次改檔名' },
    ],
  },
];

export const MODULES: readonly ToolModule[] = MODULE_GROUPS.flatMap(({ modules }) => modules);

export const categoryOf = (tool: ModuleId): CategoryTitle => MODULE_GROUPS.find(({ modules }) => modules.some(({ id }) => id === tool))!.title;

/** 工具，以及要直接切到的模式。 */
export interface Place {
  tool: ModuleId;
  mode?: string;
}
