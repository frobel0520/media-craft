import { AUDIO_INPUT_ACCEPT } from './audio-format';
import { FEATURES, type Feature } from './features';
import { isRaw, matchesAccept, PDF_ACCEPT, RAW_ACCEPT } from './file-accept';
import { CATEGORY_TITLES, type CategoryTitle } from './modules';
import { SUBTITLE_ACCEPT } from './subtitle-file';
import { VIDEO_INPUT_ACCEPT } from './video-compress';

export interface Section {
  title: string;
  features: readonly Feature[];
}

/** 首頁怎麼排。功能的內容在 `features.ts`，這裡只決定放在哪裡：每一類依「想做的事」再分小標題，常用的放前面。同一個功能可以放在好幾類。 */
const LAYOUT: Record<CategoryTitle, ReadonlyArray<readonly [section: string, ...features: string[]]>> = {
  圖片: [
    ['壓縮與轉檔', '壓縮圖片', '圖片轉檔', '調整圖片尺寸', '壓縮 PNG', '圖片轉 SVG', '相機 RAW 轉 JPG'],
    ['去背與證件照', '圖片去背', '照片換背景', '背景變模糊', '製作證件照', '製作證件影本'],
    ['裁切與修圖', '裁切與旋轉圖片', '照片轉正', '圖片調色', '照片去雜訊', '加強照片銳利度', '照片轉素描', '移除雜物與修圖'],
    ['文字與標註', '圖片加文字', '截圖標註', '圖片加浮水印', '照片加上拍攝日期'],
    ['保護隱私', '圖片打碼', '清除照片隱私資訊', '看照片的拍攝資訊'],
    ['拼貼與分割', '拼貼與並排', '截圖接成長圖', '圖片切九宮格', '長圖切成多張'],
    ['外框與形狀', '圖片加邊框', '圖片加圓角', '裁成圓形', '圖片加背景與陰影', '圖片補成正方形'],
    ['做成 PDF、影片或 GIF', '圖片轉 PDF', '拍照轉掃描檔', '大圖拆成 A4 列印', '照片做成影片', '圖片合成 GIF'],
    ['貼圖', '製作 LINE 貼圖', '製作會動的 LINE 貼圖', '製作 LINE 表情貼', '製作會動的 LINE 表情貼', '製作 Telegram 或 WhatsApp 貼圖',
      '製作會動的 Telegram 或 WhatsApp 貼圖', '製作 Discord 貼圖與表情'],
    ['整理、日期與顏色', '找出重複的照片', '修改照片拍攝日期', '修改圖片 DPI', '照片依拍攝日期改名', '批次改檔名', '查圖片色碼'],
  ],
  影片: [
    ['壓縮與轉檔', '壓縮影片', '影片轉檔', '批次處理影片', '影片轉 GIF', '影片轉 WebP', '影片轉 MP3', '取出影片的聲音'],
    ['剪輯', '剪影片', '影片變速', '剪掉影片中間', '影片自動剪掉停頓', '合併影片', '影片加轉場', '影片切成好幾段', '影片淡入淡出'],
    ['讓畫面更好看', '影片防手震', '影片去雜訊', '影片調色', '影片打碼', '影片綠幕去背'],
    ['裁切與排版', '裁切影片畫面', '影片補成直式或方形', '影片並排', '子母畫面'],
    ['文字與字幕', '影片上字幕', '影片加文字或商標', '取出影片的字幕', '字幕檔轉檔', '調整字幕時間', '修正字幕亂碼'],
    ['聲音', '影片換配樂', '調整影片音量', '影片靜音', '影片去除雜音', '影片統一音量', '影片變聲', '影片加回音', '影片左右聲道'],
    ['特殊效果', '縮時影片', '影片倒轉', '影片重複播放', '影片加倒數計時', '影片加進度條', '照片做成影片', '音訊轉影片'],
    ['截圖、資訊與檔名', '擷取影片畫面', '影片自動截圖', '看影片、GIF 與音訊規格', '批次改檔名'],
  ],
  GIF: [
    ['做成動圖', '影片轉 GIF', '影片轉 WebP', '圖片合成 GIF', '合併 GIF', 'WebP 轉 GIF'],
    ['編輯', '壓縮 GIF', '剪短 GIF', '裁切 GIF', 'GIF 改尺寸', 'GIF 變速與倒轉', 'GIF 重播次數', 'GIF 旋轉與翻轉'],
    ['文字與打碼', 'GIF 加文字', 'GIF 逐句字幕', 'GIF 打碼'],
    ['轉成其他檔案', 'GIF 轉影片', 'GIF 轉 WebP', 'GIF 轉 APNG', 'GIF 拆成圖片'],
    ['會動的貼圖', '製作會動的 LINE 貼圖', '製作會動的 LINE 表情貼', '製作會動的 Telegram 或 WhatsApp 貼圖'],
  ],
  音訊: [
    ['剪輯', '剪輯音訊', '自動剪掉停頓', '合併音訊', '錄音加配樂', '音訊切成好幾段', '做手機鈴聲'],
    ['壓縮與轉檔', '音訊轉 MP3', '音訊轉檔', '壓縮音訊', '批次轉換音訊', '影片轉 MP3', '取出影片的聲音'],
    ['做成影片', '音訊轉影片', '製作聲波影片'],
    ['調整聲音', '去除雜音', '統一音量', '音訊變速', '低音加強與等化器', '單聲道與左右聲道'],
    ['變聲與唱歌', '變聲', '加回音與殘響', '音訊升降 key', '去人聲做伴奏'],
    ['歌曲資訊', '修改歌曲資訊與封面', '修正歌名亂碼', '看影片、GIF 與音訊規格'],
  ],
  PDF: [
    ['整理頁面', '合併 PDF', 'PDF 拆成多份', 'PDF 一頁拆成兩頁', '擷取 PDF 頁面', '刪除 PDF 頁面', '旋轉與排序 PDF 頁面', 'PDF 插入空白頁'],
    ['壓縮與轉檔', '壓縮 PDF', '圖片轉 PDF', 'SVG 轉 PDF', '拍照轉掃描檔', '製作證件影本', 'PDF 轉圖片', 'PDF 轉長圖'],
    ['取出內容', 'PDF 轉 Word', 'PDF 轉 PowerPoint', 'PDF 轉 Excel', 'PDF 轉文字', '取出 PDF 裡的圖片'],
    ['填寫、簽名與標註', '在 PDF 上填寫文字', '在 PDF 上簽名', 'PDF 加騎縫章', 'PDF 畫重點', 'PDF 手寫與標註'],
    ['頁碼、書籤與比較', 'PDF 加頁碼', 'PDF 加浮水印', 'PDF 加書籤', '比較 PDF'],
    ['保護與清除', 'PDF 加密碼', 'PDF 解除密碼', 'PDF 塗黑個資', '查看與清除 PDF 資訊', 'PDF 固定表單與註解', '移除 PDF 註解'],
    ['版面與列印', 'PDF 裁白邊', 'PDF 統一紙張大小', 'PDF 多頁合一', 'PDF 做成小冊子', '大圖拆成 A4 列印', 'PDF 轉灰階'],
  ],
  其他: [
    ['QR Code 與條碼', '產生 QR Code', '產生商品條碼', '製作發票載具條碼', '讀取 QR Code 與條碼'],
    ['標籤貼紙', 'QR Code 貼紙', '條碼貼紙', '姓名貼與編號貼紙'],
    ['網站素材', '清理與壓縮 SVG', 'SVG 轉 PDF', '圖片轉 SVG', '產生網站圖示', '查圖片色碼'],
    ['檔案', '批次改檔名', '看照片的拍攝資訊', '修改照片拍攝日期', '看影片、GIF 與音訊規格'],
  ],
};

/** 第一次來的人先看到的功能，各種檔案都有。 */
const COMMON = [
  '壓縮圖片', '圖片轉檔', '圖片去背', '製作證件照', '壓縮影片', '剪影片', '影片轉 GIF', '剪輯音訊', '合併 PDF', '圖片轉 PDF', '在 PDF 上簽名', '產生 QR Code',
];

const byTitle = new Map(FEATURES.map((feature) => [feature.title, feature]));

/** 依名稱找功能；改名或移除的會略過，例如瀏覽器裡的舊紀錄。 */
export const featuresNamed = (titles: readonly string[]): Feature[] => titles.flatMap((title) => byTitle.get(title) ?? []);

export const COMMON_FEATURES: readonly Feature[] = featuresNamed(COMMON);

export const CATEGORIES: ReadonlyArray<{ title: CategoryTitle; sections: readonly Section[] }> = CATEGORY_TITLES.map((category) => ({
  title: category,
  sections: LAYOUT[category].map(([title, ...names]) => ({ title, features: featuresNamed(names) })),
}));

const FILE_KINDS: ReadonlyArray<readonly [CategoryTitle, accept: string]> = [
  ['GIF', '.gif,image/gif'], ['PDF', PDF_ACCEPT], ['其他', '.svg,image/svg+xml'], ['影片', `${VIDEO_INPUT_ACCEPT},${SUBTITLE_ACCEPT}`], ['音訊', AUDIO_INPUT_ACCEPT],
];

/** 把這些檔案能用的功能照分類排好，檔案自己那一類在最前面，只剩一個功能的小標題併成「其他」；每個功能只出現一次。 */
export function arrange(features: readonly Feature[], files: readonly File[], moving: readonly File[] = []): Section[] {
  const left = new Set(features);
  const kind = files.length > 0 && files.every((file) => moving.includes(file)) ? 'GIF' : FILE_KINDS.find(([, accept]) => files.every((file) => matchesAccept(file, accept)))?.[0] ?? '圖片';
  const own = CATEGORIES.filter(({ title }) => title === kind);
  const sections = [...own, ...CATEGORIES.filter((category) => !own.includes(category))].flatMap(({ sections }) => sections).flatMap(({ title, features: all }) => {
    const some = all.filter((feature) => left.delete(feature));
    // 拿 RAW 來的人多半是要轉成 JPG。
    if (files.every(isRaw)) some.sort((one, two) => Number(two.accept === RAW_ACCEPT) - Number(one.accept === RAW_ACCEPT));
    return some.length > 0 ? [{ title, features: some }] : [];
  });
  const single = sections.filter((section) => section.features.length === 1);
  return [
    ...sections.filter((section) => !single.includes(section)),
    ...(single.length ? [{ title: '其他', features: single.flatMap((section) => section.features) }] : []),
  ];
}
