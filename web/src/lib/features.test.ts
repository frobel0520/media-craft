import { describe, expect, it } from 'vitest';
import { FEATURE_ACCEPT, featureAt, FEATURES, featuresFor, searchFeatures, type Feature } from './features';
import { FEATURE_GAPS } from './feature-gaps';
import { MODULES } from './modules';

const find = (query: string) => searchFeatures(query).features.map(({ title }) => title);
const note = (query: string) => searchFeatures(query).note;
const first = (query: string) => find(query)[0];
const file = (name: string, type = '') => new File(['x'], name, { type });
const suggest = (...names: string[]) => featuresFor(names.map((name) => file(name))).map(({ title }) => title);

describe('feature list', () => {
  it('covers every tool and gives each feature its own name', () => {
    expect(new Set(FEATURES.map(({ tool }) => tool))).toEqual(new Set(MODULES.map(({ id }) => id)));
    expect(new Set(FEATURES.map(({ title }) => title)).size).toBe(FEATURES.length);
  });

  it('uses the same name for a tool and its only feature', () => {
    for (const { id, label } of MODULES) {
      const own = FEATURES.filter(({ tool }) => tool === id);
      if (own.length === 1) expect(own[0]!.title).toBe(label);
    }
  });

  it('does not repeat the name in the instructions, which are shown right under it', () => {
    for (const { title, hint } of FEATURES) expect([title, hint?.startsWith(title) ?? false, hint?.endsWith('。') ?? true]).toEqual([title, false, true]);
  });

  it('opens on something different for each feature, so nobody has to look for it again', () => {
    // 這幾組要做的事本來就在同一個畫面，沒有可以先替使用者選好的地方。
    const alike = [
      ['剪影片與變速', '剪掉影片中間'], ['看照片的拍攝資訊', '看影片、GIF 與音訊規格'], ['修改歌曲資訊與封面', '修正歌名亂碼'],
      ['旋轉與排序 PDF 頁面', 'PDF 插入空白頁'], ['圖片合成 GIF', '合併 GIF'],
    ];
    const startOf = ({ tool, mode, part, preset }: Feature) => [tool, mode, part, preset].join();
    const groups = [...new Set(FEATURES.map(startOf))].map((start) => FEATURES.filter((feature) => startOf(feature) === start).map(({ title }) => title));
    expect(groups.filter((same) => same.length > 1).sort()).toEqual(alike.sort());
  });

  it('finds the feature behind an address only when it is the only one', () => {
    expect(featureAt({ tool: 'pdf', mode: 'number' })?.title).toBe('PDF 加頁碼');
    expect(featureAt({ tool: 'video', mode: 'edit' })).toBeUndefined();
    expect(featureAt({ tool: 'colors' })?.title).toBe('查圖片色碼');
    expect(featureAt({ tool: 'pdf' })).toBeUndefined();
  });
});

describe('searchFeatures', () => {
  it('lists everything when nothing is typed', () => expect(find('  ')).toHaveLength(FEATURES.length));

  it.each([
    ['去背', '圖片去背'],
    ['照片去背景', '圖片去背'],
    ['貼圖', '製作 LINE 貼圖'],
    ['影片批次轉檔', '批次處理影片'],
    ['批次壓縮影片', '批次處理影片'],
    ['一次壓縮多部影片', '批次處理影片'],
    ['很多影片', '批次處理影片'],
    ['取色', '查圖片色碼'],
    ['吸色', '查圖片色碼'],
    ['色碼', '查圖片色碼'],
    ['圖片色碼', '查圖片色碼'],
    ['這是什麼顏色', '查圖片色碼'],
    ['照片配色', '查圖片色碼'],
    ['color picker', '查圖片色碼'],
    ['qrcode', '產生 QR Code'],
    ['QR Code 產生器', '產生 QR Code'],
    ['二維碼', '產生 QR Code'],
    ['二維條碼', '產生 QR Code'],
    ['網址轉qr code', '產生 QR Code'],
    ['wifi分享', '產生 QR Code'],
    ['wi-fi 密碼', '產生 QR Code'],
    ['電子名片', '產生 QR Code'],
    ['商品條碼', '產生商品條碼'],
    ['條碼', '產生商品條碼'],
    ['條碼產生器', '產生商品條碼'],
    ['一維條碼', '產生商品條碼'],
    ['ean13', '產生商品條碼'],
    ['code 128', '產生商品條碼'],
    ['isbn 條碼', '產生商品條碼'],
    ['手機條碼', '製作發票載具條碼'],
    ['發票載具', '製作發票載具條碼'],
    ['載具條碼', '製作發票載具條碼'],
    ['掃描 qr code', '讀取 QR Code 與條碼'],
    ['讀取qr掃描', '讀取 QR Code 與條碼'],
    ['qrcode解碼', '讀取 QR Code 與條碼'],
    ['掃描條碼', '讀取 QR Code 與條碼'],
    ['條碼辨識', '讀取 QR Code 與條碼'],
    ['二維碼識別', '讀取 QR Code 與條碼'],
    ['qr code reader', '讀取 QR Code 與條碼'],
    ['barcode scanner', '讀取 QR Code 與條碼'],
    ['line貼圖', '製作 LINE 貼圖'],
    ['貼圖上架', '製作 LINE 貼圖'],
    ['動態貼圖', '製作會動的 LINE 貼圖'],
    ['表情貼', '製作 LINE 表情貼'],
    ['telegram貼圖', '製作 Telegram 或 WhatsApp 貼圖'],
    ['whatsapp 貼圖', '製作 Telegram 或 WhatsApp 貼圖'],
    ['dc表情', '製作 Discord 貼圖與表情'],
    ['discord emoji', '製作 Discord 貼圖與表情'],
    ['會動的貼圖', '製作會動的 LINE 貼圖'],
    ['動態表情貼', '製作會動的 LINE 表情貼'],
    ['會動的telegram貼圖', '製作會動的 Telegram 或 WhatsApp 貼圖'],
    ['discord動態貼圖', '製作會動的 Telegram 或 WhatsApp 貼圖'],
    ['video sticker', '製作會動的 Telegram 或 WhatsApp 貼圖'],
    ['gif轉貼圖', '製作會動的 LINE 貼圖'],
    ['影片做成貼圖', '製作會動的 LINE 貼圖'],
    ['換背景', '照片換背景'],
    ['照片換背景', '照片換背景'],
    ['背景換成別張照片', '照片換背景'],
    ['背景模糊', '背景變模糊'],
    ['人像模式', '背景變模糊'],
    ['證件照換底色', '製作證件照'],
    ['換底色', '製作證件照'],
    ['白底', '照片換背景'],
    ['合併pdf', '合併 PDF'],
    ['PDF 合併', '合併 PDF'],
    ['ｐｄｆ轉jpg', 'PDF 轉圖片'],
    ['pdf分割', 'PDF 拆成多份'],
    ['影片分割', '影片切成好幾段'],
    ['影片切成一分鐘一段', '影片切成好幾段'],
    ['mp4切割', '影片切成好幾段'],
    ['音檔分割', '音訊切成好幾段'],
    ['批次音訊轉檔', '批次轉換音訊'],
    ['很多mp3一次轉檔', '批次轉換音訊'],
    ['音訊轉檔', '音訊轉檔'],
    ['批次處理影片', '批次處理影片'],
    ['錄音分段', '音訊切成好幾段'],
    ['mp3切割', '音訊切成好幾段'],
    ['pdf每頁一份', 'PDF 拆成多份'],
    ['pdf抽頁', '擷取 PDF 頁面'],
    ['pdf刪頁', '刪除 PDF 頁面'],
    ['刪除空白頁', '刪除 PDF 頁面'],
    ['pdf太大', '壓縮 PDF'],
    ['縮小pdf', '壓縮 PDF'],
    ['照片轉pdf', '圖片轉 PDF'],
    ['mp4轉gif', '影片轉 GIF'],
    ['把影片變成gif', '影片轉 GIF'],
    ['影片剪輯', '剪影片與變速'],
    ['影片轉mp3', '影片轉 MP3'],
    ['mp4轉mp3', '影片轉 MP3'],
    ['mp4 to mp3', '影片轉 MP3'],
    ['wav轉mp3', '音訊轉 MP3'],
    ['m4a轉mp3', '音訊轉 MP3'],
    ['轉成mp3', '音訊轉 MP3'],
    ['語音備忘錄轉mp3', '音訊轉 MP3'],
    ['影片轉m4a', '取出影片的聲音'],
    ['影片音量', '調整影片音量'],
    ['影片太小聲', '調整影片音量'],
    ['影片聲音調大', '調整影片音量'],
    ['video volume', '調整影片音量'],
    ['裁切照片', '裁切與旋轉圖片'],
    ['照片轉正', '照片轉正'],
    ['PDF 壓到 2MB', '壓縮 PDF'],
    ['PDF 指定大小', '壓縮 PDF'],
    ['PDF 上傳限制', '壓縮 PDF'],
    ['照片拍歪', '照片轉正'],
    ['圖片轉任意角度', '照片轉正'],
    ['水平線歪了', '照片轉正'],
    ['straighten', '照片轉正'],
    ['旋轉照片', '裁切與旋轉圖片'],
    ['圖片轉90度', '裁切與旋轉圖片'],
    ['證件照', '製作證件照'],
    ['大頭照換白底', '製作證件照'],
    ['護照照片', '製作證件照'],
    ['合約簽名', '在 PDF 上簽名'],
    ['PDF頁碼', 'PDF 加頁碼'],
    ['PDF 浮水印', 'PDF 加浮水印'],
    ['身分證影本', 'PDF 加浮水印'],
    ['橫式改直式', '裁切影片畫面'],
    ['影片裁切', '裁切影片畫面'],
    ['影片浮水印', '影片加文字或商標'],
    ['影片加標題', '影片加文字或商標'],
    ['照片轉影片', '照片做成影片'],
    ['去人聲', '去人聲做伴奏'],
    ['卡拉ok', '去人聲做伴奏'],
    ['做伴奏', '去人聲做伴奏'],
    ['karaoke', '去人聲做伴奏'],
    ['mp3轉mp4', '音訊轉影片'],
    ['音樂轉影片', '音訊轉影片'],
    ['音檔做成影片', '音訊轉影片'],
    ['錄音轉影片', '音訊轉影片'],
    ['歌曲加圖片', '音訊轉影片'],
    ['聲波影片', '製作聲波影片'],
    ['音樂視覺化', '製作聲波影片'],
    ['audiogram', '製作聲波影片'],
    ['圖片轉影片', '照片做成影片'],
    ['幻燈片', '照片做成影片'],
    ['照片配音樂', '照片做成影片'],
    ['字幕', '影片上字幕'],
    ['srt', '影片上字幕'],
    ['影片加字幕', '影片上字幕'],
    ['背景音樂', '影片換配樂'],
    ['影片模糊背景', '影片補成直式或方形'],
    ['直式影片加模糊背景', '影片補成直式或方形'],
    ['影片加黑邊', '影片補成直式或方形'],
    ['影片淡入淡出', '影片淡入淡出'],
    ['影片結尾變黑', '影片淡入淡出'],
    ['影片淡出', '影片淡入淡出'],
    ['音樂淡出', '剪輯音訊'],
    ['統一音量', '統一音量'],
    ['影片統一音量', '影片統一音量'],
    ['影片並排', '影片並排'],
    ['兩部影片同時播放', '影片並排'],
    ['分割畫面', '影片並排'],
    ['影片前後對照', '影片並排'],
    ['子母畫面', '子母畫面'],
    ['畫中畫', '子母畫面'],
    ['反應影片', '子母畫面'],
    ['picture in picture', '子母畫面'],
    ['影片音量忽大忽小', '影片統一音量'],
    ['響度', '統一音量'],
    ['音量忽大忽小', '統一音量'],
    ['normalize audio', '統一音量'],
    ['錄音聲音太小', '剪輯音訊'],
    ['音訊批次轉檔', '批次轉換音訊'],
    ['fade out video', '影片淡入淡出'],
    ['影片轉直式', '影片補成直式或方形'],
    ['影片加音樂', '影片換配樂'],
    ['pdf填表', '在 PDF 上填寫文字'],
    ['申請書', '在 PDF 上填寫文字'],
    ['pdf遮個資', 'PDF 塗黑個資'],
    ['重新命名', '批次改檔名'],
    ['照片批次改名', '批次改檔名'],
    ['檔案加編號', '批次改檔名'],
    ['rename photos', '批次改檔名'],
    ['依日期改檔名', '照片依拍攝日期改名'],
    ['整理照片', '照片依拍攝日期改名'],
    ['pdf 攤平', 'PDF 固定表單與註解'],
    ['flatten pdf', 'PDF 固定表單與註解'],
    ['pdf 表單鎖定', 'PDF 固定表單與註解'],
    ['刪除pdf註解', '移除 PDF 註解'],
    ['pdf 移除螢光筆', '移除 PDF 註解'],
    ['pdf 作者', '查看與清除 PDF 資訊'],
    ['pdf 改標題', '查看與清除 PDF 資訊'],
    ['pdf metadata', '查看與清除 PDF 資訊'],
    ['清除 pdf 資訊', '查看與清除 PDF 資訊'],
    ['pdf打碼', 'PDF 塗黑個資'],
    ['照片太暗', '圖片調色'],
    ['黑白照片', '圖片調色'],
    ['濾鏡', '圖片調色'],
    ['影片太暗', '影片調色'],
    ['影片黑白', '影片調色'],
    ['影片濾鏡', '影片調色'],
    ['影片調亮', '影片調色'],
    ['圖片加字', '圖片加文字'],
    ['梗圖', '圖片加文字'],
    ['圖片畫箭頭', '截圖標註'],
    ['pdf螢光筆', 'PDF 畫重點'],
    ['pdf畫重點', 'PDF 畫重點'],
    ['pdf畫線', 'PDF 畫重點'],
    ['pdf刪除線', 'PDF 畫重點'],
    ['pdf手寫筆記', 'PDF 手寫與標註'],
    ['pdf標註', 'PDF 手寫與標註'],
    ['pdf批改', 'PDF 手寫與標註'],
    ['pdf畫圖', 'PDF 手寫與標註'],
    ['pdf簽名', '在 PDF 上簽名'],
    ['gif轉mp4', 'GIF 轉影片'],
    ['mp4轉gif', '影片轉 GIF'],
    ['動圖轉影片', 'GIF 轉影片'],
    ['gif裁切', '裁切 GIF'],
    ['gif剪頭尾', '剪短 GIF'],
    ['gif旋轉', 'GIF 旋轉與翻轉'],
    ['動圖轉正', 'GIF 旋轉與翻轉'],
    ['gif剪輯', '剪短 GIF'],
    ['gif 太長', '剪短 GIF'],
    ['gif倒轉', 'GIF 變速與倒轉'],
    ['gif打碼', 'GIF 打碼'],
    ['動圖馬賽克', 'GIF 打碼'],
    ['gif 遮臉', 'GIF 打碼'],
    ['gif加文字', 'GIF 加文字'],
    ['動圖加字', 'GIF 加文字'],
    ['gif 上字', 'GIF 加文字'],
    ['gif字幕', 'GIF 逐句字幕'],
    ['動圖加字幕', 'GIF 逐句字幕'],
    ['gif srt', 'GIF 逐句字幕'],
    ['字幕檔', '影片上字幕'],
    ['jfif轉jpg', '圖片轉檔'],
    ['臉書封面', '調整圖片尺寸'],
    ['圖片直式變橫式', '圖片補成正方形'],
    ['比較兩張圖', '拼貼與並排'],
    ['檔案資訊', '看照片的拍攝資訊'],
    ['影片30fps', '壓縮影片'],
    ['影片改fps', '壓縮影片'],
    ['影片拆幀', '擷取影片畫面'],
    ['影片去音', '影片靜音'],
    ['影片換聲音', '影片換配樂'],
    ['旁白', '影片換配樂'],
    ['定格動畫', '圖片合成 GIF'],
    ['gif壓到1mb', '壓縮 GIF'],
    ['pdf壓到1mb', '壓縮 PDF'],
    ['pdf流水號', 'PDF 加頁碼'],
    ['avif轉jpg', '圖片轉檔'],
    ['gif 浮水印', 'GIF 加文字'],
    ['影片倒放', '影片倒轉'],
    ['倒轉影片', '影片倒轉'],
    ['影片循環', '影片重複播放'],
    ['loop video', '影片重複播放'],
    ['gif加速', 'GIF 變速與倒轉'],
    ['錄音加速', '音訊變速'],
    ['倍速', '音訊變速'],
    ['影片靜音', '影片靜音'],
    ['音檔去靜音', '自動剪掉停頓'],
    ['錄音去空白片段', '自動剪掉停頓'],
    ['影片去靜音片段', '影片自動剪掉停頓'],
    ['影片剪掉停頓', '影片自動剪掉停頓'],
    ['remove silence', '影片自動剪掉停頓'],
    ['影片去聲音', '影片靜音'],
    ['取出影片聲音', '取出影片的聲音'],
    ['GPS', '清除照片隱私資訊'],
    ['照片太大', '壓縮圖片'],
    ['png 壓縮', '壓縮 PNG'],
    ['png太大', '壓縮 PNG'],
    ['移除路人', '移除雜物與修圖'],
    ['長截圖', '截圖接成長圖'],
    ['九宮格', '圖片切九宮格'],
    ['圖片分割', '圖片切九宮格'],
    ['長圖切割', '長圖切成多張'],
    ['長截圖分割', '長圖切成多張'],
    ['對話截圖合併', '截圖接成長圖'],
    ['前後對照', '拼貼與並排'],
    ['logo', '圖片加浮水印'],
    ['鈴聲', '做手機鈴聲'],
    ['合併錄音', '合併音訊'],
    ['壓縮音檔', '壓縮音訊'],
    ['mp3壓縮', '壓縮音訊'],
    ['mp3轉wav', '音訊轉檔'],
    ['合併mp3', '合併音訊'],
    ['音樂接起來', '合併音訊'],
    ['favicon', '產生網站圖示'],
    ['圖片合併', '拼貼與並排'],
    ['影片加圖片', '影片加文字或商標'],
    ['影片加聲音', '影片換配樂'],
    ['換背景音樂', '影片換配樂'],
    ['剪音樂', '剪輯音訊'],
    ['音樂倒轉', '剪輯音訊'],
    ['手機鈴聲', '做手機鈴聲'],
    ['iphone鈴聲', '做手機鈴聲'],
    ['m4r', '做手機鈴聲'],
    ['改歌名', '修改歌曲資訊與封面'],
    ['mp3 封面', '修改歌曲資訊與封面'],
    ['id3', '修改歌曲資訊與封面'],
    ['mp3tag', '修改歌曲資訊與封面'],
    ['專輯封面', '修改歌曲資訊與封面'],
    ['歌名亂碼', '修正歌名亂碼'],
    ['mp3亂碼', '修正歌名亂碼'],
    ['歌曲資訊', '修改歌曲資訊與封面'],
    ['來電鈴聲', '做手機鈴聲'],
    ['剪歌', '剪輯音訊'],
    ['1080轉720', '壓縮影片'],
    ['影片壓到25MB', '壓縮影片'],
    ['圖片壓到200kb', '壓縮圖片'],
    ['line影片', '壓縮影片'],
    ['gif調速', 'GIF 變速與倒轉'],
    ['gif拆成圖片', 'GIF 拆成圖片'],
    ['縮時攝影', '縮時影片'],
    ['pdf一張放兩頁', 'PDF 多頁合一'],
    ['pdf裁切', 'PDF 裁白邊'],
    ['取出pdf圖片', '取出 PDF 裡的圖片'],
    ['照片變正方形不裁切', '圖片補成正方形'],
    ['圖片加模糊背景', '圖片補成正方形'],
    ['ig貼文不裁切', '圖片補成正方形'],
    ['圖片補白', '圖片補成正方形'],
    ['照片加日期', '照片加上拍攝日期'],
    ['看照片拍攝時間', '看照片的拍攝資訊'],
    ['照片在哪裡拍的', '看照片的拍攝資訊'],
    ['查看照片資訊', '看照片的拍攝資訊'],
    ['圖片幾dpi', '看照片的拍攝資訊'],
    ['查看exif', '看照片的拍攝資訊'],
    ['影片資訊', '看影片、GIF 與音訊規格'],
    ['影片幾fps', '看影片、GIF 與音訊規格'],
    ['影片編碼', '看影片、GIF 與音訊規格'],
    ['影片位元率', '看影片、GIF 與音訊規格'],
    ['音訊取樣率', '看影片、GIF 與音訊規格'],
    ['mediainfo', '看影片、GIF 與音訊規格'],
    ['照片加時間', '照片加上拍攝日期'],
    ['照片加時間戳記', '照片加上拍攝日期'],
    ['圖片印日期', '照片加上拍攝日期'],
    ['工地照片日期', '照片加上拍攝日期'],
    ['照片補成4:5', '圖片補成正方形'],
    ['pdf改a4', 'PDF 統一紙張大小'],
    ['pdf頁面大小', 'PDF 統一紙張大小'],
    ['pdf統一尺寸', 'PDF 統一紙張大小'],
    ['b4轉a4', 'PDF 統一紙張大小'],
    ['pdf空白頁', 'PDF 插入空白頁'],
    ['插入白紙', 'PDF 插入空白頁'],
    ['pdf擷取照片', '取出 PDF 裡的圖片'],
    ['extract images from pdf', '取出 PDF 裡的圖片'],
    ['pdf 去白邊', 'PDF 裁白邊'],
    ['crop pdf', 'PDF 裁白邊'],
    ['pdf留白太多', 'PDF 裁白邊'],
    ['pdf 4合1', 'PDF 多頁合一'],
    ['多頁合一', 'PDF 多頁合一'],
    ['pdf小冊子', 'PDF 做成小冊子'],
    ['mts轉mp4', '影片轉檔'],
    ['ts檔打不開', '影片轉檔'],
    ['影片轉場', '影片加轉場'],
    ['轉場', '影片加轉場'],
    ['轉場特效', '影片加轉場'],
    ['影片轉場特效', '影片加轉場'],
    ['影片疊化', '影片加轉場'],
    ['pdf長圖', 'PDF 轉長圖'],
    ['pdf轉長圖', 'PDF 轉長圖'],
    ['pdf接成一張', 'PDF 轉長圖'],
    ['pdf轉成一張圖', 'PDF 轉長圖'],
    ['pdf黑白', 'PDF 轉灰階'],
    ['pdf 轉黑白列印', 'PDF 轉灰階'],
    ['彩色pdf變黑白', 'PDF 轉灰階'],
    ['grayscale pdf', 'PDF 轉灰階'],
    ['合併pdf', '合併 PDF'],
    ['timelapse', '縮時影片'],
    ['影片快轉', '剪影片與變速'],
    ['影片加速', '剪影片與變速'],
    ['gif轉webp', 'GIF 轉 WebP'],
    ['動圖轉webp', 'GIF 轉 WebP'],
    ['gif轉apng', 'GIF 轉 APNG'],
    ['webp轉gif', 'WebP 轉 GIF'],
    ['apng轉gif', 'WebP 轉 GIF'],
    ['會動的webp轉gif', 'WebP 轉 GIF'],
    ['webp轉動圖', 'WebP 轉 GIF'],
    ['動態png', 'GIF 轉 APNG'],
    ['webp轉png', '圖片轉檔'],
    ['webp轉jpg', '圖片轉檔'],
    ['png轉webp', '圖片轉檔'],
    ['無損webp', '圖片轉檔'],
    ['webp 無損', '圖片轉檔'],
    ['lossless webp', '圖片轉檔'],
    ['gif轉jpg', 'GIF 拆成圖片'],
    ['拆解動圖', 'GIF 拆成圖片'],
    ['gif每一格', 'GIF 拆成圖片'],
    ['圖片轉gif', '圖片合成 GIF'],
    ['合併gif', '合併 GIF'],
    ['gif接起來', '合併 GIF'],
    ['gif循環', 'GIF 重播次數'],
    ['gif只播一次', 'GIF 重播次數'],
    ['gif無限循環', 'GIF 重播次數'],
    ['gif重複播放', 'GIF 重播次數'],
    ['動圖不要重播', 'GIF 重播次數'],
    ['loop gif', 'GIF 重播次數'],
    ['動圖拼接', '合併 GIF'],
    ['merge gif', '合併 GIF'],
    ['照片做成gif', '圖片合成 GIF'],
    ['pdf加圖片', 'PDF 加浮水印'],
    ['pdf橫直', '旋轉與排序 PDF 頁面'],
    ['頭貼', '裁切與旋轉圖片'],
    ['圖片銳利化', '加強照片銳利度'],
    ['照片銳化', '加強照片銳利度'],
    ['色溫', '圖片調色'],
    ['負片', '圖片調色'],
    ['暗角', '圖片調色'],
    ['復古濾鏡', '圖片調色'],
    ['影片色溫', '影片調色'],
    ['影片怎麼剪', '剪影片與變速'],
    ['如何合併 PDF', '合併 PDF'],
    ['pdf 加密', 'PDF 加密碼'],
    ['幫 PDF 設密碼', 'PDF 加密碼'],
    ['上鎖', 'PDF 加密碼'],
    ['encrypt pdf', 'PDF 加密碼'],
    ['pdf 解鎖', 'PDF 解除密碼'],
    ['移除 pdf 密碼', 'PDF 解除密碼'],
    ['帳單 pdf 取消密碼', 'PDF 解除密碼'],
    ['unlock pdf', 'PDF 解除密碼'],
    ['解密', 'PDF 解除密碼'],
    ['剪掉中間', '剪掉影片中間'],
    ['影片刪除片段', '剪掉影片中間'],
    ['錄音剪掉中間', '剪輯音訊'],
    ['影片去片頭', '剪影片與變速'],
    ['掃描文件', '拍照轉掃描檔'],
    ['照片去陰影', '拍照轉掃描檔'],
    ['圓角', '圖片加圓角'],
    ['照片圓角', '圖片加圓角'],
    ['圓形頭像', '裁成圓形'],
    ['圖片裁成圓形', '裁成圓形'],
    ['相框', '圖片加邊框'],
    ['照片加白邊', '圖片加邊框'],
    ['圖片外框', '圖片加邊框'],
    ['圖片加陰影', '圖片加背景與陰影'],
    ['截圖美化', '圖片加背景與陰影'],
    ['document scanner', '拍照轉掃描檔'],
    ['影片打碼', '影片打碼'],
    ['影片遮車牌', '影片打碼'],
    ['影片臉部模糊', '影片打碼'],
    ['blur video', '影片打碼'],
    ['打碼', '圖片打碼'],
    ['去雜音', '去除雜音'],
    ['錄音降噪', '去除雜音'],
    ['冷氣聲', '去除雜音'],
    ['消除風扇聲', '去除雜音'],
    ['影片去雜音', '影片去除雜音'],
    ['影片降噪', '影片去除雜音'],
    ['升key', '音訊升降 key'],
    ['歌曲降 key', '音訊升降 key'],
    ['變聲', '音訊升降 key'],
    ['單聲道', '單聲道與左右聲道'],
    ['pdf轉文字', 'PDF 轉文字'],
    ['pdf轉txt', 'PDF 轉文字'],
    ['複製pdf文字', 'PDF 轉文字'],
    ['擷取文字', 'PDF 轉文字'],
    ['pdf to text', 'PDF 轉文字'],
    ['pdf加文字', '在 PDF 上填寫文字'],
    ['只有一邊有聲音', '單聲道與左右聲道'],
    ['錄音只有左邊有聲音', '單聲道與左右聲道'],
    ['影片只有一邊有聲音', '影片左右聲道'],
  ])('puts the right feature first for %j', (query, expected) => expect(first(query)).toBe(expected));

  it.each([
    ['影片自動追蹤打碼', '不會自動跟著移動', ['影片打碼']],
    ['pdf轉word', '不能和 Word', []],
    ['圖片轉文字', '變成文字', []],
    ['mp3轉文字', '變成文字', []],
    ['擷取圖片文字', '變成文字', []],
    ['pdf ocr', '不能辨識圖片', ['PDF 轉文字']],
    ['掃描pdf轉文字', '不能辨識圖片', ['PDF 轉文字']],
    ['去回音', '不能去除回音', ['去除雜音']],
    ['heic轉jpg', 'HEIC 照片只能看拍攝資訊', ['看照片的拍攝資訊']],
    ['圖片轉svg', '不能把圖片變成 SVG', []],
    ['有聲貼圖', '有聲貼圖', ['製作會動的 LINE 貼圖', '製作 LINE 貼圖']],
    ['影片換背景', '目前沒有這個功能', []],
    ['avi轉mp4', '打不開 AVI', ['影片轉檔']],
    ['影片轉wmv', '也不能轉成這些格式', ['影片轉檔']],
    ['youtube轉mp3', '不能下載網路上的影片', []],
    ['下載ig影片', '不能下載網路上的影片', []],
    ['影片畫質提升', '不能提高影片的解析度', ['影片調色']],
    ['圖片去模糊', '救不回失焦或晃動的照片', ['加強照片銳利度']],
    ['影片轉webp', '影片不能直接轉成會動的 WebP', ['影片轉 GIF', 'GIF 轉 WebP']],
    ['webp轉mp4', '要先轉成 GIF', ['WebP 轉 GIF', 'GIF 轉影片']],
    ['剪會動的webp', '剪輯與壓縮動圖只收 GIF', ['WebP 轉 GIF']],
    ['mov轉webp', '影片不能直接轉成會動的 WebP', ['影片轉 GIF', 'GIF 轉 WebP']],
    ['gif加聲音', 'GIF 沒有聲音', ['GIF 轉影片', '影片換配樂']],
    ['iphone照片轉jpg', 'HEIC 照片只能看拍攝資訊', ['看照片的拍攝資訊']],
    ['raw轉jpg', '打不開 TIFF、PSD 與相機的 RAW 檔', ['圖片轉檔']],
    ['tiff轉jpg', '打不開 TIFF、PSD 與相機的 RAW 檔', ['圖片轉檔']],
    ['圖片降噪', '不能去除照片的噪點', []],
    ['磨皮', '不能美肌', ['移除雜物與修圖', '圖片調色']],
    ['人聲分離', '不能單獨取出人聲', ['去人聲做伴奏']],
    ['去背景音樂', '不能把說話和背景音樂分開', ['去除雜音']],
    ['pdf修復', '不能修復打不開的 PDF', []],
    ['svg轉pdf', '可以先轉成 PNG', ['圖片轉檔', '圖片轉 PDF']],
    ['解壓縮', '不能打開或製作 ZIP', []],
    ['文字轉語音', '不能把文字唸成聲音', []],
    ['影片背景模糊', '不能只把人物後面的背景變模糊', ['影片補成直式或方形']],
  ])('says that %j cannot be done and offers what can', (query, message, instead) => {
    expect(note(query)).toContain(message);
    expect(find(query)).toEqual(instead);
  });

  it('never offers another kind of file when the wanted kind is known', () => {
    expect(note('影片做成海報')).toBe('找不到「影片做成海報」，以下是和影片有關的功能');
    expect(find('影片做成海報')).toEqual(expect.arrayContaining(['壓縮影片', '合併影片', '影片轉 GIF']));
    expect(find('影片做成海報')).not.toContain('壓縮圖片');
    expect(note('pdf做成海報')).toBe('找不到「pdf做成海報」，以下是和 PDF 有關的功能');
    expect(find('影片轉pdf')).toEqual([]);
  });

  it('has no note when something suitable is found', () => {
    for (const query of ['', '去背', '影片剪輯', '縮小圖片', '合併錄音']) expect(note(query)).toBeUndefined();
  });

  it('offers both meanings of an unclear phrase', () => {
    expect(find('縮小圖片')).toEqual(expect.arrayContaining(['壓縮圖片', '調整圖片尺寸']));
  });

  it('keeps fuzzy results short and gives none for unrelated words', () => {
    expect(find('照片去背景').length).toBeLessThanOrEqual(4);
    expect(find('不存在的工具')).toEqual([]);
    expect(find('試算表')).toEqual([]);
    expect(find('xyz')).toEqual([]);
    expect(note('xyz')).toBe('找不到符合的功能，換個說法試試');
  });
});

describe('FEATURE_GAPS', () => {
  const titles = FEATURES.map(({ title }) => title);

  it('points only to features that exist', () => {
    for (const { instead } of FEATURE_GAPS) expect(titles).toEqual(expect.arrayContaining([...instead]));
  });

  it('does not deny what a feature says it can do', () => {
    for (const { title, desc, keywords } of FEATURES) {
      for (const phrase of [title, desc, ...keywords.split(' ')]) {
        const text = phrase.toLowerCase().replace(/\s+/g, '');
        const gap = FEATURE_GAPS.find(({ match }) => match.test(text));
        expect(gap && !gap.instead.includes(title) && `${title}：${phrase} → ${gap.note}`).toBeFalsy();
      }
    }
  });
});

describe('featuresFor', () => {
  it('offers only what every chosen file can do', () => {
    expect(suggest('a.pdf')).toEqual(['合併 PDF', '壓縮 PDF', '在 PDF 上填寫文字', 'PDF 畫重點', 'PDF 手寫與標註', '在 PDF 上簽名', 'PDF 塗黑個資', 'PDF 加頁碼', 'PDF 加浮水印', 'PDF 固定表單與註解', '移除 PDF 註解', '查看與清除 PDF 資訊', 'PDF 加密碼', 'PDF 解除密碼', 'PDF 拆成多份', 'PDF 裁白邊', 'PDF 統一紙張大小', 'PDF 多頁合一', 'PDF 做成小冊子', 'PDF 轉灰階', '擷取 PDF 頁面', '刪除 PDF 頁面', '旋轉與排序 PDF 頁面', 'PDF 插入空白頁', 'PDF 轉圖片', 'PDF 轉長圖', 'PDF 轉文字', '取出 PDF 裡的圖片', '批次改檔名']);
    expect(suggest('a.gif')).toEqual(['圖片轉檔', '壓縮 GIF', 'GIF 轉影片', '裁切 GIF', 'GIF 旋轉與翻轉', '剪短 GIF', 'GIF 加文字', 'GIF 逐句字幕', 'GIF 打碼', 'GIF 變速與倒轉', 'GIF 重播次數', 'GIF 拆成圖片', 'GIF 轉 WebP', 'GIF 轉 APNG', '合併 GIF', '製作會動的 LINE 貼圖', '製作會動的 Telegram 或 WhatsApp 貼圖', '看影片、GIF 與音訊規格', '產生網站圖示', '批次改檔名']);
    expect(suggest('a.webp', 'b.JPG')).toContain('截圖接成長圖');
    expect(suggest('a.webp', 'b.jpg')).toContain('圖片轉 PDF');
    expect(suggest('a.mp3', 'b.m4a')).toContain('合併音訊');
    expect(suggest('a.jpg', 'b.pdf')).toEqual(['合併 PDF', '批次改檔名']);
    expect(suggest('a.mp3', 'b.pdf')).toEqual(['批次改檔名']);
    for (const extension of FEATURE_ACCEPT.split(',').filter((each) => each.startsWith('.'))) expect([extension, suggest(`a${extension}`)]).toEqual([extension, expect.arrayContaining(['批次改檔名'])]);
  });

  it('leaves out features that take one file at a time when there are several', () => {
    expect(suggest('a.pdf', 'b.pdf')).toEqual(['合併 PDF', 'PDF 解除密碼', '旋轉與排序 PDF 頁面', 'PDF 插入空白頁', '批次改檔名']);
    expect(suggest('a.mts', 'b.ts')).toEqual(suggest('a.mp4', 'b.mov'));
    expect(suggest('a.mp4', 'b.mov')).toEqual(['批次處理影片', '合併影片', '影片加轉場', '影片並排', '子母畫面', '影片統一音量', '製作會動的 LINE 貼圖', '製作會動的 Telegram 或 WhatsApp 貼圖', '看影片、GIF 與音訊規格', '批次改檔名', '照片依拍攝日期改名']);
    expect(suggest('a.mp3', 'b.m4a')).toEqual(['批次轉換音訊', '音訊轉 MP3', '統一音量', '合併音訊', '修改歌曲資訊與封面', '修正歌名亂碼', '看影片、GIF 與音訊規格', '批次改檔名']);
    expect(suggest('a.jpg', 'b.jpg')).toEqual(expect.arrayContaining(['壓縮圖片', '圖片加浮水印', '拼貼與並排', '照片做成影片', '圖片合成 GIF', '圖片轉 PDF', '拍照轉掃描檔']));
    expect(suggest('a.jpg', 'b.jpg')).not.toContain('圖片去背');
  });
});
