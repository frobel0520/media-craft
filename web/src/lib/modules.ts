export type ModuleId = 'image' | 'cutout' | 'retouch' | 'video' | 'svg' | 'favicon' | 'gif' | 'audio' | 'pdf' | 'watermark';

export interface ToolModule {
  id: ModuleId;
  label: string;
  title: string;
  /** 使用者可能會輸入、但名稱裡沒有的說法。 */
  keywords: string;
}

export const MODULE_GROUPS: ReadonlyArray<{ title: string; modules: readonly ToolModule[] }> = [
  {
    title: '圖片',
    modules: [
      { id: 'image', label: '圖片壓縮與轉檔', title: '圖片工作台', keywords: '照片 相片 縮小 尺寸 旋轉 裁切 格式 exif gps 隱私 webp jpg jpeg png avif bmp ico compress resize convert' },
      { id: 'cutout', label: '圖片去背', title: '圖片去背', keywords: '照片 背景 透明 移除背景 background remove cutout' },
      { id: 'retouch', label: '圖片修整', title: '圖片修整', keywords: '照片 修圖 液化 仿製 筆刷 移除物件 清除 retouch clone' },
      { id: 'watermark', label: '圖片浮水印', title: '圖片浮水印', keywords: '照片 文字 水印 版權 watermark' },
      { id: 'svg', label: 'SVG 清理壓縮', title: 'SVG 清理', keywords: '向量 圖示 最佳化 vector icon optimize' },
      { id: 'favicon', label: 'Favicon / PWA 圖示', title: 'Favicon 與 PWA 圖示', keywords: '網站圖示 主畫面 ico icon apple touch manifest' },
    ],
  },
  {
    title: '影音',
    modules: [
      { id: 'video', label: '影片壓縮與轉檔', title: '影片壓縮與轉檔', keywords: '剪輯 截圖 速度 旋轉 裁剪 抽出音訊 mp4 webm mkv mov h264 vp9 av1 video compress' },
      { id: 'gif', label: 'GIF / 動圖最佳化', title: 'GIF 最佳化', keywords: '動畫 壓縮 縮小 貼圖 animation' },
      { id: 'audio', label: '音訊剪輯與轉檔', title: '音訊剪輯', keywords: '聲音 音樂 錄音 剪接 鈴聲 mp3 wav m4a ogg audio trim' },
    ],
  },
  {
    title: '文件',
    modules: [
      { id: 'pdf', label: 'PDF 工具', title: 'PDF 工具', keywords: '合併 分割 擷取 頁面 圖片轉pdf 文件 merge split' },
    ],
  },
];

export const MODULES: readonly ToolModule[] = MODULE_GROUPS.flatMap(({ modules }) => modules);

const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

/** 以空白分隔的每個詞都要出現在名稱或關鍵字裡；沒有輸入就回傳全部。 */
export function filterModuleGroups(query: string): typeof MODULE_GROUPS {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return MODULE_GROUPS;
  return MODULE_GROUPS.map(({ title, modules }) => ({
    title,
    modules: modules.filter((module) => {
      const text = normalize(`${title} ${module.label} ${module.title} ${module.keywords}`);
      return terms.every((term) => text.includes(term));
    }),
  })).filter(({ modules }) => modules.length > 0);
}

/** 網址 #gif 這種寫法可以直接開啟指定工具，方便加書籤或分享。 */
export function moduleFromHash(hash: string): ModuleId | null {
  const id = hash.replace(/^#/, '');
  return MODULES.find((module) => module.id === id)?.id ?? null;
}
