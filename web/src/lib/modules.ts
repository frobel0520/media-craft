export type ModuleId = 'image' | 'cutout' | 'retouch' | 'video' | 'svg' | 'favicon' | 'gif' | 'gif-maker' | 'audio' | 'pdf' | 'watermark' | 'collage';

export interface ToolModule {
  id: ModuleId;
  /** 側欄、頂列、分頁標題與頁面標題共用同一個名稱。 */
  label: string;
  /** 使用者可能會輸入、但名稱裡沒有的說法。 */
  keywords: string;
}

export const MODULE_GROUPS: ReadonlyArray<{ title: string; modules: readonly ToolModule[] }> = [
  {
    title: '圖片',
    modules: [
      { id: 'image', label: '圖片壓縮與轉檔', keywords: '照片 相片 縮小 尺寸 旋轉 裁切 格式 exif gps 隱私 webp jpg jpeg png avif bmp ico compress resize convert' },
      { id: 'cutout', label: '圖片去背', keywords: '照片 背景 透明 移除背景 background remove cutout' },
      { id: 'retouch', label: '圖片修整', keywords: '照片 修圖 液化 仿製 筆刷 移除物件 清除 retouch clone' },
      { id: 'collage', label: '圖片拼貼與長圖', keywords: '照片 截圖 拼接 合併 接圖 並排 對照 比較 格子 拼圖 collage stitch merge screenshot grid' },
      { id: 'watermark', label: '圖片浮水印', keywords: '照片 文字 水印 版權 商標 標誌 watermark logo' },
      { id: 'svg', label: 'SVG 清理與壓縮', keywords: '向量 圖示 最佳化 vector icon optimize' },
      { id: 'favicon', label: '網站圖示 Favicon', keywords: '主畫面 pwa ico icon apple touch manifest' },
    ],
  },
  {
    title: '影音',
    modules: [
      { id: 'video', label: '影片壓縮與轉檔', keywords: '剪輯 截圖 速度 旋轉 裁剪 取出音訊 封面 mp4 webm mkv mov h264 vp9 av1 video compress' },
      { id: 'gif', label: 'GIF 壓縮', keywords: '動圖 動畫 最佳化 縮小 貼圖 animation' },
      { id: 'gif-maker', label: '圖片合成 GIF', keywords: '照片 多張 動圖 動畫 幻燈片 連拍 製作 make create animation slideshow' },
      { id: 'audio', label: '音訊剪輯', keywords: '轉檔 聲音 音樂 錄音 剪接 鈴聲 mp3 wav m4a ogg audio trim' },
    ],
  },
  {
    title: '文件',
    modules: [
      { id: 'pdf', label: 'PDF 工具', keywords: '合併 分割 擷取 頁面 旋轉 轉正 刪除頁面 排序 圖片轉pdf pdf轉圖片 pdf轉jpg 文件 merge split rotate' },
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
      const text = normalize(`${title} ${module.label} ${module.keywords}`);
      return terms.every((term) => text.includes(term));
    }),
  })).filter(({ modules }) => modules.length > 0);
}

/** 網址 #gif 這種寫法可以直接開啟指定工具，方便加書籤或分享。 */
export function moduleFromHash(hash: string): ModuleId | null {
  const id = hash.replace(/^#/, '');
  return MODULES.find((module) => module.id === id)?.id ?? null;
}
