import { AUDIO_INPUT_ACCEPT } from './audio-format';
import { matchesAccept, PDF_ACCEPT as PDF, PHOTO_ACCEPT as PHOTO, RAW_ACCEPT } from './file-accept';
import { FEATURE_GAPS } from './feature-gaps';
import type { Place } from './modules';
import { MOVING_ACCEPT as MOVING } from './moving-kinds';
import { SUBTITLE_ACCEPT, SUBTITLED_VIDEO_ACCEPT } from './subtitle-file';
import { VIDEO_INPUT_ACCEPT } from './video-compress';

/** 使用者想做的一件事。一個工具通常能做好幾件，所以和工具分開列。 */
export interface Feature extends Place {
  /** 用使用者會說的話，動詞開頭。 */
  title: string;
  /** 網址的最後一段。別人可能已經加了書籤或分享出去，定了就不要改。 */
  slug: string;
  desc: string;
  /** 搜尋時說到這些對象就算符合。影片、GIF 與 SVG 看標題就知道，不用列。 */
  about?: ReadonlyArray<'圖片' | '音訊' | 'PDF'>;
  accept: string;
  /** 幾個功能共用同一個畫面時，說明這件事在哪裡做。 */
  hint?: string;
  /** 要先展開的那一組設定。 */
  part?: string;
  /** 進去後先替使用者設好的選項，例如「影片靜音」先關掉聲音。 */
  preset?: string;
  /** 使用者可能會輸入、但標題與說明裡沒有的說法。 */
  keywords: string;
}

const STILL = `${PHOTO},.avif,.bmp,.ico,image/avif,image/bmp,image/x-icon,image/vnd.microsoft.icon`;
const SVG = '.svg,image/svg+xml';
const GIF = '.gif,image/gif';
/** 可以放進 PDF 的圖片。 */
const PICTURE = `${PHOTO},.avif,.bmp,image/avif,image/bmp`;
/** 首頁能選的檔案都能改檔名。 */
const ANY_FILE = [STILL, '.apng,.heic,.heif,image/*', SVG, GIF, PDF, VIDEO_INPUT_ACCEPT, AUDIO_INPUT_ACCEPT, SUBTITLE_ACCEPT].join(',');
/** 記得住拍攝日期的照片。 */
const DATED = `${PHOTO},.heic,.heif,.avif,image/heic,image/heif,image/avif`;
/** 相機拍的照片與影片，才有拍攝日期。 */
const CAPTURED = `${DATED},${VIDEO_INPUT_ACCEPT}`;

export const FEATURES: readonly Feature[] = [
  { title: '壓縮圖片', slug: 'compress-image', desc: '縮小檔案，可指定 KB 上限', tool: 'image', mode: 'compress', preset: 'compress', part: 'compress', about: ['圖片'], accept: STILL,
    hint: '加入圖片就會壓好，格式不變。想更小就調低品質，或限制每張的大小。',
    keywords: '照片 相片 變小 太大 容量 檔案大小 瘦身 批次 compress photo' },
  { title: '壓縮 PNG', slug: 'compress-png', desc: '減少顏色，保留透明，尺寸不變', tool: 'image', mode: 'compress', preset: 'png', part: 'compress', about: ['圖片'], accept: '.png,image/png',
    hint: '加入圖片就會減少顏色，存成 PNG。',
    keywords: '圖片 透明 截圖 縮小 變小 太大 瘦身 壓縮png png壓縮 png變小 png太大 減色 索引色 調色盤 色盤 png8 256色 compress palette' },
  { title: '圖片轉檔', slug: 'convert-image', desc: '轉成 JPEG、PNG、WebP、AVIF 等', tool: 'image', mode: 'compress', preset: 'convert', part: 'output', about: ['圖片'], accept: `${STILL},${SVG},${GIF}`,
    hint: '在「輸出格式」選要轉成的格式。',
    keywords: '照片 轉換 格式 轉成 jpg bmp ico svg轉png webp轉jpg webp轉png png轉webp 無損webp webp無損 不失真 tiff轉jpg tiff轉png tif psd轉jpg psd轉png psd轉圖片 開啟psd 打開psd檔 psb photoshop raw轉png raw轉webp 傳真檔 掃描檔 lossless convert format jfif' },
  { title: '調整圖片尺寸', slug: 'resize-image', desc: '指定最長邊、寬、高或百分比', tool: 'image', mode: 'compress', preset: 'resize', part: 'size', about: ['圖片'], accept: `${STILL},${SVG}`,
    hint: '在「輸出尺寸」選最長邊、寬、高或百分比。',
    keywords: 'ig尺寸 youtube縮圖 照片 縮圖 縮小 放大 大小 解析度 像素 改尺寸 寬度 高度 resize 臉書封面 facebook fb封面 封面照' },
  { title: '裁切與旋轉圖片', slug: 'crop-image', desc: '自由裁切，或選常用比例', tool: 'image', mode: 'compress', preset: 'crop', part: 'crop', about: ['圖片'], accept: `${STILL},${SVG}`,
    hint: '加入一張圖片就能直接選範圍；很多張時，可以整批裁切或旋轉，或按圖片旁的「裁切／轉正」。',
    keywords: '頭貼 大頭貼 照片 剪裁 裁剪 大頭照 翻轉 轉90度 轉180度 向左轉 向右轉 轉向 鏡像 頭像 crop rotate flip' },
  { title: '照片轉正', slug: 'straighten-photo', desc: '拍歪了，轉任意角度或自動找水平線', tool: 'image', mode: 'compress', preset: 'straighten', part: 'crop', about: ['圖片'], accept: `${STILL},${SVG}`,
    hint: '加入圖片後，按「自動找角度」或拖曳滑桿。很多張時，先按圖片旁的「裁切／轉正」。',
    keywords: '圖片轉正 照片歪掉 圖片歪了 歪斜 傾斜 斜的 水平 水平線 地平線 校正角度 調整角度 旋轉角度 微調角度 任意角度 旋轉圖片 straighten level horizon tilt rotate' },
  { title: '圖片調色', slug: 'adjust-image-colors', desc: '亮度、對比、色溫、復古與黑白', tool: 'image', mode: 'compress', part: 'color', about: ['圖片'], accept: `${STILL},${SVG}`,
    hint: '加入圖片後，在「調色」選風格或拖曳滑桿，馬上看到結果。',
    keywords: '照片 濾鏡 調亮 變亮 太暗 過曝 變暗 明亮 鮮豔 色彩 顏色 灰階 黑白照片 修圖 色溫 暖色 冷色 偏黃 偏藍 白平衡 復古 懷舊 底片 泛黃 暗角 負片 反色 反相 顏色相反 brightness contrast saturation warmth vintage sepia negative invert vignette filter grayscale' },
  { title: '照片去雜訊', slug: 'reduce-photo-noise', desc: '清掉夜拍、室內照片的顆粒和色斑', tool: 'image', mode: 'compress', preset: 'noise', part: 'noise', about: ['圖片'], accept: `${STILL},${SVG}`,
    hint: '加入照片後自動量出雜訊大小，再用「強度」調整要清掉多少。',
    keywords: '照片降噪 圖片降噪 照片去噪 圖片去噪 圖片去雜訊 照片雜訊 圖片雜訊 噪點 去噪點 雜點 去雜點 照片顆粒 顆粒感 去顆粒 麻點 夜拍 夜景 夜間照片 暗光 室內照片 高iso iso 色斑 彩色斑點 照片變乾淨 noise reduction denoise grain' },
  { title: '加強照片銳利度', slug: 'sharpen-image', desc: '讓邊緣和細節更明顯', tool: 'image', mode: 'compress', preset: 'sharpen', part: 'sharpen', about: ['圖片'], accept: `${STILL},${SVG}`,
    hint: '加入圖片後拖曳「銳利度」，畫面會顯示前後比較。',
    keywords: '圖片銳利化 照片銳利 銳化 清晰度 細節 有點模糊 不夠清楚 sharpen sharpness clarity' },
  { title: '照片轉素描', slug: 'photo-to-sketch', desc: '鉛筆、彩色鉛筆或線稿，可以一次很多張', tool: 'image', mode: 'compress', preset: 'sketch', part: 'sketch', about: ['圖片'], accept: `${STILL},${SVG}`,
    hint: '加入照片後選鉛筆、彩色鉛筆或線稿，再調整濃淡，旁邊可以和原圖比較。',
    keywords: '圖片轉素描 素描濾鏡 手繪風 手繪 鉛筆畫 色鉛筆 畫畫 變成畫 繪畫 插畫 描圖 描線 描邊 黑白線條 線條圖 線稿 著色畫 著色本 塗色 轉印 刺青 藝術 濾鏡 pencil sketch drawing line art coloring page outline' },
  { title: '清除照片隱私資訊', slug: 'remove-exif', desc: '移除拍攝地點與相機，畫質不變', tool: 'image', mode: 'lossless-strip', about: ['圖片'], accept: PHOTO,
    keywords: '圖片 個資 定位 位置 時間 照片去gps 去定位 去exif gps exif metadata 中繼資料 刪除 去除' },
  { title: '圖片去背', slug: 'remove-background', desc: '去掉背景，存成透明 PNG', tool: 'cutout', mode: 'none', about: ['圖片'], accept: PHOTO,
    keywords: '照片 透明背景 背景透明 背景變透明 變透明 去白 移除背景 刪除背景 去除背景 摳圖 商品照 background remove cutout' },
  { title: '照片換背景', slug: 'change-background', desc: '換成別張照片或單一顏色', tool: 'cutout', mode: 'photo', about: ['圖片'], accept: PHOTO,
    hint: '加入照片後會自動去背，再選一張背景照片。要單一顏色時，把「背景」改成「單一顏色」。',
    keywords: '圖片 相片 更換背景 改背景 換底 白底 商品照 合成 人像 風景 replace background change' },
  { title: '背景變模糊', slug: 'blur-background', desc: '人物清楚，背景像單眼拍的一樣模糊', tool: 'cutout', mode: 'blur', about: ['圖片'], accept: PHOTO,
    keywords: '照片 圖片 背景模糊 背景虛化 模糊背景 人像模式 景深 散景 淺景深 突顯主體 blur background bokeh portrait' },
  { title: '製作證件照', slug: 'id-photo', desc: '裁成 1 吋、2 吋，排成 4 × 6 吋沖印', tool: 'id-photo', about: ['圖片'], accept: PHOTO,
    keywords: '照片 大頭照 護照照片 身分證照片 護照 身分證 簽證 履歷 學生證 健保卡 駕照 換底色 換背景 白底 藍底 紅底 列印 相片 排版 id photo passport visa' },
  { title: '製作 LINE 貼圖', slug: 'line-stickers', desc: '自動去背、加文字，打包成可上傳的 ZIP', tool: 'sticker', mode: 'still', part: 'line', about: ['圖片'], accept: PHOTO,
    keywords: '圖片 照片 line貼圖 貼圖製作 原創貼圖 上架貼圖 自製貼圖 手繪 描邊 creators market sticker stamp' },
  { title: '製作 LINE 表情貼', slug: 'line-emoji', desc: '180 × 180 的小圖，自動去背並打包', tool: 'sticker', mode: 'still', part: 'line-emoji', about: ['圖片'], accept: PHOTO,
    keywords: '圖片 照片 表情貼 表情符號 小表情 自製表情 creators market emoji' },
  { title: '製作 Telegram 或 WhatsApp 貼圖', slug: 'telegram-whatsapp-stickers', desc: '自動去背並符合尺寸與檔案大小', tool: 'sticker', mode: 'still', part: 'telegram', about: ['圖片'], accept: PHOTO,
    hint: '在「用在哪裡」選平台，尺寸、格式與檔案大小會自動符合。',
    keywords: '圖片 照片 貼圖製作 自製貼圖 tg貼圖 飛機貼圖 紙飛機 telegram貼圖 whatsapp貼圖 webp貼圖 sticker' },
  { title: '製作 Discord 貼圖與表情', slug: 'discord-stickers', desc: '自動去背，縮到 320 或 128 px', tool: 'sticker', mode: 'still', part: 'discord', about: ['圖片'], accept: PHOTO,
    hint: '在「用在哪裡」選貼圖或表情，尺寸與檔案大小會自動符合。',
    keywords: '圖片 照片 dc貼圖 dc表情 表情符號 伺服器表情 discord貼圖 discord表情 emoji sticker emote' },
  { title: '移除雜物與修圖', slug: 'remove-objects', desc: '塗掉路人、文字或髒點，也能推移變形', tool: 'retouch', mode: 'remove', about: ['圖片'], accept: PHOTO,
    keywords: '圖片 照片 修整 移除物件 清除 去除 刪除 消除 仿製 液化 推移 瘦臉 筆刷 retouch clone erase' },
  { title: '圖片打碼', slug: 'redact-image', desc: '遮住臉、車牌、地址與號碼', tool: 'redact', about: ['圖片'], accept: PHOTO,
    keywords: '照片 截圖 馬賽克 遮住 遮蓋 遮臉 隱藏 個資 人臉 塗黑 色塊 模糊 霧化 姓名 電話 mosaic blur censor redact pixelate' },
  { title: '圖片加文字', slug: 'add-text-to-image', desc: '標題、對白，也能做迷因圖', tool: 'annotate', preset: 'text', about: ['圖片'], accept: PHOTO,
    keywords: '加字 照片 截圖 文字 打字 寫字 字幕 標題 海報 賀卡 邀請卡 明信片 迷因 梗圖 貼文 text caption meme' },
  { title: '截圖標註', slug: 'annotate-screenshot', desc: '畫箭頭、方框、圓圈與螢光筆', tool: 'annotate', preset: 'arrow', about: ['圖片'], accept: PHOTO,
    hint: '已經選好「箭頭」，加入圖片後直接拖曳；也能換成方框、圓圈或螢光筆。',
    keywords: '照片 圖片標註 標記 註記 註解 圈起來 畫線 畫圖 塗鴉 手寫 紅框 重點 教學 annotate arrow markup draw highlight screenshot' },
  { title: '圖片加圓角', slug: 'round-image-corners', desc: '四個角變圓，外面是透明的', tool: 'frame', mode: 'rounded', about: ['圖片'], accept: PHOTO,
    keywords: '照片 截圖 圓角 導圓角 四角 倒角 角變圓 rounded corner radius' },
  { title: '裁成圓形', slug: 'crop-circle', desc: '做頭像與大頭貼，外面是透明的', tool: 'frame', mode: 'circle', about: ['圖片'], accept: PHOTO,
    keywords: '圖片 照片 圓形裁切 圓形頭像 圓形照片 圓形圖片 變圓形 大頭照 circle round avatar crop' },
  { title: '圖片加邊框', slug: 'image-border', desc: '加上白邊或彩色外框', tool: 'frame', mode: 'border', about: ['圖片'], accept: PHOTO,
    keywords: '照片 相框 加框 外框 框線 白框 黑框 描邊 留白 白邊 border frame' },
  { title: '圖片加背景與陰影', slug: 'image-shadow', desc: '讓截圖與商品照更好看', tool: 'frame', mode: 'card', about: ['圖片'], accept: PHOTO,
    keywords: '照片 美化截圖 截圖美化 漸層背景 加陰影 影子 留白 螢幕截圖 商品圖 shadow gradient padding screenshot mockup' },
  { title: '圖片補成正方形', slug: 'square-image', desc: '不裁切，四周補模糊的畫面或顏色', tool: 'frame', mode: 'pad', about: ['圖片'], accept: PHOTO,
    keywords: '照片 圖片補成方形 圖片變正方形 照片變方形 補白 補邊 補成比例 指定比例 不裁切 填滿 模糊背景 圖片加模糊背景 1:1 4:5 9:16 16:9 限時動態 instagram ig 貼文 pad square fit blur background aspect ratio 直式變橫式 橫式變直式 直的變橫的 橫的變直的' },
  { title: '圖片加浮水印', slug: 'watermark-image', desc: '放文字、圖片或商標', tool: 'watermark', mode: 'text', about: ['圖片'], accept: PHOTO,
    keywords: '圖片加圖片 疊圖 圖片 照片 水印 版權 簽名 標誌 防盜 加字 上字 watermark logo' },
  { title: '照片加上拍攝日期', slug: 'photo-date-stamp', desc: '每張自動加上自己的日期', tool: 'watermark', mode: 'date', about: ['圖片'], accept: PHOTO,
    keywords: '圖片 照片加日期 照片加時間 圖片加日期 日期浮水印 時間 時間戳記 拍照日期 印日期 底片 底片相機 施工 工地 民國 date stamp timestamp exif' },
  { title: '截圖接成長圖', slug: 'stitch-screenshots', desc: '自動接起重複的部分', tool: 'collage', mode: 'column', about: ['圖片'], accept: PHOTO,
    keywords: '圖片 照片 長截圖 聊天 對話 拼接 合併 接圖 捲動 直向 stitch screenshot' },
  { title: '拼貼與並排', slug: 'photo-collage', desc: '左右對照，或排成格子', tool: 'collage', mode: 'grid', about: ['圖片'], accept: PHOTO,
    keywords: '接在一起 放在一起 上下合併 左右合併 圖片合併 合併圖片 照片合併 合併照片 圖片拼接 圖片 照片 拼圖 合併 組圖 前後對照 比較 九宮格 橫向 collage grid merge 比較兩張圖 兩張圖比較' },
  { title: '圖片切九宮格', slug: 'split-image-grid', desc: '切成格子，或把全景照切成連續貼文', tool: 'split', mode: 'grid', about: ['圖片'], accept: PHOTO,
    keywords: '照片 分割 切割 切圖 裁切 拆分 宮格 格子 拼圖 輪播 滑動 ig instagram split slice tile grid carousel' },
  { title: '長圖切成多張', slug: 'split-long-image', desc: '避開文字，切在空白處', tool: 'split', mode: 'long', about: ['圖片'], accept: PHOTO,
    keywords: '圖片 長截圖分割 長圖切割 切割 切開 分段 拆成 拆開 條漫 列印 split slice screenshot' },
  { title: '看照片的拍攝資訊', slug: 'photo-info', desc: '拍攝時間、地點、相機、尺寸與 dpi', tool: 'info', about: ['圖片'], accept: `${STILL},.heic,.heif,image/heic,image/heif`,
    keywords: '圖片 查看 exif gps 哪裡拍 何時拍 什麼時候拍 位置 座標 光圈 快門 iso 焦距 鏡頭 手機型號 照片資訊 圖片資訊 照片詳細資料 像素 解析度 幾萬像素 heic info metadata 檔案資訊 檔案詳細資料 印刷尺寸' },
  { title: '修改照片拍攝日期', slug: 'change-photo-date', desc: '相簿排錯順序時改回來，畫質不變', tool: 'photo-notes', mode: 'date', about: ['圖片'], accept: DATED,
    hint: '加入照片後填新的日期，也可以整批提前、延後，或照檔名。',
    keywords: '圖片 更改 變更 調整 編輯 補上 加入 設定 寫入 改拍攝日期 改拍照日期 改照片日期 改照片時間 改時間 改日期 拍攝時間 拍照時間 建立日期 日期錯誤 日期不對 時間錯誤 時差 時區 相機時間 掃描的照片 google相簿 google photos 排序 順序 改exif exif編輯 exif editor edit change date taken' },
  { title: '修改圖片 DPI', slug: 'change-image-dpi', desc: '改成印刷或報名規定的 300 dpi，像素不變', tool: 'photo-notes', mode: 'dpi', about: ['圖片'], accept: DATED,
    hint: '加入圖片後選 DPI，會同時列出印出來的大小。',
    keywords: '照片 更改 變更 調整 設定 改dpi 改ppi 改解析度 圖片解析度 照片解析度 300dpi 350dpi 600dpi 72dpi轉300dpi ppi 印刷 送印 印表 列印 解析度 證件照 報名照片 准考證 投稿 每英吋 像素密度 change dpi converter resolution print' },
  { title: '圖片轉 SVG', slug: 'image-to-svg', desc: '商標與線稿描成向量圖，放大不會模糊', tool: 'vector', about: ['圖片'], accept: PHOTO,
    keywords: '照片 轉svg 變svg 轉成svg png轉svg jpg轉svg webp轉svg 點陣圖轉向量 向量圖 向量化 轉向量 轉成向量 描圖 描邊 商標 標誌 圖示 線稿 簽名 刺繡 雷射切割 割字 割字機 cricut 貼紙 logo vector vectorize trace svg' },
  { title: '相機 RAW 轉 JPG', slug: 'raw-to-jpg', desc: '取出相機存好的照片，一次可以很多張', tool: 'raw', about: ['圖片'], accept: RAW_ACCEPT,
    keywords: '照片 圖片 raw檔 raw檔轉檔 raw轉檔 轉jpeg 相機檔案 相機raw 相機照片 原始檔 開啟raw cr2 cr3 nef nrw arw raf orf rw2 pef dng srw x3f proraw canon nikon sony fujifilm 佳能 尼康 索尼 富士 單眼 微單 批次 photo' },
  { title: '查圖片色碼', slug: 'image-color-picker', desc: '點一下就知道顏色，也會列出主要顏色', tool: 'colors', about: ['圖片'], accept: PHOTO,
    keywords: '照片 取色 吸色 滴管 色號 顏色代碼 是什麼顏色 配色 調色盤 色票 hex rgb hsl css color picker palette eyedropper' },

  { title: '壓縮影片', slug: 'compress-video', desc: '壓到指定大小，或依比例縮小', tool: 'video', mode: 'transcode', preset: 'compress', part: 'compress', accept: VIDEO_INPUT_ACCEPT,
    hint: '選好要縮到原檔的幾成就能開始。寄信或傳訊息有大小限制時，改用「指定大小」。',
    keywords: '1080轉720 4k轉1080 1080p 720p 傳不出去 line影片 whatsapp messenger 變小 太大 容量 檔案大小 指定大小 上限 MB 附件 寄信 瘦身 解析度 compress video 影片改fps 降低fps 30fps 影格率 每秒格數' },
  { title: '影片轉檔', slug: 'convert-video', desc: '轉成 MP4、WebM 或 MKV', tool: 'video', mode: 'transcode', preset: 'convert', part: 'format', accept: VIDEO_INPUT_ACCEPT,
    hint: '選好要轉成的格式就能開始，會盡量維持原本的畫質。',
    keywords: 'iphone影片 打不開 轉換 格式 mov轉mp4 ts轉mp4 mts轉mp4 m2ts 攝影機 錄影檔 電視節目 obs h264 vp9 av1 convert video' },
  { title: '剪影片', slug: 'trim-video', desc: '留下需要的片段，也能旋轉', tool: 'video', mode: 'edit', part: 'trim', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後，在「時間裁切」選要留下的片段。',
    keywords: '剪掉頭尾 去頭去尾 去片頭 去片尾 剪輯 裁切 剪片 剪接 轉正 翻轉 影片左右翻轉 影片鏡像 左右相反 trim cut' },
  { title: '影片變速', slug: 'change-video-speed', desc: '整部加快或放慢，或只有一段慢動作', tool: 'video', mode: 'edit', part: 'speed', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後選播放速度。只想讓精彩的地方變慢時，按「只有一段變慢或加快」。',
    keywords: '調速 加速 快轉 放慢 慢速 慢動作 慢鏡頭 慢放 局部 其中一段 一部分 分段變速 精彩回放 重播 倍速 兩倍速 2倍速 0.5倍 速度 slow motion slowmo speed up down ramp' },
  { title: '縮時影片', slug: 'timelapse-video', desc: '長影片加快 4 到 120 倍，1 小時變 1 分鐘', tool: 'video', mode: 'edit', preset: 'timelapse', part: 'speed', accept: VIDEO_INPUT_ACCEPT,
    hint: '已經選好 8 倍速，可以在「播放速度」改成 15 到 120 倍，旁邊會顯示完成後多長。',
    keywords: '縮時攝影 縮時 快速播放 超級快轉 快轉8倍 快轉10倍 加速10倍 時間壓縮 變短 timelapse time lapse hyperlapse fast forward' },
  { title: '剪掉影片中間', slug: 'cut-video', desc: '去掉不要的片段，其他接起來', tool: 'video', mode: 'edit', part: 'trim', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後，在「時間裁切」選取不要的部分，再按「剪掉這段」，可以剪掉好幾段。',
    keywords: '剪掉中間 刪掉 刪除 移除 去掉 中段 片段 保留多段 留下多段 剪接 去除廣告 ng cut out middle remove part' },
  { title: '影片自動剪掉停頓', slug: 'remove-video-pauses', desc: '找出影片裡安靜的地方，一次剪掉', tool: 'video', mode: 'edit', part: 'silence', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後按「找出並剪掉」，不要剪的可以還原。',
    keywords: '去除靜音 移除靜音 刪除靜音 去靜音 剪掉靜音 空白片段 無聲片段 沉默 空檔 安靜 口播 教學 vlog silence remove jump cut' },
  { title: '影片倒轉', slug: 'reverse-video', desc: '倒著播，或播完再倒回來', tool: 'video', mode: 'edit', preset: 'reverse', part: 'order', accept: VIDEO_INPUT_ACCEPT,
    hint: '已經選好倒著播，也可以在「倒轉與重複」改成播完再倒回來。',
    keywords: '反轉 倒放 倒帶 倒著播 逆向 來回 迴力鏡 boomerang reverse rewind backwards' },
  { title: '影片重複播放', slug: 'loop-video', desc: '短片重複幾次，做成循環影片', tool: 'video', mode: 'edit', preset: 'repeat', part: 'order', accept: VIDEO_INPUT_ACCEPT,
    hint: '已經選好播 2 次，可以在「倒轉與重複」改次數。',
    keywords: '循環 迴圈 重播 接龍 延長 變長 loop repeat video' },
  { title: '裁切影片畫面', slug: 'crop-video', desc: '橫式改直式，或切掉不要的邊', tool: 'video', mode: 'edit', part: 'crop', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後，在「裁切與比例」選比例，再拖曳預覽上的方框。',
    keywords: '橫向 直向 直的 橫的 比例 正方形 黑邊 裁剪 尺寸 短影音 限時動態 手機 reels shorts tiktok story crop vertical portrait 9:16' },
  { title: '影片打碼', slug: 'redact-video', desc: '遮住臉、車牌或畫面，會自動跟著移動', tool: 'video', mode: 'edit', part: 'redact', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後，在「打碼」加入方框，拖到要遮的地方。東西會動時，按「自動跟著移動」。',
    keywords: '影片馬賽克 遮住 遮蓋 遮臉 遮車牌 人臉 自動打碼 追蹤 跟著移動 跟隨 移動馬賽克 隱藏 個資 色塊 模糊 霧化 遮浮水印 遮字幕 蓋掉 塗黑 mosaic blur censor redact pixelate hide face' },
  { title: '影片補成直式或方形', slug: 'vertical-video', desc: '不裁切，四周補模糊的畫面或顏色', tool: 'video', mode: 'edit', preset: 'fill', part: 'crop', accept: VIDEO_INPUT_ACCEPT,
    hint: '畫面不裁切，四周補上模糊的背景。可以在「裁切與比例」改比例，或改補單一顏色。',
    keywords: '模糊背景 影片加模糊背景 影片加黑邊 加邊框 補邊 留邊 留白 上下黑邊 填滿 不裁切 短影音 限時動態 reels shorts tiktok blur background letterbox pad fit' },
  { title: '影片調色', slug: 'adjust-video-colors', desc: '亮度、對比、色溫、復古與黑白', tool: 'video', mode: 'edit', part: 'color', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後，在「調色」選風格或拖曳滑桿，上面的預覽會直接顯示效果。',
    keywords: '濾鏡 調亮 變亮 太暗 過曝 變暗 明亮 鮮豔 色彩 顏色 灰階 黑白影片 逆光 色溫 暖色 冷色 復古 懷舊 泛黃 brightness contrast saturation warmth vintage filter grayscale color grading' },
  { title: '影片加文字或商標', slug: 'add-text-to-video', desc: '放標題、說明或圖片，可以放好幾個', tool: 'video', mode: 'edit', part: 'mark', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後，在「文字或商標」輸入文字或選圖片，再到預覽上拖到要放的地方。可以放好幾個，各自設定出現時間。',
    keywords: '影片加圖片 影片加多段文字 影片加好幾段文字 章節標題 影片貼圖 影片加貼圖 影片放圖片 影片浮水印 標誌 圖案 版權 署名 片頭 打字 字 logo title caption text overlay watermark' },
  { title: '影片上字幕', slug: 'add-subtitles', desc: '用字幕檔，或逐句輸入', tool: 'video', mode: 'edit', part: 'subtitles', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後，在「字幕」選取字幕檔，或邊播放邊逐句輸入。',
    keywords: '影片字幕 上字 加字幕 燒字幕 內嵌字幕 硬字幕 字幕檔 srt vtt 歌詞 台詞 對白 翻譯 逐字稿 subtitle caption burn' },
  { title: '取出影片的字幕', slug: 'extract-subtitles', desc: 'MKV、MP4 裡的字幕存成 SRT、ASS 或 VTT', tool: 'subtitle', preset: 'video', part: 'output', accept: SUBTITLED_VIDEO_ACCEPT,
    hint: '加入影片後，會列出裡面的每一份字幕。直接印在畫面上的字幕取不出來。',
    keywords: '提取字幕 擷取字幕 抽出字幕 分離字幕 匯出字幕 影片字幕 內嵌字幕 內封字幕 軟字幕 外掛字幕 字幕軌 mkv字幕 mp4字幕 mkv轉srt mp4轉srt mkv轉ass 影片轉字幕 影片轉srt extract subtitle demux track' },
  { title: '字幕檔轉檔', slug: 'convert-subtitles', desc: 'SRT、VTT、ASS、LRC 互轉，或存成純文字', tool: 'subtitle', part: 'output', accept: SUBTITLE_ACCEPT,
    hint: '加入字幕檔後，在「存成」選要轉成的格式；可以一次轉很多個。',
    keywords: '字幕轉檔 字幕格式 字幕轉換 srt轉vtt vtt轉srt ass轉srt srt轉ass ssa轉srt sbv轉srt lrc轉srt srt轉lrc srt轉txt vtt轉txt 字幕轉文字 字幕轉純文字 字幕去掉時間 歌詞轉字幕 歌詞檔 動態歌詞 webvtt youtube字幕 批次 subtitle converter convert' },
  { title: '調整字幕時間', slug: 'shift-subtitles', desc: '整份提前、延後，或修正越差越多', tool: 'subtitle', part: 'time', accept: SUBTITLE_ACCEPT,
    hint: '加入字幕檔後，在「調整時間」填要提前或延後幾秒；越到後面差越多時，用兩句對準。',
    keywords: '字幕不同步 字幕對不上 字幕太快 字幕太慢 字幕延遲 字幕提前 字幕延後 字幕時間軸 字幕校正 字幕對時 同步字幕 字幕同步 歌詞對不上 歌詞不同步 srt時間 時間軸平移 影格率 fps subtitle sync shift delay offset timing' },
  { title: '修正字幕亂碼', slug: 'fix-garbled-subtitles', desc: '舊字幕檔換成每台裝置都看得懂的編碼', tool: 'subtitle', part: 'encoding', accept: SUBTITLE_ACCEPT,
    hint: '加入字幕檔就會自動判斷編碼；內容還是亂碼時，在「文字編碼」換一種。',
    keywords: '字幕亂碼 字幕變亂碼 字幕問號 字幕看不懂 字幕編碼 srt亂碼 歌詞亂碼 lrc亂碼 big5轉utf8 big5 gbk gb2312 utf8 utf-8 編碼轉換 轉編碼 encoding garbled mojibake charset' },
  { title: '影片換配樂', slug: 'add-music-to-video', desc: '加背景音樂，或換掉原本的聲音', tool: 'video', mode: 'edit', part: 'music', about: ['音訊'], accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後選一首音樂，播放影片就能試聽；可以留著或去掉原本的聲音。',
    keywords: '影片加聲音 配音 影片加音樂 背景音樂 歌曲 蓋掉 雜音 混音 聲音 bgm music soundtrack replace audio 影片換聲音 換聲音 旁白 加旁白 影片加旁白' },
  { title: '影片淡入淡出', slug: 'fade-video', desc: '開頭漸漸出現、結尾漸漸變暗，聲音一起', tool: 'video', mode: 'edit', preset: 'fade', part: 'fade', accept: VIDEO_INPUT_ACCEPT,
    hint: '已經選好開頭與結尾各 1 秒，可以在「淡入淡出」調整。',
    keywords: '漸入 漸出 漸黑 漸暗 漸亮 變黑 黑畫面 片頭 片尾 fade in out black video' },
  { title: '影片加倒數計時', slug: 'add-timer-to-video', desc: '倒數或從 0 計時，數字跟著影片走', tool: 'video', mode: 'edit', preset: 'countdown', part: 'gauge', accept: VIDEO_INPUT_ACCEPT,
    hint: '已經放上整部影片的倒數，可以在「倒數與進度條」改成計時、只在一段時間，或換位置。',
    keywords: '計時器 倒計時 倒數 讀秒 碼表 碼錶 馬表 秒數 秒表 秒錶 計時 時間 時鐘 運動 健身 料理 考試 countdown timer stopwatch clock count down' },
  { title: '影片加進度條', slug: 'add-progress-bar-to-video', desc: '在畫面邊緣顯示播到哪裡', tool: 'video', mode: 'edit', preset: 'progress', part: 'gauge', accept: VIDEO_INPUT_ACCEPT,
    hint: '已經在畫面下方放上進度條，可以在「倒數與進度條」改粗細與顏色。',
    keywords: '播放進度 時間軸 進度 短影音 短影片 reels shorts tiktok progress bar timeline' },
  { title: '調整影片音量', slug: 'change-video-volume', desc: '太小聲就調大，畫質不變', tool: 'video', mode: 'edit', part: 'volume', about: ['音訊'], accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後拖曳「音量」，播放影片就能試聽。',
    keywords: '影片聲音 影片太小聲 影片聲音太小 影片大聲 影片放大聲音 變大聲 調大 調小 降低音量 增加音量 聽不清楚 volume louder quieter boost loudness' },
  { title: '影片靜音', slug: 'mute-video', desc: '去掉聲音，畫質不變', tool: 'video', mode: 'edit', preset: 'mute', part: 'volume', accept: VIDEO_INPUT_ACCEPT,
    hint: '已經選好不保留聲音，加入影片後直接輸出，畫質不變。',
    keywords: '消音 無聲 去聲音 去掉聲音 移除聲音 刪除聲音 關聲音 音軌 mute silent remove sound audio 影片去音 影片消音 影片無聲' },
  { title: '批次處理影片', slug: 'batch-video', desc: '多部影片一次壓縮、轉檔或取出音訊', tool: 'video-batch', preset: 'compress', accept: VIDEO_INPUT_ACCEPT,
    keywords: '多部影片 很多影片 一次 整批 批量 大量 同時 多個 全部 影片批次壓縮 批次轉檔 批次取出音訊 batch bulk multiple' },
  { title: '合併影片', slug: 'merge-videos', desc: '把多部影片接成一部，也能剪掉頭尾', tool: 'video-merge', accept: VIDEO_INPUT_ACCEPT,
    keywords: '結合 拼接 串接 接起來 連接 多部 剪接 片段 組合 剪頭尾 直接接合 無損 不壓縮 merge join combine concat' },
  { title: '影片加轉場', slug: 'video-transitions', desc: '影片之間淡入、變黑或推進來，不會突然跳過去', tool: 'video-merge', preset: 'transition', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入兩部以上的影片；已經選好用 1 秒淡入下一部，可以在「兩部之間」換成別的。',
    keywords: '過場 轉場效果 轉場特效 影片合併 接起來 疊化 溶接 交叉淡化 淡入淡出 黑畫面 推入 滑動 切換 vlog transition crossfade dissolve fade push slide between clips' },
  { title: '影片並排', slug: 'side-by-side-video', desc: '兩到四部同時播放，左右、上下或排成格子', tool: 'video-layout', part: 'columns', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入兩部以上的影片，在「排法」選左右、上下或格子，也能加上「前」「後」的文字。',
    keywords: '並排影片 影片拼貼 分割畫面 分屏 同時播放 前後對比 比較影片 左右對照 四格影片 多格 同框 合拍 split screen side by side compare grid collage' },
  { title: '子母畫面', slug: 'picture-in-picture', desc: '小影片放在角落，適合反應與解說影片', tool: 'video-layout', part: 'inset', accept: VIDEO_INPUT_ACCEPT,
    keywords: '影片 畫中畫 疊影片 影片疊影片 小視窗 反應影片 解說影片 遊戲實況 臉部鏡頭 前後鏡頭 圓形 picture in picture pip reaction overlay' },
  { title: '影片防手震', slug: 'stabilize-video', desc: '手持拍攝的晃動變平穩，可以先比較前後', tool: 'video-steady', accept: VIDEO_INPUT_ACCEPT,
    hint: '選好影片後會先看完每一格怎麼晃，再選「自然」「平穩」或「最穩」。越平穩，四周裁掉得越多。',
    keywords: '穩定 防震 防抖 去抖動 晃動 搖晃 手抖 手晃 手持 畫面會晃 晃來晃去 穩定器 腳架 走路 邊走邊拍 運動攝影 行車 gopro 平穩 平滑 vlog stabilize stabilizer stabilization shaky shake steady anti deshake' },
  { title: '影片去雜訊', slug: 'reduce-video-noise', desc: '清掉夜拍、室內影片的顆粒，可以先比較前後', tool: 'video-noise', accept: VIDEO_INPUT_ACCEPT,
    hint: '選好影片後先看一格處理前後的差別，拖曳可以看別的地方。顆粒很重時選「加強」。',
    keywords: '影片雜訊 影片畫面雜訊 影片顆粒 影片很多顆粒 影片噪點 影片去噪點 影片雜點 影片麻點 影片色斑 畫面降噪 畫面雜訊 畫面去雜訊 夜拍影片 夜景影片 晚上拍的影片 暗光影片 昏暗 太暗 室內影片 演唱會 高 iso 閃爍的點 畫質差 video noise reduction denoise grain grainy night low light' },
  { title: '影片綠幕去背', slug: 'remove-green-screen', desc: '去掉綠幕或藍幕，換成圖片、影片或透明', tool: 'video-key', accept: VIDEO_INPUT_ACCEPT,
    hint: '加入綠幕影片後會自動找出布幕的顏色，再按「選取背景」。要放進剪輯軟體疊用時，改選「透明」。',
    keywords: '影片去背 影片換背景 去綠幕 藍幕 綠布 綠色背景 藍色背景 色鍵 摳像 摳圖 合成 透明影片 去背影片 webm 虛擬背景 直播 主播 特效 green screen blue screen chroma key background remover transparent' },
  { title: '影片切成好幾段', slug: 'split-video', desc: '依長度、段數、檔案大小或章節分段，畫質不變', tool: 'video-split', accept: VIDEO_INPUT_ACCEPT,
    keywords: '影片分割 影片切割 影片分段 切段 切開 拆成 拆分 分成 限時動態 一分鐘 60秒 30秒 長影片 太長 太大 寄信 章節 split cut divide parts segments chapters story' },
  { title: '照片做成影片', slug: 'photo-slideshow', desc: '配上音樂與淡入淡出', tool: 'photo-video', about: ['圖片'], accept: PHOTO,
    keywords: '圖片做成影片 圖片轉影片 照片轉影片 相片 幻燈片 回憶 紀念 生日 婚禮 相簿 輪播 配樂 音樂 直式 reels slideshow photo to video montage' },
  { title: '影片轉 GIF', slug: 'video-to-gif', desc: '把一段影片做成動圖', tool: 'video', mode: 'to-gif', part: 'trim', accept: VIDEO_INPUT_ACCEPT,
    hint: '先選要做成動圖的片段，短一點會比較順、檔案也比較小。',
    keywords: '動圖 動畫 貼圖 mp4轉gif video to gif' },
  { title: '影片轉 WebP', slug: 'video-to-webp', desc: '做成動圖，顏色完整、檔案比 GIF 小', tool: 'video', mode: 'to-gif', preset: 'webp', part: 'trim', accept: VIDEO_INPUT_ACCEPT,
    hint: '先選要做成動圖的片段，短一點檔案比較小。',
    keywords: '動圖 動畫 動態webp 會動的webp mp4轉webp mov轉webp 影片轉動態webp 影片做成會動的webp video to animated webp' },
  { title: '擷取影片畫面', slug: 'video-screenshot', desc: '把某一格存成圖片', tool: 'video', mode: 'snapshot', part: 'frame', accept: VIDEO_INPUT_ACCEPT,
    hint: '播放或拖曳到想要的畫面，再按「擷取目前畫面」。',
    keywords: '影片截圖 影片縮圖 影片封面 截圖 封面 縮圖 影格 影片轉圖片 snapshot thumbnail frame 影片存成照片' },
  { title: '影片自動截圖', slug: 'video-to-screenshots', desc: '每隔幾秒截一張，或拼成一張總覽', tool: 'video-shots', about: ['圖片'], accept: VIDEO_INPUT_ACCEPT,
    hint: '選好影片後設定間隔或張數，截完再勾選要留下的。錄下來的簡報可以勾選「跳過和前一張幾乎一樣的畫面」。',
    keywords: '影片連續截圖 影片每隔幾秒截圖 影片拆幀 抽幀 影片拆成圖片 影片轉多張圖片 影片轉照片 定時截圖 批次截圖 縮圖總覽 預覽圖 縮圖牆 分鏡 分鏡表 影片摘要 簡報錄影截圖 上課影片 課程影片 擷取投影片 影片轉投影片 影片裡的投影片 video to images extract frames interval contact sheet storyboard thumbnails grid' },
  { title: '壓縮 GIF', slug: 'compress-gif', desc: '縮小動圖，可指定大小', tool: 'gif', accept: GIF,
    keywords: '動畫 變小 太大 瘦身 最佳化 貼圖 compress optimize gif壓到 指定大小 上限 kb mb' },
  { title: 'GIF 轉影片', slug: 'gif-to-video', desc: '轉成 MP4，可重複播幾次', tool: 'gif-edit', mode: 'video', part: 'format', accept: MOVING,
    keywords: '動圖轉影片 動圖 動畫 轉檔 轉換 gif轉mp4 webp轉mp4 webp轉影片 apng轉mp4 apng轉影片 webm 限時動態 instagram reels line convert gif to video' },
  { title: '裁切 GIF', slug: 'crop-gif', desc: '只留下要的畫面', tool: 'gif-edit', mode: 'gif', part: 'crop', accept: MOVING,
    hint: '加入後選比例，再拖曳方框。',
    keywords: '動圖 動畫 剪裁 裁剪 正方形 直式 crop' },
  { title: 'GIF 改尺寸', slug: 'resize-gif', desc: '縮小寬度，比例不變', tool: 'gif-edit', mode: 'gif', part: 'format', accept: MOVING,
    keywords: '動圖縮小 動圖改尺寸 縮小尺寸 調整大小 改大小 解析度 寬度 像素 resize scale 縮圖' },
  { title: 'GIF 旋轉與翻轉', slug: 'rotate-gif', desc: '轉正、轉成直的，或左右對調', tool: 'gif-edit', mode: 'gif', part: 'turn', accept: MOVING,
    keywords: '動圖旋轉 動圖翻轉 轉正 轉向 歪掉 上下顛倒 左右相反 鏡像 鏡射 水平翻轉 垂直翻轉 90度 180度 rotate flip mirror' },
  { title: '剪短 GIF', slug: 'trim-gif', desc: '剪掉開頭或結尾', tool: 'gif-edit', mode: 'gif', part: 'trim', accept: MOVING,
    keywords: '動圖剪輯 動圖剪短 gif剪輯 gif剪頭尾 剪頭去尾 剪掉開頭 剪掉結尾 擷取片段 留一段 縮短 太長 刪除影格 刪掉幾格 trim cut shorten' },
  { title: 'GIF 加文字', slug: 'add-text-to-gif', desc: '放標題、對白或圖片，可以放好幾個', tool: 'gif-edit', mode: 'gif', part: 'mark', accept: MOVING,
    hint: '加入後在「文字或商標」輸入文字或選圖片，再到預覽上拖到要放的地方。可以放好幾個，各自設定出現時間。',
    keywords: '動圖加文字 gif加圖片 動圖加圖片 gif加貼圖 動圖加字 gif加字 gif上字 打字 標題 對白 台詞 迷因 梗圖 梗 浮水印 logo 標誌 商標 圖案 caption text meme watermark' },
  { title: 'GIF 逐句字幕', slug: 'gif-subtitles', desc: '一句一句出現，或用 SRT 字幕檔', tool: 'gif-edit', mode: 'gif', part: 'subtitles', accept: MOVING,
    hint: '加入後在「字幕」停在要出現的畫面，按「在目前畫面加一句」；也可以用字幕檔。',
    keywords: '動圖字幕 動圖上字幕 gif字幕 gif上字幕 gif加字幕 逐句 歌詞 台詞 對白 字幕檔 srt vtt subtitle' },
  { title: 'GIF 打碼', slug: 'redact-gif', desc: '遮住臉、名字或帳號', tool: 'gif-edit', mode: 'gif', part: 'redact', accept: MOVING,
    hint: '加入後在「打碼」加入方框，拖到要遮的地方。東西會動時，按「自動跟著移動」。',
    keywords: '動圖打碼 動圖馬賽克 gif馬賽克 遮住 遮蓋 遮臉 人臉 跟著移動 隱藏 個資 色塊 模糊 塗黑 遮浮水印 mosaic blur censor redact pixelate hide' },
  { title: 'GIF 變速與倒轉', slug: 'gif-speed', desc: '加快、放慢、倒著播或來回播', tool: 'gif-edit', mode: 'gif', part: 'speed', accept: MOVING,
    keywords: '調速 動圖 動畫 速度 快轉 加速 慢動作 反轉 倒帶 迴力鏡 boomerang reverse speed' },

  { title: 'GIF 重播次數', slug: 'gif-repeat', desc: '改成一直重播、只播一次或播幾次，畫面不變', tool: 'gif-convert', preset: 'repeat', accept: MOVING,
    keywords: '動圖 動畫 循環 無限循環 一直播 重複播放 播一次 播完停止 停在最後 不要重播 不重播 不會動了 迴圈 loop once forever infinite' },
  { title: 'GIF 拆成圖片', slug: 'gif-to-images', desc: '取出每一格，存成 PNG 或 JPEG', tool: 'gif-edit', mode: 'frames', part: 'format', about: ['圖片'], accept: MOVING,
    keywords: '拆解 分解 分割 拆開 逐格 每一格 單格 某一格 抽出 擷取畫面 影格 gif轉圖片 gif轉png gif轉jpg gif轉照片 動圖轉圖片 動圖變照片 split extract frames' },
  { title: 'GIF 轉 WebP', slug: 'gif-to-webp', desc: '畫面不變，檔案通常小很多', tool: 'gif-convert', preset: 'webp', accept: GIF,
    keywords: '動圖轉webp 動圖 動畫 動態webp 會動的webp 轉檔 轉換 變小 convert gif to animated webp' },
  { title: 'GIF 轉 APNG', slug: 'gif-to-apng', desc: '會動的 PNG，顏色和透明都不變', tool: 'gif-convert', preset: 'apng', accept: GIF,
    keywords: '動圖轉apng 動圖 動畫 動態png 會動的png gif轉png 轉檔 轉換 webp轉apng convert gif to animated png' },
  { title: '剪輯音訊', slug: 'trim-audio', desc: '剪片段、剪掉中間、淡入淡出', tool: 'audio', part: 'cut', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '加入音訊後，在波形上拖曳選要留下的片段，或按「剪掉這段」只去掉中間。',
    keywords: '調音量 音量 去頭去尾 刪掉 刪除 移除 去掉 中段 片段 保留多段 留下多段 聲音太小 太小聲 變大聲 錄音聲音太小 聲音 音樂 錄音 剪接 裁切 大聲 倒轉 mp3 trim cut audio' },
  { title: '做手機鈴聲', slug: 'make-ringtone', desc: '剪一段音樂，存成 iPhone 的 M4R 或 Android 用的 M4A', tool: 'audio', preset: 'ringtone', part: 'output', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '會先選好開頭 29 秒，在波形上拖曳可以換一段。iPhone 用「iPhone 鈴聲」格式，Android 在「輸出格式」改成 M4A。',
    keywords: '來電鈴聲 簡訊 通知音效 提示音 鬧鐘 iphone android 蘋果 音樂 歌曲 mp3轉m4r m4a轉m4r 轉m4r ringtone alarm' },
  { title: '自動剪掉停頓', slug: 'remove-audio-pauses', desc: '找出錄音裡安靜的地方，一次剪掉', tool: 'audio', part: 'silence', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '加入錄音後按「找出並剪掉」，不要剪的可以還原。',
    keywords: '去除靜音 移除靜音 刪除靜音 去靜音 剪掉靜音 空白片段 無聲 沉默 空檔 安靜 podcast 播客 錄音 silence remove jump cut' },
  { title: '去除雜音', slug: 'remove-audio-noise', desc: '壓低錄音裡的風扇、冷氣與底噪', tool: 'audio', preset: 'denoise', part: 'denoise', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '已經選好一般強度，加入錄音後直接產生，先聽再下載。',
    keywords: '去雜音 消除雜音 去噪音 消除噪音 降噪 除噪 底噪 雜訊 沙沙聲 嗡嗡聲 電流聲 風扇聲 冷氣聲 風聲 錄音 人聲清楚 podcast 播客 noise reduction denoise hiss hum' },
  { title: '影片去除雜音', slug: 'remove-video-noise', desc: '壓低風扇、冷氣與底噪，畫質不變', tool: 'video', mode: 'edit', preset: 'denoise', part: 'denoise', about: ['音訊'], accept: VIDEO_INPUT_ACCEPT,
    hint: '已經選好一般強度，加入影片後直接輸出，畫質不變。',
    keywords: '影片雜音 影片去雜音 影片降噪 影片噪音 影片消除噪音 影片底噪 影片風聲 vlog 收音 noise reduction denoise' },
  { title: '低音加強與等化器', slug: 'audio-equalizer', desc: '低音、高音分開調大或調小，邊聽邊調', tool: 'audio', preset: 'bass', part: 'tone', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '加入音訊後，按「播放選取的片段」，邊聽邊選效果，或一段一段自己調。',
    keywords: '低音 重低音 低音加強 低音太重 低音太多 高音 中音 等化器 均衡器 調音 音色 聲音太悶 悶悶的 刺耳 尖銳 齒音 人聲清楚 說話清楚 不清楚 聽不清楚 歌曲 音樂 eq equalizer bass treble boost' },
  { title: '去人聲做伴奏', slug: 'vocal-remover', desc: '主唱變小聲，可以跟著唱；要用立體聲的歌曲', tool: 'audio', preset: 'karaoke', part: 'vocals', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '已經選好「盡量去掉」；加入歌曲後按「播放選取的片段」，馬上聽得到效果。',
    keywords: '去除人聲 消除人聲 消音 去掉人聲 去主唱 去歌聲 消除歌聲 伴奏 做伴奏 轉伴奏 製作伴奏 伴唱 伴唱帶 卡拉ok 唱歌 練唱 跟唱 導唱 純音樂 背景音樂 karaoke instrumental vocal remover minus one' },
  { title: '音訊升降 key', slug: 'change-audio-key', desc: '升高或降低音調，速度不變', tool: 'audio', part: 'pitch', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '加入音訊後，在「音高（升降 key）」選幾個半音，按「播放選取的片段」可以先聽。',
    keywords: '升key 降key 升降調 變調 轉調 移調 音高 音調 半音 歌曲 音樂 伴奏太高 太低 練唱 練習 樂器 pitch transpose semitone nightcore' },
  { title: '變聲', slug: 'change-voice', desc: '變成男聲、女聲、小朋友、怪獸、機器人或電話裡的聲音', tool: 'audio', part: 'voice', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '加入說話的錄音後，在「變聲」選一種聲音，按「播放選取的片段」可以先聽。',
    keywords: '變音 變聲器 改變聲音 換聲音 聲音變尖 聲音變高 聲音變低沉 聲音變粗 聲音變細 男變女 女變男 男聲變女聲 女聲變男聲 男生變女生 女生變男生 娃娃音 小孩 兒童 花栗鼠 怪獸 惡魔 巨人 機器人 機械音 電話 對講機 大聲公 擴音器 喇叭 廣播 匿名 配音 惡搞 搞笑 音效 特效 voice changer robot chipmunk monster child deep megaphone' },
  { title: '加回音與殘響', slug: 'add-echo', desc: '像在山谷、浴室、音樂廳或教堂裡', tool: 'audio', preset: 'echo', part: 'space', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '已經選好回音；加入音訊後按「播放選取的片段」，邊聽邊換成別的地方或調整大小聲。',
    keywords: '迴音 回聲 迴響 殘響 混響 餘音 空間感 空間 房間 浴室 山谷 山洞 音樂廳 大廳 教堂 演唱會 現場 唱歌 卡拉ok 麥克風 音效 特效 echo reverb delay hall church room' },
  { title: '單聲道與左右聲道', slug: 'stereo-to-mono', desc: '只有一邊有聲音時，讓兩邊都聽得到', tool: 'audio', preset: 'both-sides', part: 'sides', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '只有一邊有聲音時會自動讓兩邊都聽得到，其他情況在「聲道」選擇，也可以左右對調。',
    keywords: '只有左邊有聲音 只有右邊有聲音 錄音 轉單聲道 立體聲 左聲道 右聲道 聲道對調 左右相反 左右對調 單邊 一邊沒聲音 單邊沒聲音 耳機 左耳 右耳 mono stereo swap channel' },
  { title: '影片左右聲道', slug: 'video-stereo-to-mono', desc: '只有一邊有聲音時，讓兩邊都聽得到', tool: 'video', mode: 'edit', part: 'sides', about: ['音訊'], accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後選有聲音的那一邊，再輸出。',
    keywords: '影片只有一邊有聲音 影片只有左邊有聲音 影片只有右邊有聲音 影片單聲道 影片左聲道 影片右聲道 影片聲道 影片單邊 影片一邊沒聲音 影片左右對調 耳機 mono stereo channel' },
  { title: '影片變聲', slug: 'change-video-voice', desc: '把影片裡說話的聲音變高、變低或變成機器人', tool: 'video', mode: 'edit', part: 'voice', about: ['音訊'], accept: VIDEO_INPUT_ACCEPT,
    hint: '加入影片後，在「變聲」選一種聲音，播放上面的影片就能試聽。',
    keywords: '影片變音 影片變聲器 影片改變聲音 影片換聲音 影片聲音變尖 影片聲音變低沉 影片男聲變女聲 影片女聲變男聲 影片機器人 影片花栗鼠 影片怪獸 影片匿名 影片配音 受訪者 訪問 爆料 惡搞 搞笑 voice changer video robot chipmunk monster' },
  { title: '影片加回音', slug: 'add-echo-to-video', desc: '聲音像在山谷、浴室、音樂廳或教堂裡', tool: 'video', mode: 'edit', preset: 'echo', part: 'space', about: ['音訊'], accept: VIDEO_INPUT_ACCEPT,
    hint: '已經選好回音；加入影片後播放就能試聽，也可以換成別的地方。',
    keywords: '影片回音 影片迴音 影片殘響 影片混響 影片回聲 影片空間感 影片山谷 影片教堂 影片音樂廳 影片唱歌 影片音效 echo reverb video' },
  { title: '音訊變速', slug: 'change-audio-speed', desc: '加快或放慢，聲音不會變尖', tool: 'audio', part: 'speed', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '加入音訊後，在「播放速度」選速度，按「播放選取的片段」可以先聽。',
    keywords: '調速 聲音 音樂 錄音 加速 快轉 放慢 慢速 倍速 1.5倍 2倍 速度 課程 會議 有聲書 podcast speed tempo faster slower' },
  { title: '音訊轉檔', slug: 'convert-audio', desc: '轉成 MP3、M4A、Opus 或 WAV', tool: 'audio', part: 'output', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '加入音訊後，在「輸出格式」選 MP3、M4A、Opus 或 WAV。',
    keywords: '聲音 音樂 錄音 轉換 格式 mp3轉wav ogg flac aac convert audio' },
  { title: '壓縮音訊', slug: 'compress-audio', desc: '錄音檔太大時縮小', tool: 'audio', preset: 'compress', part: 'output', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '已經選好適合說話錄音的 64 kbps，音樂請把「音質」改成 128 kbps 以上。',
    keywords: '聲音 音樂 錄音 音檔 變小 太大 瘦身 縮小 降低音質 位元率 mp3壓縮 壓縮mp3 wav太大 compress audio smaller' },
  { title: '批次轉換音訊', slug: 'batch-audio', desc: '多個音檔一次轉檔或壓縮，保留歌名與封面', tool: 'audio-batch', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    keywords: '多個音檔 很多音檔 多首 一次 整批 批量 大量 同時 全部 音訊批次轉檔 音檔批次轉檔 批次壓縮音訊 mp3批次 flac轉m4a wav轉m4a 整張專輯 batch bulk multiple convert audio' },
  { title: '音訊轉 MP3', slug: 'convert-to-mp3', desc: 'M4A、WAV、FLAC、OGG 轉成到處都能播的 MP3', tool: 'audio-batch', preset: 'mp3', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '已經選好 MP3，加入一段或好幾段後直接處理，歌名與封面會保留。',
    keywords: '聲音 音樂 錄音 音檔 轉mp3 轉成mp3 變成mp3 存成mp3 m4a轉mp3 wav轉mp3 flac轉mp3 ogg轉mp3 aac轉mp3 opus轉mp3 語音備忘錄 車用音響 舊音響 convert to mp3 converter' },
  { title: '統一音量', slug: 'normalize-audio', desc: '好幾段錄音調成一樣大聲，不會破音', tool: 'audio-batch', preset: 'loudness', part: 'volume', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '已經選好適合說話的音量，加入錄音後直接處理；音樂請在「音量」改選。',
    keywords: '響度 音量一致 音量平衡 一樣大聲 音量標準化 正規化 忽大忽小 大小聲 太小聲 音量不一 loudness lufs normalize normalization leveling podcast' },
  { title: '影片統一音量', slug: 'normalize-video-volume', desc: '好幾部影片調成一樣大聲，不會破音', tool: 'video-batch', preset: 'loudness', part: 'volume', about: ['音訊'], accept: VIDEO_INPUT_ACCEPT,
    hint: '已經選好適合影片的音量，加入影片後直接處理，畫面維持原畫質。',
    keywords: '影片響度 影片音量一致 影片音量平衡 影片一樣大聲 影片忽大忽小 影片大小聲 loudness normalize video' },
  { title: '合併音訊', slug: 'merge-audio', desc: '把多段錄音接成一段', tool: 'audio-merge', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    keywords: '結合 拼接 串接 接起來 連接 多段 聲音 音樂 歌曲 組曲 mp3合併 合併mp3 merge join combine concat audio' },
  { title: '錄音加配樂', slug: 'add-background-music', desc: '說話時音樂自動變小聲，適合 podcast、旁白', tool: 'audio-mix', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '先加入說話的錄音，再選一首音樂，按「試聽」邊聽邊調音量。',
    keywords: '錄音加背景音樂 錄音加音樂 旁白加音樂 旁白配樂 音訊混音 背景音樂 背景音 襯底音樂 墊樂 襯樂 混音 疊在一起 疊加 兩個音檔 兩段聲音 同時播放 片頭音樂 片尾音樂 旁白 有聲書 播客 冥想 廣告 自動閃避 壓低音樂 bgm ducking mix overlay background music voice over podcast' },
  { title: '音訊切成好幾段', slug: 'split-audio', desc: '長錄音依長度、大小或章節分段，音質不變', tool: 'audio-split', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    keywords: '音檔分割 音檔切割 音訊分段 切段 切開 拆成 拆分 分成 分割錄音 長錄音 會議 課程 podcast 播客 專輯 有聲書 章節 太長 太大 split cut divide parts segments chapters' },
  { title: '修改歌曲資訊與封面', slug: 'edit-audio-tags', desc: '歌名、演出者、專輯與封面，可以一次改很多首', tool: 'audio-tags', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    keywords: '編輯 更改 改歌名 歌手 演唱者 專輯封面 專輯圖 歌曲封面 mp3封面 換封面 加封面 音樂資訊 曲目編號 音軌 年份 曲風 類型 標籤 批次 中繼資料 mp3tag id3 tag metadata cover artwork album title artist' },
  { title: '修正歌名亂碼', slug: 'fix-garbled-song-titles', desc: '把變成符號的中文、日文歌名改回來', tool: 'audio-tags', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '加入歌曲後，看到「資訊看起來是亂碼」時選原本的編碼，按「修正亂碼」。',
    keywords: '歌曲亂碼 mp3亂碼 音樂亂碼 歌手亂碼 文字亂碼 顯示不出來 看不懂 問號 符號 編碼 轉碼 車用音響 big5 gbk 簡體 unicode encoding garbled mojibake' },
  { title: '音訊轉影片', slug: 'audio-to-video', desc: '一段聲音配上圖片或歌名，MP3 變成 MP4', tool: 'audio-video', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '加入聲音後選一張圖片，或用單色背景加上歌名，影片長度會和聲音一樣。',
    keywords: '音樂轉影片 錄音轉影片 音檔轉影片 歌曲轉影片 聲音轉影片 音樂做成影片 錄音做成影片 音檔做成影片 歌曲做成影片 聲音做成影片 轉成影片 變成影片 mp3轉mp4 mp3轉影片 mp3變mp4 wav轉mp4 m4a轉mp4 聲音加圖片 音樂加圖片 mp3加圖片 歌曲加圖片 配圖 封面 上傳youtube yt 傳ig 投稿 podcast 播客 轉檔 audio to video music to video mp3 to mp4 image' },
  { title: '製作聲波影片', slug: 'audiogram', desc: '長條跟著聲音跳動，適合分享 podcast 或歌曲', tool: 'audio-video', preset: 'bars', about: ['音訊'], accept: AUDIO_INPUT_ACCEPT,
    hint: '已經選好會跳動的長條；加入聲音後選一張圖片，或直接用單色背景。',
    keywords: '聲波圖 聲波動畫 波形影片 波形動畫 音波 音樂視覺化 視覺化 頻譜 跳動 節奏 播客 podcast影片 節目片段 限時動態 reels audiogram waveform visualizer spectrum audio video' },
  { title: '取出影片的聲音', slug: 'extract-audio', desc: '存成 M4A、MP3 或無損 WAV', tool: 'video', mode: 'extract-audio', part: 'format', about: ['音訊'], accept: VIDEO_INPUT_ACCEPT,
    hint: '選好格式就能開始；只要其中一段的話，在「其他調整」剪輯。',
    keywords: '影片轉音訊 影片轉m4a 影片轉wav mp4轉m4a mp4轉wav 抽出 擷取 提取 音樂 音檔 extract audio' },
  { title: '影片轉 MP3', slug: 'video-to-mp3', desc: '只留下影片的聲音，存成到處都能播的 MP3', tool: 'video', mode: 'extract-audio', preset: 'mp3', part: 'format', about: ['音訊'], accept: VIDEO_INPUT_ACCEPT,
    hint: '已經選好 MP3，按「取出音訊」就開始；只要其中一段的話，在「其他調整」剪輯。',
    keywords: 'mp4轉mp3 mov轉mp3 webm轉mp3 mkv轉mp3 影片存成mp3 視頻轉mp3 短片轉mp3 音樂 音檔 video to mp3 converter' },

  { title: '合併 PDF', slug: 'merge-pdf', desc: '好幾份 PDF 接成一份，也能插入圖片', tool: 'pdf', mode: 'pages', about: ['PDF'], accept: `${PDF},${PICTURE},${SVG}`,
    hint: '加入 PDF 或圖片，排好順序再下載。',
    keywords: '文件 結合 拼接 照片 圖片和pdf合併 插入圖片 混合 merge combine' },
  { title: '壓縮 PDF', slug: 'compress-pdf', desc: '縮小掃描檔，或壓到指定大小', tool: 'pdf', mode: 'compress', about: ['PDF'], accept: PDF,
    keywords: '文件 縮小 減少 太大 變小 檔案大小 掃描 寄信 附件 上傳限制 檔案上限 指定大小 圖片多 compress reduce size smaller pdf壓到 kb mb' },
  { title: '在 PDF 上填寫文字', slug: 'fill-pdf', desc: '填表單、打勾、寫日期，不必列印', tool: 'pdf', mode: 'fill', about: ['PDF'], accept: PDF,
    keywords: '文件 表格 表單 申請書 報名表 填表 填空 打勾 勾選 打叉 圈選 日期 加字 打字 編輯 文字框 fill form edit text checkbox' },
  { title: 'PDF 畫重點', slug: 'highlight-pdf', desc: '螢光筆自動對齊文字，也能劃底線與刪除線', tool: 'pdf', mode: 'draw', preset: 'highlight', about: ['PDF'], accept: PDF,
    hint: '加入檔案後，從第一個字拖曳到最後一個字。',
    keywords: '文件 螢光筆 螢光 重點 標記 標示 劃線 畫線 底線 刪除線 註解 註記 標註 閱讀 論文 講義 課本 highlight highlighter underline strikethrough annotate' },
  { title: 'PDF 手寫與標註', slug: 'annotate-pdf', desc: '用畫筆寫字，或加箭頭、方框與圓圈', tool: 'pdf', mode: 'draw', preset: 'pen', about: ['PDF'], accept: PDF,
    hint: '已經選好「畫筆」，加入檔案後直接在頁面上寫；也能換成箭頭、方框或圓圈。',
    keywords: '文件 畫筆 畫圖 塗鴉 手寫筆記 筆記 圈起來 圈重點 框起來 紅筆 批改 改作業 校稿 審稿 註解 註記 標記 手寫筆 平板 draw pen ink annotate markup' },
  { title: '在 PDF 上簽名', slug: 'sign-pdf', desc: '手寫或放上簽名圖，不必列印', tool: 'pdf', mode: 'sign', about: ['PDF'], accept: PDF,
    keywords: '文件 簽名 簽署 簽字 簽約 合約 同意書 電子簽名 印章 蓋章 手寫 sign signature esign 簽核 簽署' },
  { title: 'PDF 加騎縫章', slug: 'pdf-seam-stamp', desc: '一個章分給每一頁的紙邊，抽換過看得出來', tool: 'pdf', mode: 'seam', about: ['PDF'], accept: PDF,
    hint: '加入 PDF，再選印章的圖片。',
    keywords: '文件 騎縫章 齊縫章 騎縫 騎縫印 跨頁蓋章 跨頁章 蓋章 印章 公司章 大小章 用印 合約 契約 簽約 防抽換 防偽 每頁蓋章 side stamp seal seam perforation' },
  { title: 'PDF 塗黑個資', slug: 'redact-pdf', desc: '移除姓名、證號等文字，不只是蓋住', tool: 'pdf', mode: 'redact', about: ['PDF'], accept: PDF,
    keywords: '文件 遮住 遮蓋 遮蔽 塗掉 蓋掉 打碼 馬賽克 隱藏 身分證字號 帳號 地址 電話 去識別化 黑條 redact censor blackout hide' },
  { title: 'PDF 加頁碼', slug: 'number-pdf', desc: '選格式與位置，可以跳過封面', tool: 'pdf', mode: 'number', about: ['PDF'], accept: PDF,
    keywords: '文件 頁碼 頁數 頁次 編號 頁尾 頁首 報告 page number numbering footer 流水號' },
  { title: 'PDF 加浮水印', slug: 'watermark-pdf', desc: '標示用途，或放上商標', tool: 'pdf', mode: 'watermark', about: ['PDF'], accept: PDF,
    keywords: '加圖片 放圖片 插入圖片 文件 水印 僅供使用 影本 草稿 機密 商標 logo watermark draft confidential' },
  { title: 'PDF 加書籤', slug: 'pdf-bookmarks', desc: '自動找標題或貼上目錄，點一下就跳到那一頁', tool: 'pdf', mode: 'bookmarks', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後按「自動找標題」，或直接點頁面上的文字加書籤。',
    keywords: '文件 書簽 目錄 目次 大綱 章節 索引 導覽 導覽窗格 側邊欄 快速跳頁 跳到 修改書籤 編輯書籤 刪除書籤 論文 電子書 掃描書 pdf目錄 pdf書籤 做目錄 加目錄 產生目錄 bookmark bookmarks outline table of contents toc navigation' },
  { title: 'PDF 固定表單與註解', slug: 'flatten-pdf', desc: '填好的欄位不能再改，螢光筆也固定在頁面上', tool: 'pdf', mode: 'flatten', preset: 'fix', about: ['PDF'], accept: PDF,
    keywords: '文件 攤平 平面化 扁平化 壓平 表格 表單 欄位 鎖定 鎖住 列印 印不出來 註解 便利貼 flatten form fields comments annotations readonly' },
  { title: '移除 PDF 註解', slug: 'remove-pdf-annotations', desc: '拿掉螢光筆、便利貼與手寫，內文不變', tool: 'pdf', mode: 'flatten', preset: 'remove', about: ['PDF'], accept: PDF,
    hint: '已經選好全部移除，加入 PDF 後直接下載。',
    keywords: '文件 刪除註解 清除註解 去除 刪掉 拿掉 螢光筆 重點 便利貼 留言 批註 註記 標註 畫線 手寫 remove delete clear comments annotations highlights' },
  { title: '查看與清除 PDF 資訊', slug: 'pdf-info', desc: '作者、標題、製作軟體與時間', tool: 'pdf', mode: 'info', about: ['PDF'], accept: PDF,
    keywords: '文件 屬性 內容屬性 改作者 改標題 作者名字 姓名 個資 隱私 中繼資料 移除 去除 刪除 修改 編輯 建立時間 建立日期 修改日期 主旨 關鍵字 metadata properties author title remove clean exif' },
  { title: 'PDF 加密碼', slug: 'protect-pdf', desc: '打開檔案時要輸入密碼', tool: 'pdf', mode: 'protect', about: ['PDF'], accept: PDF,
    keywords: '文件 加密 上鎖 鎖住 鎖定 保護 設密碼 設定密碼 密碼保護 防止偷看 機密 合約 薪資單 password encrypt lock protect secure' },
  { title: 'PDF 解除密碼', slug: 'unlock-pdf', desc: '知道密碼，存成打開不用再輸入的檔案', tool: 'pdf', mode: 'unlock', about: ['PDF'], accept: PDF,
    hint: '加入有密碼的 PDF，輸入一次密碼；同一個密碼可以一次解除好幾份。',
    keywords: '文件 解鎖 解密 移除密碼 去除密碼 取消密碼 拿掉密碼 刪除密碼 不用密碼 免密碼 加密檔案 打不開 帳單 電子帳單 信用卡帳單 對帳單 薪資單 報稅 身分證字號 無法列印 印不出來 權限 unlock decrypt remove password' },
  { title: 'PDF 拆成多份', slug: 'split-pdf', desc: '每幾頁一份、依書籤，或選從哪一頁分開', tool: 'pdf', mode: 'split', about: ['PDF'], accept: PDF,
    keywords: '文件 分割 拆分 拆開 切開 切割 切成 分開 分成多份 分檔 分批 每頁一份 每一頁 單頁 一頁一頁 一頁一檔 章節 依章節 依書籤 書籤 split separate burst divide' },
  { title: 'PDF 一頁拆成兩頁', slug: 'split-pdf-spreads', desc: '攤開掃描的書，左右分成兩頁', tool: 'pdf', mode: 'halve', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後會自動找每一頁的中縫；位置不對時，拖曳頁面上的線。',
    keywords: '文件 掃描書 掃描 書本 跨頁 對開 雙頁 左右拆開 左右分開 左右分割 上下拆開 切半 對半切 從中間切開 拆頁 分頁 兩頁變一頁 單頁 直書 漫畫 a3變a4 a3轉a4 spread halve split half two pages unspread' },
  { title: 'PDF 裁白邊', slug: 'crop-pdf', desc: '去掉四周空白，手機上字比較大', tool: 'pdf', mode: 'crop', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後會自動找出白邊，也可以拖曳頁面上的框。',
    keywords: '文件 裁切 裁剪 裁邊 切邊 去邊 去白邊 留白 空白 邊界 邊距 頁面大小 電子書 閱讀器 論文 crop trim margins kindle' },
  { title: 'PDF 統一紙張大小', slug: 'resize-pdf-pages', desc: '每一頁都改成 A4 或其他尺寸', tool: 'pdf', mode: 'paper', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後選紙張，每一頁會等比例縮放放到紙上。',
    keywords: '文件 頁面大小 pdf頁面大小 b4轉a4 a3轉a4 尺寸 紙張 縮放 放大 縮小 a4 a3 a5 b4 b5 letter 直式 橫式 邊界 留白 列印 一致 不一樣大 resize page size paper scale' },
  { title: 'PDF 多頁合一', slug: 'pdf-pages-per-sheet', desc: '一張紙放 2 到 16 頁，省紙好帶', tool: 'pdf', mode: 'sheets', preset: 'flow', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後選「每張幾頁」，右邊會顯示排好的樣子。',
    keywords: '每張頁數 縮印 縮小列印 省紙 2合1 4合1 二合一 四合一 兩頁 四頁 一頁多張 講義 排版 重複 n-up nup pages per sheet handout' },
  { title: 'PDF 做成小冊子', slug: 'pdf-booklet', desc: '雙面印好對折，頁次自動排好', tool: 'pdf', mode: 'sheets', preset: 'booklet', about: ['PDF'], accept: PDF,
    hint: '已經排成小冊子，加入 PDF 後直接下載；直書請把裝訂改成右邊。',
    keywords: '小書 手冊 對折 裝訂 騎馬釘 拼版 雙面列印 booklet imposition' },
  { title: 'PDF 轉灰階', slug: 'grayscale-pdf', desc: '去掉顏色，列印不用彩色墨水', tool: 'pdf', mode: 'gray', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後會先看到轉好的樣子，沒問題就下載。',
    keywords: '文件 黑白 單色 去色 彩色變黑白 彩色轉黑白 黑白列印 省墨水 省碳粉 影印 grayscale greyscale gray black and white monochrome bw' },
  { title: '擷取 PDF 頁面', slug: 'extract-pdf-pages', desc: '點縮圖選要留下的頁', tool: 'pdf', mode: 'pick', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後點要留下的頁，也可以輸入頁碼。',
    keywords: '文件 抽頁 取出 抽出 留下 保留 單頁 頁碼 extract pages' },
  { title: '刪除 PDF 頁面', slug: 'delete-pdf-pages', desc: '點縮圖拿掉不要的頁', tool: 'pdf', mode: 'remove', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後點要刪除的頁，其他頁的內容不變。',
    keywords: '文件 刪頁 刪掉 移除頁面 去除 拿掉 不要的頁 刪除空白頁 廣告頁 delete remove pages' },
  { title: '旋轉與排序 PDF 頁面', slug: 'organize-pdf', desc: '看縮圖轉正、換順序', tool: 'pdf', mode: 'arrange', about: ['PDF'], accept: PDF,
    keywords: '橫直 轉向 橫向 直向 方向 文件 調整 重新排列 掃描 rotate reorder' },
  { title: 'PDF 插入空白頁', slug: 'insert-pdf-pages', desc: '在任一頁後面加一張白紙', tool: 'pdf', mode: 'arrange', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後，按任一頁的「加空白」。要讓每份檔案都從正面開始印，可以在「合併 PDF」勾選補空白頁。',
    keywords: '文件 白紙 加頁 新增頁面 增加 雙面列印 偶數頁 補頁 insert add blank page duplex' },
  { title: 'PDF 轉圖片', slug: 'pdf-to-images', desc: '每頁存成 JPEG 或 PNG', tool: 'pdf', mode: 'export', about: ['PDF'], accept: PDF,
    keywords: '文件 轉檔 轉換 pdf轉jpg pdf轉png ai轉jpg ai轉png ai檔 illustrator pdf to image' },
  { title: 'PDF 轉長圖', slug: 'pdf-to-long-image', desc: '好幾頁接成一張，在聊天軟體直接看', tool: 'pdf', mode: 'long', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後按「接成長圖」；已經選好裁掉白邊，手機上字比較大。',
    keywords: '文件 長圖片 長截圖 接成一張 合成一張 接在一起 全部一張 直向 傳line line看 手機看 聊天 分享 轉檔 pdf轉一張圖 pdf轉jpg一張 long image scroll single image one image stitch' },
  { title: '比較 PDF', slug: 'compare-pdf', desc: '標出兩個版本哪裡不一樣，左右對照', tool: 'pdf', mode: 'compare', about: ['PDF'], accept: PDF,
    hint: '選好舊的和新的兩份 PDF，就會列出改過的字、圖片與線條。掃描檔沒有文字，只能比畫面。',
    keywords: '文件 比對 差異 對照 核對 兩份 兩個版本 新舊版本 版本比較 合約 契約 報價單 圖面 修改了什麼 改了哪裡 哪裡不同 不一樣 找不同 找出差異 compare diff difference contract version' },
  { title: 'PDF 轉文字', slug: 'pdf-to-text', desc: '取出整份文字，複製或存成 TXT', tool: 'pdf', mode: 'text', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後就會列出文字，被換行切斷的句子會自動接好。掃描檔的每一頁都是圖片，不能取出文字。',
    keywords: '文件 純文字 文字檔 記事本 轉檔 轉換 pdf轉txt pdf轉純文字 複製文字 複製pdf文字 擷取文字 提取文字 取出文字 抽出文字 文字擷取 匯出文字 轉成文字 換行 斷行 段落 表格 直書 pdf to text txt extract copy' },
  { title: 'PDF 轉 Word', slug: 'pdf-to-word', desc: '文字、表格與圖片都能再修改', tool: 'pdf', mode: 'word', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後會自動排好版面，看過預覽再下載。掃描檔的每一頁都是圖片，轉過去也不能改字。',
    keywords: '文件 文書 轉檔 轉換 轉成可以編輯 編輯 修改 改字 改內容 可編輯 重新編輯 docx doc pdf轉word pdf轉docx pdf轉doc 履歷 合約 契約 報告 論文 google文件 google docs pages writer pdf to word convert editable' },
  { title: 'PDF 轉 PowerPoint', slug: 'pdf-to-powerpoint', desc: '每頁一張投影片，文字可以直接改', tool: 'pdf', mode: 'slides', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後會列出每一張投影片，看過預覽再下載。掃描檔的每一頁都是圖片，轉過去也不能改字。',
    keywords: '文件 簡報 簡報檔 投影片 轉檔 轉換 編輯 修改 改字 可編輯 ppt pptx pdf轉ppt pdf轉pptx pdf轉簡報 pdf轉投影片 pdf變成簡報 google簡報 google slides keynote impress pdf to powerpoint pdf to ppt slides presentation' },
  { title: 'PDF 轉 Excel', slug: 'pdf-to-excel', desc: '找出表格，存成 XLSX 或 CSV', tool: 'pdf', mode: 'tables', about: ['PDF'], accept: PDF,
    hint: '加入 PDF 後會列出找到的表格，跨頁的自動接起來，數字可以直接加總。掃描檔的每一頁都是圖片，不能轉換。',
    keywords: '文件 表格 試算表 轉檔 轉換 excel xlsx xls csv pdf轉excel pdf轉xlsx pdf轉csv pdf表格 擷取表格 提取表格 取出表格 匯出表格 複製表格 對帳單 交易明細 帳單 報價單 明細 清單 google試算表 google sheets numbers pdf to excel table extract spreadsheet' },
  { title: '圖片轉 PDF', slug: 'images-to-pdf', desc: '每張圖片做成一頁，畫質不變', tool: 'pdf', mode: 'images', about: ['PDF', '圖片'], accept: `${PICTURE},${SVG}`,
    keywords: '照片 文件 轉檔 轉換 合併 jpg轉pdf tiff轉pdf psd轉pdf tif 傳真 傳真檔 掃描檔 多頁 image to pdf' },
  { title: 'SVG 轉 PDF', slug: 'svg-to-pdf', desc: '線條與文字維持向量，放大、印刷都清楚', tool: 'pdf', mode: 'svg', about: ['PDF', '圖片'], accept: SVG,
    hint: '文字會變成外框，對方的電腦沒有同樣的字型也不會跑掉，但仍然找得到、複製得了。',
    keywords: '向量圖 向量檔 向量 商標 標誌 圖示 線稿 圖表 流程圖 印刷 送印 送印檔 名片 轉檔 轉換 svg轉pdf svg存成pdf logo inkscape figma mermaid drawio vector svg to pdf' },
  { title: '取出 PDF 裡的圖片', slug: 'extract-pdf-images', desc: '拿到原本的照片與插圖，不是整頁截圖', tool: 'pdf', mode: 'pictures', about: ['PDF', '圖片'], accept: PDF,
    hint: '加入 PDF 後會列出所有圖片，勾選要的再下載。',
    keywords: '文件 抽出 擷取 提取 匯出 照片 相片 插圖 圖檔 素材 原圖 extract images export pictures' },
  { title: '大圖拆成 A4 列印', slug: 'print-poster', desc: '圖片或 PDF 放大成海報，分成好幾張紙印', tool: 'pdf', mode: 'poster', about: ['PDF', '圖片'], accept: `${PDF},${PICTURE},${SVG}`,
    hint: '加入圖片或 PDF，選橫的要排幾張紙。',
    keywords: '文件 照片 海報 大海報 做海報 印海報 大圖輸出 大圖 放大列印 分割列印 分頁列印 拼接列印 拼貼列印 拼圖列印 多張拼接 跨頁列印 拼成 拆頁 a3 a2 a1 a0 a4拼 佈置 教室佈置 看板 poster tile tiled tiling print large banner' },
  { title: '拍照轉掃描檔', slug: 'scan-to-pdf', desc: '拉正斜拍的文件、去掉陰影，存成 PDF', tool: 'scan', about: ['PDF', '圖片'], accept: PHOTO,
    keywords: '照片 相片 手機 拍文件 文件掃描 身分證掃描 掃描器 掃描機 掃描成pdf 去除陰影 照片去陰影 拉直 透視 梯形 校正 歪斜 歪掉 影子 收據 發票 筆記 白板 合約 考卷 影本 scan scanner document deskew perspective shadow' },
  { title: '製作證件影本', slug: 'id-card-copy', desc: '正反面排成一張 A4，蓋上「僅供…使用」', tool: 'id-copy', about: ['圖片', 'PDF'], accept: PHOTO,
    hint: '正面和反面的照片一起選。印出來是證件的實際大小，寫上用途的字和證件合成同一張圖，不能單獨刪掉。',
    keywords: '證件正反面 身分證正反面 身分證影本 身份證影本 身分證影印 健保卡影本 駕照影本 行照影本 護照影本 存摺影本 存摺封面 印章證明 居留證影本 學生證影本 僅供使用 僅供申辦 證件加浮水印 身分證加浮水印 證件浮水印 防盜用 影印 列印 a4 實際大小 正反面合併 id card copy photocopy front back' },
  { title: '圖片合成 GIF', slug: 'images-to-gif', desc: '多張圖片做成動圖', tool: 'gif-maker', about: ['圖片'], accept: PHOTO,
    keywords: '照片 動畫 幻燈片 連拍 製作 貼圖 圖片轉gif 圖片做成gif 照片做成gif 圖片變gif make animation slideshow 定格動畫 stop motion' },
  { title: '合併 GIF', slug: 'merge-gif', desc: '好幾個 GIF 接成一個，也能插入圖片', tool: 'gif-maker', accept: `${GIF},${PHOTO}`,
    keywords: '動圖 接起來 接在一起 串接 串起來 拼接 結合 組合 合成一個 片尾 merge join combine concat gifs' },
  { title: 'WebP 轉 GIF', slug: 'webp-to-gif', desc: '會動的 WebP 或 APNG 變成到處都能播的 GIF', tool: 'gif-convert', preset: 'gif', about: ['圖片'], accept: '.webp,.png,.apng,image/webp,image/png,image/apng',
    keywords: '動圖 動畫 動態webp 會動的webp webp動圖 會動的webp轉gif 動態webp轉gif 會動的png轉gif webp轉動圖 apng轉gif 動態png 會動的png 貼圖轉gif 轉檔 轉換 convert animated webp apng to gif' },
  { title: '製作會動的 LINE 貼圖', slug: 'animated-line-stickers', desc: '圖片加上跳動、搖擺等動作，或用影片與 GIF', tool: 'sticker', mode: 'moving', about: ['圖片'], accept: `${PHOTO},${GIF},${VIDEO_INPUT_ACCEPT}`,
    keywords: '照片 line貼圖 動態貼圖 動畫貼圖 動圖 貼圖製作 原創貼圖 gif轉貼圖 影片轉貼圖 影片做成貼圖 圖片動起來 creators market animated sticker' },
  { title: '製作會動的 Telegram 或 WhatsApp 貼圖', slug: 'animated-telegram-whatsapp-stickers', desc: '影片、GIF 或圖片都能做，也支援 Discord', tool: 'sticker', mode: 'moving', part: 'telegram', about: ['圖片'], accept: `${GIF},${VIDEO_INPUT_ACCEPT}`,
    hint: '在「用在哪裡」選 Telegram、WhatsApp 或 Discord，尺寸、格式與檔案大小會自動符合。',
    keywords: '動態貼圖 動畫貼圖 影片貼圖 動圖 tg動態貼圖 dc動態貼圖 gif轉貼圖 影片轉貼圖 video sticker animated sticker webm' },
  { title: '製作會動的 LINE 表情貼', slug: 'animated-line-emoji', desc: '180 × 180 的動畫，自動去背並打包', tool: 'sticker', mode: 'moving', part: 'line-emoji', about: ['圖片'], accept: '',
    keywords: '圖片 影片 gif 動態表情貼 動畫表情貼 動態表情符號 小表情 creators market animated emoji' },

  { title: '看影片、GIF 與音訊規格', slug: 'media-info', desc: '長度、每秒格數、編碼與位元率', tool: 'info', about: ['音訊'], accept: `${VIDEO_INPUT_ACCEPT},${AUDIO_INPUT_ACCEPT},${GIF}`,
    keywords: '查看 影片資訊 音訊資訊 聲音資訊 影片詳細資料 影片解析度 影片尺寸 影片幾fps 每秒幾格 幀數 fps 碼率 取樣率 聲道 hdr h264 h265 hevc codec bitrate mediainfo info gif資訊 播不出來 檔案資訊 檔案詳細資料' },
  { title: '清理與壓縮 SVG', slug: 'optimize-svg', desc: '移除多餘內容與不安全的程式碼', tool: 'svg', accept: SVG,
    keywords: '向量圖 圖示 最佳化 變小 vector icon optimize' },
  { title: '產生網站圖示', slug: 'favicon-generator', desc: '一張圖做出整組 Favicon', tool: 'favicon', accept: `${STILL},${SVG},${GIF}`,
    keywords: '主畫面 應用程式圖示 app pwa ico icon apple touch manifest' },
  { title: '產生 QR Code', slug: 'qr-code-generator', desc: '網址、Wi-Fi 或聯絡人變成 QR Code', tool: 'qr-code', about: ['圖片'], accept: '',
    keywords: '圖片 二維碼 二維條碼 行動條碼 qrcode qr碼 連結 網址轉 wifi 無線網路 分享密碼 名片 電子名片 通訊錄 vcard 掃碼 掃一掃 立牌' },
  { title: '產生商品條碼', slug: 'barcode-generator', desc: 'EAN-13、UPC 或貨號條碼，可以一次做很多個', tool: 'barcode', mode: 'retail', about: ['圖片'], accept: '',
    keywords: '圖片 一維條碼 國際條碼 barcode ean ean13 ean8 upc jan isbn 書號 gs1 商品編號 庫存 倉庫 序號條碼 sku code128 code 128 code39 code 39 批次 產生器 generator' },
  { title: '製作發票載具條碼', slug: 'invoice-carrier-barcode', desc: '手機條碼變成圖片，可以印出來或放桌面', tool: 'barcode', mode: 'carrier', about: ['圖片'], accept: '',
    keywords: '雲端發票 電子發票 統一發票 載具 手機載具 手機條碼 財政部 一維條碼 barcode code39' },
  { title: 'QR Code 貼紙', slug: 'qr-code-labels', desc: '排滿 A4 貼紙存成 PDF，旁邊可以印字', tool: 'labels', mode: 'qr', about: ['PDF'], accept: '',
    keywords: '標籤 標籤紙 標籤機 標籤貼紙 a4貼紙 a4標籤 排版 列印 印 批次 大量 整張 財產編號 財產標籤 財產貼紙 資產標籤 盤點 二維碼 qrcode qr碼 excel label labels sticker sheet print avery' },
  { title: '條碼貼紙', slug: 'barcode-labels', desc: '加上品名、價格，可以從 Excel 貼上整批', tool: 'labels', mode: 'barcode', about: ['PDF'], accept: '',
    keywords: '標籤 標籤紙 標籤機 標籤貼紙 商品標籤 價格標籤 標價 標價貼紙 價格貼紙 商品貼紙 一維條碼 a4貼紙 a4標籤 排版 列印 印 批次 大量 整張 庫存 倉庫 盤點 貨號 sku ean 序號 excel barcode label labels sticker sheet print avery' },
  { title: '姓名貼與編號貼紙', slug: 'text-labels', desc: '姓名、地址或連續編號，排滿 A4 貼紙', tool: 'labels', mode: 'text', about: ['PDF'], accept: '',
    keywords: '標籤 標籤紙 標籤機 標籤貼紙 姓名貼紙 名字貼 名字貼紙 地址貼 地址標籤 地址貼紙 收件人 寄件人 信封 流水號 序號 號碼貼 號碼牌 座位 文字貼紙 a4貼紙 a4標籤 排版 列印 印 批次 整張 excel name address label labels sticker number print avery' },
  { title: '讀取 QR Code 與條碼', slug: 'qr-code-reader', desc: '從截圖或照片讀出網址或號碼，不必用手機掃', tool: 'code-reader', about: ['圖片'], accept: PHOTO,
    keywords: '圖片 截圖 螢幕截圖 照片 掃描 掃碼 掃一掃 掃描器 解碼 辨識 識別 解析 看內容 是什麼 二維碼 二維條碼 行動條碼 qrcode qr碼 wifi 發票 scan scanner read reader decode decoder barcode' },

  { title: '批次改檔名', slug: 'batch-rename', desc: '加上編號或文字，一次改好很多檔案', tool: 'rename', preset: 'number', about: ['圖片', 'PDF'], accept: ANY_FILE,
    keywords: 'photo photos 照片 圖片 檔案 重新命名 改名 更名 改名字 檔名 編號 流水號 序號 批量 整批 大量 多個 排序 取代 文字 img dsc rename files batch bulk number sequence' },
  { title: '找出重複的照片', slug: 'find-duplicate-photos', desc: '重複、改過大小或連拍很像的，選要留哪幾張', tool: 'duplicates', about: ['圖片'], accept: PICTURE,
    keywords: '圖片 相片 相簿 整理照片 整理相簿 清理照片 清理相簿 清理空間 空間不足 省空間 釋放空間 手機容量 相似 類似 相似照片 照片太多 重複照片 重複圖片 重覆 一樣的照片 一樣的圖片 相同 比對 連拍 挑照片 選照片 最清楚 去重 刪除重複 刪重複 刪照片 找重複 檔案 duplicate duplicates dedupe similar photos similar images cleaner burst find same' },
  { title: '照片依拍攝日期改名', slug: 'rename-photos-by-date', desc: '檔名換成拍攝的日期與時間，方便排序', tool: 'rename', preset: 'date', about: ['圖片'], accept: CAPTURED,
    hint: '加入照片後，新檔名就會用拍攝日期，也可以再放入「時間」。',
    keywords: '影片 圖片 檔案 檔名 重新命名 整理照片 整理相簿 日期命名 時間命名 照時間排序 年月日 民國 rename by date taken exif organize' },
];

export const FEATURE_ACCEPT = [...new Set(FEATURES.flatMap(({ accept }) => accept.split(',').filter(Boolean)))].join(',');

/** 網址只寫了工具與模式時，這個模式只做一件事才找得到功能。 */
export function featureAt({ tool, mode }: Place): Feature | undefined {
  const all = FEATURES.filter((feature) => feature.tool === tool && (!mode || feature.mode === mode));
  return all.length === 1 ? all[0] : undefined;
}

/** 一次能處理多個檔案的地方；PDF 工具只有這幾個模式可以。 */
const BATCH = /^(image|sticker|scan|id-copy|watermark|frame|collage|photo-video|gif-maker|gif-convert|video-batch|video-merge|video-layout|audio-batch|audio-merge|audio-tags|svg|info|rename|duplicates|photo-notes|code-reader|raw)\b|^pdf\/(pages|images|svg|arrange|unlock|compare)$/;

/** 能同時處理這些檔案的功能；檔案種類不同時可能一個都沒有。`moving` 是會動的 WebP 與 PNG，不會動的不能當成動圖。 */
export function featuresFor(files: readonly File[], moving: readonly File[] = []): readonly Feature[] {
  return FEATURES.filter(({ accept, tool, mode }) => (
    (files.length < 2 || BATCH.test(`${tool}/${mode ?? ''}`)) && (files.length < 3 || mode !== 'compare')
    && files.every((file) => matchesAccept(file, accept === MOVING && !moving.includes(file) ? GIF : accept))
  ));
}

/** 拿會動的 WebP 來時，「裁切 GIF」看起來像做不到，所以改說「裁切動圖」。 */
export const titleFor = ({ title, accept }: Feature, files: readonly File[]): string => (
  accept === MOVING && files.length > 0 && !files.every((file) => matchesAccept(file, GIF)) ? title.replace(/ ?GIF ?/, '動圖') : title
);

/** 「投影片」裡面也有「影片」，換一個說法才不會找到影片的功能。 */
const plain = (text: string) => text.normalize('NFKC').toLowerCase().replaceAll('投影片', '簡報檔');
const normalize = (text: string) => plain(text).replace(/\s+/g, '');

/** 中文和英數分開，「pdf合併」與「合併 PDF」才會得到一樣的結果。 */
const splitTerms = (query: string) => plain(query).match(/[a-z0-9]+|[^\sa-z0-9]+/g) ?? [];

/** 找不到完全相符時，每兩個字一組比對，讓「照片去背景」也找得到「圖片去背」。 */
const splitPairs = (term: string) => (
  /^[a-z0-9]/.test(term) || term.length < 3 ? [term] : Array.from({ length: term.length - 1 }, (_, at) => term.slice(at, at + 2))
);

const MIN_MATCH = 1 / 3;

/** 搜尋的對象。說了「影片」就只找影片的功能，不會用圖片的功能充數。 */
const KINDS: ReadonlyArray<{ name: string; words: RegExp; includes: (feature: Feature) => boolean }> = [
  { name: 'PDF', words: /pdf/g, includes: ({ about }) => !!about?.includes('PDF') },
  { name: 'GIF', words: /gif|動圖/g, includes: ({ title }) => title.includes('GIF') },
  { name: 'SVG', words: /svg|向量圖/g, includes: ({ title }) => title.includes('SVG') },
  { name: '影片', words: /影片|視頻|短片|video|mp4|mov|mkv|webm|avi(?!f)/g, includes: ({ title, accept }) => title.includes('影片') || accept === VIDEO_INPUT_ACCEPT },
  { name: '音訊', words: /音訊|音檔|錄音|audio|mp3|wav|m4a|aac|flac|ogg/g, includes: ({ about }) => !!about?.includes('音訊') },
  { name: '圖片', words: /圖片|照片|相片|image|photo|jpe?g|png|webp|avif/g, includes: ({ about }) => !!about?.includes('圖片') },
];

/** 編輯會動的 WebP 與 APNG 和編輯 GIF 是同一個地方。 */
const MOVING_WORDS = /(動態|動畫|會動)的?(webp|a?png)(動圖|動畫)?|webp(動圖|動畫)|apng/;
/** 說的是要轉成哪一種，不能換掉。 */
const TO_MOVING = /(轉|變|存|做|2|to)成?(動態|動畫|會動)?的?(webp|a?png)|gif|壓縮|變小|^(動態|動畫|會動)?的?(webp|a?png)(動圖|動畫)?$|webp.*a?png|a?png.*webp/;

const SOUND = /音樂|聲音|歌/;
/** 不影響意思的字，留著會比對到不相干的功能。 */
const FILLER = /怎麼|如何|可以|幫我|想要?|製作|把|[做變轉改弄]成|轉(?=\s|$)|的|嗎/g;

export interface SearchResult {
  features: readonly Feature[];
  /** 做不到，或只找到接近的功能時的說明。 */
  note?: string;
}

/** 沒有輸入時回傳全部；標題相符的排在前面。 */
export function searchFeatures(query: string, features: readonly Feature[] = FEATURES): SearchResult {
  if (MOVING_WORDS.test(normalize(query)) && !TO_MOVING.test(normalize(query))) return searchFeatures(normalize(query).replace(MOVING_WORDS, 'gif'), features);
  const whole = normalize(query);
  const terms = splitTerms(query);
  if (terms.length === 0) return { features };
  // 要先看做不到的事，不然「圖片轉svg」會找到「圖片轉檔」。
  const gap = FEATURE_GAPS.find(({ match }) => match.test(whole));
  if (gap) return { features: gap.instead.flatMap((title) => features.filter((feature) => feature.title === title)), note: gap.note };

  const indexed = features.map((feature) => ({
    feature, title: normalize(feature.title), text: normalize(`${feature.title}|${feature.desc}|${feature.keywords}`), words: plain(feature.keywords).split(/\s+/),
  }));
  const rank = (wanted: string[], least: number, among = indexed) => {
    const scored = among.map(({ feature, title, text, words }) => {
      const found = wanted.filter((term) => text.includes(term)).length / wanted.length;
      const inTitle = wanted.filter((term) => title.includes(term)).length / wanted.length;
      // 整句相符的優先，才分得出「gif轉mp4」和「mp4轉gif」；剛好是一個關鍵字的又比只是包含在裡面的好。
      return { feature, found, score: found + inTitle + (text.includes(whole) ? 0.5 : 0) + (words.includes(whole) ? 0.1 : 0) };
    }).filter(({ found }) => found >= least);
    return scored.sort((a, b) => b.score - a.score);
  };
  // 只留下最接近的幾個，不然模糊比對會列出一長串。
  const closest = (ranked: ReturnType<typeof rank>) => (
    ranked.filter(({ score }) => score >= ranked[0].score * 0.75).map(({ feature }) => feature)
  );

  const exact = rank(terms, 1);
  if (exact.length > 0) return { features: exact.map(({ feature }) => feature) };

  // 「音樂」和「聲音」常用來說影片的配樂，沒有提到其他對象時才當成音訊。
  const named = KINDS.filter(({ words }) => whole.search(words) >= 0);
  const kinds = named.length > 0 || !SOUND.test(whole) ? named : KINDS.filter(({ name }) => name === '音訊');
  // 「壓到 200KB」要比對的是單位，不是數字。
  const pairs = (text: string) => [...new Set(splitTerms(text.replace(/\d+(?=[km]b)/gi, ' ').replace(FILLER, ' ')).flatMap(splitPairs))];
  if (kinds.length === 0) {
    const close = closest(rank(pairs(query), MIN_MATCH));
    return close.length > 0 ? { features: close } : { features: [], note: '找不到符合的功能，換個說法試試' };
  }

  const among = indexed.filter(({ feature }) => kinds.every(({ includes }) => includes(feature)));
  const rest = pairs([...kinds.map(({ words }) => words), ...(named.length ? [] : [SOUND])].reduce((text, words) => text.replace(words, ' '), whole));
  const close = rest.length > 0 ? closest(rank(rest, MIN_MATCH, among)) : among.map(({ feature }) => feature);
  if (close.length > 0) return { features: close };
  // 對象認得、要做的事不認得：列出這個對象能做的事，並說明不是搜尋到的結果。
  const about = `和${kinds.map(({ name }) => name).join('、')}有關`.replace(/(?<=[\u4e00-\u9fff])(?=[A-Z])|(?<=[A-Z])(?=[\u4e00-\u9fff])/g, ' ');
  return {
    features: among.map(({ feature }) => feature),
    note: `找不到「${query.trim()}」${among.length > 0 ? `，以下是${about}的功能` : '，換個說法試試'}`,
  };
}
