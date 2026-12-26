/** 常被搜尋、但目前做不到的事。先說清楚，再列出能做的替代方法；功能做好後要從這裡移除。 */
export interface FeatureGap {
  /** 比對的對象是沒有空白的小寫文字。 */
  match: RegExp;
  note: string;
  /** 可以改用的功能，寫功能的標題。 */
  instead: readonly string[];
}

const VIDEO = '(影片|視頻|短片|mp4|mov|video)';
const IMAGE = '(圖片|照片|相片|圖|jpg|png|image|photo)';
const AUDIO = '(音訊|音檔|音樂|錄音|聲音|歌|mp3|wav|audio)';
/** 兩個詞都出現，順序不拘。 */
const both = (a: string, b: string) => new RegExp(`${a}.*${b}|${b}.*${a}`);

export const FEATURE_GAPS: readonly FeatureGap[] = [
  // 文件
  { match: /(破解|忘記|忘了|不知道|不記得|猜|找回).*密碼|密碼.*(破解|忘記|忘了|不知道|不記得|找回)/, note: '不知道密碼就打不開，這裡也試不出來。知道密碼時，可以存成不用密碼的檔案。', instead: ['PDF 解除密碼'] },
  { match: both(`(${IMAGE}|${VIDEO}|${AUDIO}|壓縮檔|zip|資料夾)`, '(加密|密碼|上鎖|password|encrypt)'), note: '只有 PDF 能加密碼。圖片可以先轉成 PDF，再加上密碼。', instead: ['圖片轉 PDF', 'PDF 加密碼'] },
  { match: /(禁止|防止|不能|不讓|限制|防)(人)?(列印|複製|下載)/, note: '不能只限制列印或複製。加上密碼後，不知道密碼的人打不開檔案。要解除別人設的限制，需要當初的密碼。', instead: ['PDF 加密碼', 'PDF 解除密碼', 'PDF 加浮水印'] },
  { match: /(禁止|防止|不能|不讓|限制|防)(人)?(編輯|修改|更改|竄改)/, note: '不能鎖住整份 PDF。填好的欄位與註解可以固定在頁面上，也可以加上密碼，不知道密碼的人打不開。要解除別人設的限制，需要當初的密碼。', instead: ['PDF 固定表單與註解', 'PDF 加密碼', 'PDF 解除密碼'] },
  // password 裡面也有 word，document 裡面也有 doc。
  { match: /(圖|照片|相片|截圖|jpg|png|掃描).*(excel|xlsx?|試算表|表格)/, note: '不能辨識圖片或掃描檔裡的表格。PDF 裡的文字表格可以轉成 Excel。', instead: ['PDF 轉 Excel'] },
  { match: /(excel|xlsx?|csv|試算表)(檔案?)?(轉|存|變|to|2)/, note: '不能讀取 Excel 檔案。要轉成 PDF，可以在 Excel 裡另存成 PDF。', instead: [] },
  { match: /(圖|照片|相片|截圖|jpg|png|掃描).*(word|docx?)/, note: '不能辨識圖片或掃描檔裡的字。PDF 裡的字如果可以選取，就能轉成 Word。', instead: ['PDF 轉 Word'] },
  { match: /((^|[^s]|ms)word|docx?(?!u))(檔案?|文件)?(轉|存|變|to|2)/, note: '不能讀取 Word 檔案。要轉成 PDF，可以在 Word 裡另存成 PDF。', instead: [] },
  { match: /power?point|pptx?|簡報/, note: '不能和 PowerPoint 互轉。要轉成 PDF，可以在 PowerPoint 裡另存成 PDF。', instead: [] },
  { match: /ocr|文字辨識|辨識(文字|圖片|掃描)|(掃描|圖片).*pdf.*(文字|txt)|pdf.*(掃描|圖片).*(文字|txt)/, note: '不能辨識圖片或掃描檔裡的字。PDF 裡的字如果可以選取，就能取出來。', instead: ['PDF 轉文字'] },
  { match: /^(?!.*pdf)(.*(圖|照片|相片|音|影片|錄音|jpg|png|mp[34]|word).*(轉(成)?(純)?文字|轉txt|(擷取|提取|取出|複製).*文字)|(擷取|提取|取出|複製).*(圖|照片|相片).*文字)/, note: '不能把圖片或聲音變成文字。', instead: [] },
  { match: /逐字稿|自動.*字幕|語音辨識|聽打/, note: '不能自動聽出內容。有字幕檔，或自己逐句輸入，就能放到影片上。', instead: ['影片上字幕'] },
  { match: /下載.*字幕|字幕.*下載/, note: '不能從網站下載字幕。影片檔裡面有字幕時，可以取出來。', instead: ['取出影片的字幕', '字幕檔轉檔'] },
  { match: /(去除|移除|刪除|去掉|消除|拿掉)(影片)?(裡)?(的)?字幕|去字幕|字幕(去除|移除|消除)/, note: '不能去掉印在畫面上的字幕。可以裁掉那一塊，或蓋住它。', instead: ['裁切影片畫面', '影片打碼'] },
  { match: both('pdf', '(修改|更改|改|編輯)(pdf)?(原本的|裡的|裡面的|內文)?(文字|字|內容)'), note: '不能直接改 PDF 裡原本的字。可以轉成 Word 再改，或把舊的字移除，再填上新的。', instead: ['PDF 轉 Word', 'PDF 塗黑個資', '在 PDF 上填寫文字'] },
  { match: both('pdf', '(修復|損壞|打不開)'), note: '不能修復打不開的 PDF。', instead: [] },
  { match: /epub|(轉|變)(成)?電子書|mobi|azw/, note: '不能打開或製作電子書檔。', instead: [] },
  { match: /svg(轉(成)?|存成|變(成)?)pdf/, note: '不能直接把 SVG 轉成 PDF，可以先轉成 PNG，再做成 PDF。', instead: ['圖片轉檔', '圖片轉 PDF'] },
  { match: both('pdf', '(超連結|附件)'), note: '目前沒有這個功能。', instead: [] },

  // 影片
  { match: both(VIDEO, '(自動|ai).*(找|辨識|偵測|抓).*(臉|車牌|人)|(臉|車牌|人臉).*(自動)?(辨識|偵測)'), note: '不能自動找出臉或車牌，要自己框一次；框好之後可以自動跟著移動。', instead: ['影片打碼'] },
  { match: both(VIDEO, '背景(模糊|虛化|變)'), note: '不能只把人物後面的背景變模糊。換成直式或方形時，四周可以補上模糊的畫面。', instead: ['影片補成直式或方形'] },
  { match: both(VIDEO, '(去背|(換|改)背景(?!音))'), note: '要用綠幕或藍幕拍的影片才能去背、換背景，一般的背景還不行。', instead: ['影片綠幕去背'] },
  { match: both(VIDEO, '(穩定|防手震|晃動|畫面.*(降噪|雜訊)|(降噪|雜訊).*畫面|(?<!轉場)特效(?!轉場))'), note: '目前沒有這個功能。', instead: [] },
  { match: both(VIDEO, '((提高|提升|增強|加強|改善).*(解析度|畫質)|(解析度|畫質).*(提高|提升|增強|加強|改善)|變清楚|變清晰|去模糊)'), note: '不能提高影片的解析度，也救不回失焦的畫面。', instead: ['影片調色'] },
  { match: /防手震|補幀|(30|24|25)fps(轉|變)|進度條|計時器|倒數計時/, note: '目前沒有這個功能。', instead: [] },
  { match: /m3u8|(下載|抓|存).*(youtube|yt|影片|音樂|ig|臉書|網址)|(youtube|yt)(下載|轉)/, note: '只能處理已經在你裝置上的檔案，不能下載網路上的影片或音樂。', instead: [] },
  { match: /(?<![a-z])avi(?![a-z])|wmv|flv|rmvb|vob|mpeg2/, note: '瀏覽器打不開 AVI、WMV、FLV 這類舊格式，也不能轉成這些格式。可以處理 MP4、MOV、WebM、MKV、TS 與 MTS。', instead: ['影片轉檔'] },
  { match: /螢幕(錄影|錄製)|錄(螢幕|畫面)|錄影$|screenrecord/, note: '不能錄製螢幕，手機和電腦通常有內建的功能。', instead: [] },

  // GIF
  { match: /(gif|動圖).*(聲音|音樂|配樂)/, note: 'GIF 沒有聲音。先轉成影片，再加上配樂。', instead: ['GIF 轉影片', '影片換配樂'] },
  { match: /(影片|mp4|(?<![a-z])mov(?![a-z])).*(webp|apng)/, note: '影片不能直接轉成會動的 WebP 或 APNG。可以先做成 GIF，再轉一次。', instead: ['影片轉 GIF', 'GIF 轉 WebP'] },
  { match: /(webp|apng).*(影片|mp4|(?<![a-z])mov(?![a-z])|webm)/, note: '會動的 WebP 與 APNG 要先轉成 GIF，再轉成影片。', instead: ['WebP 轉 GIF', 'GIF 轉影片'] },
  { match: /(編輯|剪|裁|壓|加字|加文字|變速).*(動態|動畫|會動).*(webp|apng|png)/, note: '剪輯與壓縮動圖只收 GIF。先把 WebP 或 APNG 轉成 GIF 就可以了。', instead: ['WebP 轉 GIF'] },

  // 音訊
  { match: /(加|增加|加上|製造)(點)?(回音|殘響|混響)|(回音|殘響|混響)效果|midi|樂譜|bpm|節拍/, note: '目前沒有這個功能。', instead: [] },
  { match: /回音|殘響/, note: '不能去除回音。風扇、冷氣這類一直都在的聲音可以去除。', instead: ['去除雜音'] },
  { match: /amr|wma/, note: '瀏覽器打不開 AMR 與 WMA。可以處理 MP3、M4A、WAV、OGG、AAC 與 FLAC。', instead: ['音訊轉檔'] },
  { match: /人聲分離|(取出|分離|留下|只留|只要|提取|擷取|保留|單獨)人聲|清唱|a ?cappella|acapella/, note: '不能單獨取出人聲，只能把主唱變小聲，做成伴奏。', instead: ['去人聲做伴奏'] },
  { match: /(去|去除|去掉|消除|移除)背景(音|聲)/, note: '不能把說話和背景音樂分開。風扇、冷氣這類一直都在的聲音可以去除。', instead: ['去除雜音'] },

  // 圖片
  { match: /psd|photoshop|illustrator/, note: '打不開 PSD 與 AI 檔。可以先在原本的軟體另存成 JPEG、PNG 或 TIFF。', instead: ['圖片轉檔'] },
  { match: /lightroom|raw(檔|照片)?(顯影|沖洗|調整|調色|編輯|修圖)|(顯影|編輯|調整|修)(相機)?raw|camera ?raw/, note: '不能像 Lightroom 那樣調整 RAW 的原始資料。可以取出相機存好的照片，再調整顏色。', instead: ['相機 RAW 轉 JPG', '圖片調色'] },
  { match: /(重複|重覆|相似|類似|一樣)的?(照片|相片|圖片)/, note: '目前不能找出重複的照片。', instead: [] },
  { match: /(修改|更改|編輯|改|加上|加入|補上)(照片|圖片)?的?(gps|定位|座標|拍攝地點|地點|相機型號|相機)/, note: '不能修改照片裡的地點與相機，只能查看或清除。拍攝日期與 DPI 可以改。', instead: ['修改照片拍攝日期', '清除照片隱私資訊', '看照片的拍攝資訊'] },
  { match: /base64/, note: '目前沒有這個功能。', instead: [] },
  { match: /美顏|美肌|磨皮|換臉|換髮色|卡通化|轉動漫|轉卡通|動漫風/, note: '不能美肌、換臉或變成卡通。可以把照片變成素描，或自己修圖與調色。', instead: ['移除雜物與修圖', '圖片調色', '照片轉素描'] },
  { match: /heic|heif|iphone.*(照片|相片|圖片).*(轉|jpg)/, note: 'HEIC 照片只能看拍攝資訊，不能轉檔或編輯。在 iPhone 的「設定」→「相機」→「格式」選「最相容」，之後拍的照片就會是 JPEG。', instead: ['看照片的拍攝資訊'] },
  { match: /(去|除|移除|去除|消除|刪除)(掉)?浮水印|(去|除)水印/, note: '沒有專門去除浮水印的功能。自己的圖片可以用筆刷塗掉不要的文字。', instead: ['移除雜物與修圖'] },
  { match: /(有聲|隨你填|訊息|全螢幕|特效).*貼圖/, note: '不能做有聲貼圖或訊息貼圖。', instead: ['製作會動的 LINE 貼圖', '製作 LINE 貼圖'] },
  { match: /(提高|提升|增強|加強|放大|改善|修復).*(解析度|畫質)|(解析度|畫質).*(提高|提升|增強|加強|改善)|去模糊|(變|更|弄)清(晰|楚)|無損放大|清晰化|upscale/, note: '不能提高解析度，也救不回失焦或晃動的照片。只是不夠銳利的話，可以加強銳利度。', instead: ['加強照片銳利度'] },
  { match: /舊照片|老照片|修復|上色/, note: '不能修復或替舊照片上色，可以調整亮度、對比與飽和度。', instead: ['圖片調色', '移除雜物與修圖'] },
  { match: /(pdf|gif|影片|動畫|動圖).*(轉|變)(成)?(svg|向量)/, note: '只有圖片能轉成 SVG。PDF、影片或 GIF 可以先存成圖片，再轉成 SVG。', instead: ['圖片轉 SVG', 'PDF 轉圖片', '擷取影片畫面'] },

  // 其他檔案
  { match: /解壓縮|壓縮檔|壓縮資料夾|(壓縮|打包)(成)?(zip|rar|7z)|(zip|rar|7z)(壓縮|打開)|^(zip|rar|7z)$/, note: '不能打開或製作 ZIP、RAR 壓縮檔。', instead: [] },
  { match: /文字轉(成)?(語音|聲音)|唸出來|朗讀|tts/, note: '不能把文字唸成聲音。', instead: [] },
];
