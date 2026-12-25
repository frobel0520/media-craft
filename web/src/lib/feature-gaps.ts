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
  { match: /(解鎖|解密|解除|移除|去除|取消|破解|忘記).*(密碼|加密|保護)|(pdf.*(解鎖|解密)|(解鎖|解密).*pdf|unlock)/, note: '不能解除 PDF 的密碼。', instead: [] },
  { match: both(`(${IMAGE}|${VIDEO}|${AUDIO}|壓縮檔|zip|資料夾)`, '(加密|密碼|上鎖|password|encrypt)'), note: '只有 PDF 能加密碼。圖片可以先轉成 PDF，再加上密碼。', instead: ['圖片轉 PDF', 'PDF 加密碼'] },
  { match: /(禁止|防止|不能|不讓|限制|防)(人)?(列印|複製|下載)/, note: '不能限制列印或複製。加上密碼後，不知道密碼的人打不開檔案。', instead: ['PDF 加密碼', 'PDF 加浮水印'] },
  { match: /(禁止|防止|不能|不讓|限制|防)(人)?(編輯|修改|更改|竄改)/, note: '不能鎖住整份 PDF。填好的欄位與註解可以固定在頁面上，也可以加上密碼，不知道密碼的人打不開。', instead: ['PDF 固定表單與註解', 'PDF 加密碼'] },
  // password 裡面也有 word，document 裡面也有 doc。
  { match: /(^|[^s]|ms)word|docx?(?!u)|excel|xlsx?|試算表|power?point|pptx?|簡報/, note: '不能和 Word、Excel、PowerPoint 互轉。要轉成 PDF，可以在原本的軟體裡另存成 PDF。', instead: [] },
  { match: /ocr|文字辨識|辨識文字|轉(成)?(純)?文字|轉txt|擷取文字|取出文字|複製.*文字/, note: '不能把圖片、文件或聲音變成文字。', instead: [] },
  { match: /逐字稿|自動.*字幕|語音辨識|聽打/, note: '不能自動聽出內容。有字幕檔，或自己逐句輸入，就能放到影片上。', instead: ['影片上字幕'] },
  { match: both('pdf', '(修復|損壞|打不開)'), note: '不能修復打不開的 PDF。', instead: [] },
  { match: /epub|(轉|變)(成)?電子書|mobi|azw/, note: '不能打開或製作電子書檔。', instead: [] },
  { match: /svg(轉(成)?|存成|變(成)?)pdf/, note: '不能直接把 SVG 轉成 PDF，可以先轉成 PNG，再做成 PDF。', instead: ['圖片轉檔', '圖片轉 PDF'] },
  { match: both('pdf', '(灰階|黑白|書籤|目錄|比較|比對|差異)'), note: '目前沒有這個功能。', instead: [] },

  // 影片
  { match: both(VIDEO, '(自動|追蹤|跟著|跟隨).*(打碼|馬賽克|遮)|(打碼|馬賽克|遮).*(自動|追蹤|跟著|跟隨)'), note: '打碼的方框不會自動跟著移動，可以在東西移動的時候換位置。', instead: ['影片打碼'] },
  { match: both(VIDEO, '背景(模糊|虛化|變)'), note: '不能只把人物後面的背景變模糊。換成直式或方形時，四周可以補上模糊的畫面。', instead: ['影片補成直式或方形'] },
  { match: both(VIDEO, '(穩定|防手震|晃動|畫面.*(降噪|雜訊)|(降噪|雜訊).*畫面|去背|(換|改)背景(?!音)|綠幕|並排|子母|分割畫面|特效|轉場)'), note: '目前沒有這個功能。', instead: [] },
  { match: both(VIDEO, '((提高|提升|增強|加強|改善).*(解析度|畫質)|(解析度|畫質).*(提高|提升|增強|加強|改善)|變清楚|變清晰|去模糊)'), note: '不能提高影片的解析度，也救不回失焦的畫面。', instead: ['影片調色'] },
  { match: /子母畫面|綠幕|防手震/, note: '目前沒有這個功能。', instead: [] },
  { match: /m3u8|(下載|抓|存).*(youtube|yt|影片|音樂|ig|臉書|網址)|(youtube|yt)(下載|轉)/, note: '只能處理已經在你裝置上的檔案，不能下載網路上的影片或音樂。', instead: [] },
  { match: /(?<![a-z])avi(?![a-z])|wmv|flv|rmvb|vob|mpeg2/, note: '瀏覽器打不開 AVI、WMV、FLV 這類舊格式，也不能轉成這些格式。可以處理 MP4、MOV、WebM 與 MKV。', instead: ['影片轉檔'] },
  { match: /螢幕(錄影|錄製)|錄(螢幕|畫面)|錄影$|screenrecord/, note: '不能錄製螢幕，手機和電腦通常有內建的功能。', instead: [] },

  // GIF
  { match: /(gif|動圖).*(聲音|音樂|配樂)/, note: 'GIF 沒有聲音。先轉成影片，再加上配樂。', instead: ['GIF 轉影片', '影片換配樂'] },
  { match: /apng|(gif|動圖).*webp|webp.*(gif|動圖|動畫)|(動態|動畫|會動).*webp/, note: '不能讀取或製作會動的 WebP 與 APNG。GIF 可以轉成影片，檔案更小。', instead: ['GIF 轉影片'] },

  // 音訊
  { match: /(音訊|音檔|音樂|錄音|mp3|wav)(轉|做|變)(成)?(影片|mp4)/, note: '影片要有畫面，可以選幾張照片再配上這段聲音。', instead: ['照片做成影片'] },
  { match: both(VIDEO, '(轉(成)?|存成|輸出|變成?)mp3'), note: '不能輸出 MP3，可以把聲音存成 M4A，手機和電腦都能播。', instead: ['取出影片的聲音'] },
  { match: /(轉(成)?|存成|輸出|變成?)mp3|tomp3/, note: '不能輸出 MP3，可以改存 M4A，手機和電腦都能播。', instead: ['音訊轉檔'] },
  { match: new RegExp(`噪點|${both(IMAGE, '(降噪|雜訊)').source}`), note: '不能去除照片的噪點。', instead: [] },
  { match: /回音|殘響/, note: '不能去除回音。風扇、冷氣這類一直都在的聲音可以去除。', instead: ['去除雜音'] },
  { match: /去人聲|去除人聲|人聲分離|(做|製作|取出|分離|留下|只要|轉)(成)?伴奏|去背景音|卡拉ok|karaoke/, note: '不能分離人聲和伴奏。可以升降 key。', instead: ['音訊升降 key'] },

  // 圖片
  { match: /tiff?(轉|檔|$)|psd|photoshop|raw檔|raw轉|相機raw|cr[23]|\bnef\b|dng|illustrator/, note: '打不開 TIFF、PSD 與相機的 RAW 檔。可以先在原本的軟體另存成 JPEG 或 PNG。', instead: ['圖片轉檔'] },
  { match: /美顏|美肌|磨皮|換臉|換髮色|卡通化|轉動漫|素描/, note: '不能美肌、換臉或把照片變成畫。', instead: ['移除雜物與修圖', '圖片調色'] },
  { match: /heic|heif|iphone.*(照片|相片|圖片).*(轉|jpg)/, note: 'HEIC 照片只能看拍攝資訊，不能轉檔或編輯。在 iPhone 的「設定」→「相機」→「格式」選「最相容」，之後拍的照片就會是 JPEG。', instead: ['看照片的拍攝資訊'] },
  { match: /(去|除|移除|去除|消除|刪除)(掉)?浮水印|(去|除)水印/, note: '沒有專門去除浮水印的功能。自己的圖片可以用筆刷塗掉不要的文字。', instead: ['移除雜物與修圖'] },
  { match: /(動態|會動|動畫).*(表情貼|表情符號)|(有聲|隨你填|訊息|全螢幕|特效).*貼圖/, note: '不能做會動的表情貼、有聲貼圖或訊息貼圖。', instead: ['製作會動的 LINE 貼圖', '製作 LINE 表情貼'] },
  { match: /(提高|提升|增強|加強|放大|改善|修復).*(解析度|畫質)|(解析度|畫質).*(提高|提升|增強|加強|改善)|去模糊|(變|更|弄)清(晰|楚)|無損放大|清晰化|upscale/, note: '不能提高解析度，也救不回失焦或晃動的照片。只是不夠銳利的話，可以加強銳利度。', instead: ['加強照片銳利度'] },
  { match: /舊照片|老照片|修復|上色/, note: '不能修復或替舊照片上色，可以調整亮度、對比與飽和度。', instead: ['圖片調色', '移除雜物與修圖'] },
  { match: /(轉|變)(成)?(svg|向量)|向量化|vectorize/, note: '不能把圖片變成 SVG 向量圖。', instead: [] },
  { match: /(讀取|讀|掃描?|辨識|解碼|解析|scan|read|decode).*(qr(code)?|條碼|二維碼|barcode)|(qr(code)?|條碼|二維碼|barcode).*(讀取|掃描|辨識|解碼|解析|是什麼|scan|read|decode)/, note: '不能讀取 QR Code 或條碼，手機的相機通常可以直接掃。', instead: ['產生 QR Code'] },
  { match: /一維條碼|商品條碼|barcode|ean13|code128|^條碼$|(產生|做).*(?<!二維)條碼/, note: '不能產生商品用的一維條碼，只能產生 QR Code。', instead: ['產生 QR Code'] },

  // 其他檔案
  { match: /解壓縮|壓縮檔|^(zip|rar|7z)$/, note: '不能打開或製作 ZIP、RAR 壓縮檔。', instead: [] },
  { match: /文字轉(成)?(語音|聲音)|唸出來|朗讀|tts/, note: '不能把文字唸成聲音。', instead: [] },
];
