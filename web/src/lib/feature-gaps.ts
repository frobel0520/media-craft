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
  { match: /(禁止|防止|不能|不讓|限制|防)(人)?(列印|複製|編輯|修改|下載)/, note: '不能限制列印、複製或修改。加上密碼後，不知道密碼的人打不開檔案。', instead: ['PDF 加密碼', 'PDF 加浮水印'] },
  // password 裡面也有 word。
  { match: /(^|[^s]|ms)word|docx?|excel|xlsx?|試算表|power?point|pptx?|簡報/, note: '不能和 Word、Excel、PowerPoint 互轉。要轉成 PDF，可以在原本的軟體裡另存成 PDF。', instead: [] },
  { match: /ocr|文字辨識|辨識文字|轉(成)?(純)?文字|轉txt|擷取文字|取出文字|複製.*文字/, note: '不能把圖片、文件或聲音變成文字。', instead: [] },
  { match: /逐字稿|自動.*字幕|語音辨識|聽打/, note: '不能自動聽出內容。有字幕檔，或自己逐句輸入，就能放到影片上。', instead: ['影片上字幕'] },
  { match: /掃描(成|器|app)|轉掃描|拉正|拉直|透視|梯形|歪斜校正|scanner/, note: '還不能把斜拍的文件拉正。', instead: ['裁切與旋轉圖片', '圖片調色', '圖片轉 PDF'] },
  { match: both('pdf', '(每頁|拆成多|分成多|分批|一頁一)'), note: '還不能一次拆成多份，可以一次留下需要的頁。', instead: ['擷取 PDF 頁面'] },
  { match: /多頁合一|(一頁|一張).*(兩|二|四|多)(面|頁)|n合1|小冊子|(二|兩|四)合一/, note: '不能把好幾頁排在同一張紙上。列印時，多數印表機的設定裡有「每張頁數」。', instead: [] },
  { match: both('pdf', '(裁切|裁邊|裁剪|白邊|crop)'), note: '不能裁切 PDF 的頁面。', instead: ['擷取 PDF 頁面', 'PDF 轉圖片'] },
  { match: both('pdf', '(螢光筆|註解|註記|畫線|標註|標記|畫重點|手寫筆記)'), note: '不能在 PDF 上畫螢光筆或加註解。', instead: ['在 PDF 上填寫文字'] },
  { match: both('pdf', '(灰階|黑白|書籤|目錄|比較|比對|差異)'), note: '目前沒有這個功能。', instead: [] },

  { match: /pdf.*(取出|擷取|抽出|匯出|提取).*(圖片|照片|圖檔)/, note: '不能單獨取出 PDF 裡的圖片，可以把整頁存成圖片。', instead: ['PDF 轉圖片'] },

  // 影片
  { match: both(VIDEO, '(打碼|馬賽克|遮|模糊|霧化|blur|mosaic)'), note: '還不能替影片打碼。畫面邊緣的可以裁掉，位置固定的可以放一張圖片蓋住。', instead: ['裁切影片畫面', '影片加文字或商標'] },
  { match: both(VIDEO, '(調色|調亮|變亮|太暗|亮度|對比|飽和|濾鏡|黑白)'), note: '不能調整影片的顏色或亮度。', instead: [] },
  { match: both(VIDEO, '(音量|大聲|小聲|調大|調小|太小)'), note: '還不能單獨調整影片的音量，加上配樂時才能調。', instead: ['影片換配樂', '影片靜音'] },
  { match: both(VIDEO, '(分割|切割|切段|分段|切成|拆成)'), note: '還不能一次切成好幾段，可以一次剪出一段。', instead: ['剪影片與變速'] },
  { match: both(VIDEO, '(穩定|防手震|晃動|降噪|雜訊|去背|綠幕|並排|子母|分割畫面|特效|淡入|淡出|轉場)'), note: '目前沒有這個功能。', instead: [] },
  { match: /子母畫面|綠幕|防手震/, note: '目前沒有這個功能。', instead: [] },
  { match: /縮時|timelapse/, note: '影片最快 2 倍速，還不能做成縮時影片。', instead: ['剪影片與變速'] },
  { match: both(VIDEO, '(批次|多部.*(壓縮|轉檔)|一次.*(壓縮|轉檔))'), note: '影片一次只能處理一部。', instead: ['壓縮影片', '影片轉檔'] },
  { match: /螢幕(錄影|錄製)|錄(螢幕|畫面)|錄影$|screenrecord/, note: '不能錄製螢幕，手機和電腦通常有內建的功能。', instead: [] },

  // GIF
  { match: both('(gif|動圖)', '(加文字|加字|上字|字幕|打字)'), note: '還不能直接在 GIF 上加文字。可以先轉成影片、加好文字，再轉回 GIF。', instead: ['GIF 轉影片', '影片加文字或商標', '影片轉 GIF'] },
  { match: /(gif|動圖).*(拆|分解|每一格|逐格|(轉|變|存)(成)?(圖片|照片|jpg|jpeg|png))|(拆|分解).*(gif|動圖)/, note: '還不能把 GIF 拆成一張張圖片，轉檔時只會留下第一格。', instead: ['圖片轉檔'] },
  { match: both('(gif|動圖)', '(合併|接起來|拼接)'), note: '還不能把 GIF 接在一起。', instead: ['圖片合成 GIF'] },

  // 音訊
  { match: /(音訊|音檔|音樂|錄音|mp3|wav)(轉|做|變)(成)?(影片|mp4)/, note: '影片要有畫面，可以選幾張照片再配上這段聲音。', instead: ['照片做成影片'] },
  { match: both(VIDEO, '(轉(成)?|存成|輸出|變成?)mp3'), note: '不能輸出 MP3，取出的聲音會存成 WAV，再用「音訊轉檔」改成 M4A 會小很多。', instead: ['取出影片的聲音', '音訊轉檔'] },
  { match: /(轉(成)?|存成|輸出|變成?)mp3|tomp3/, note: '不能輸出 MP3，可以改存 M4A，手機和電腦都能播。', instead: ['音訊轉檔'] },
  { match: /(去|刪|移|剪)(除|掉)?(靜音|空白片段|停頓)/, note: '不能自動剪掉安靜的地方。', instead: ['剪輯音訊'] },
  { match: /(去|消|降|除)(除|掉)?(雜音|噪音|噪|底噪|回音|風聲)|denoise/, note: '不能去除雜音。', instead: [] },
  { match: /去人聲|去除人聲|人聲分離|伴奏|去背景音|變調|升key|降key|升降調|變聲/, note: '不能分離人聲或改變音調。', instead: [] },
  { match: both(AUDIO, '(分割|切割|切段|分段|切成|拆成)'), note: '還不能一次切成好幾段，可以一次剪出一段。', instead: ['剪輯音訊'] },

  // 圖片
  { match: /heic|heif/, note: '不能開 HEIC 照片。在 iPhone 的「設定」→「相機」→「格式」選「最相容」，之後拍的照片就會是 JPEG。', instead: [] },
  { match: /(去|除|移除|去除|消除|刪除)(掉)?浮水印|(去|除)水印/, note: '沒有專門去除浮水印的功能。自己的圖片可以用筆刷塗掉不要的文字。', instead: ['移除雜物與修圖'] },
  { match: /line.*貼圖|貼圖.*(製作|上架|line)/, note: '還沒有專門做 LINE 貼圖的功能，可以先去背再改尺寸。', instead: ['圖片去背', '調整圖片尺寸'] },
  { match: /背景(模糊|虛化)|(模糊|虛化)背景|(換|改|更換)(別的|成)?背景(?!音)/, note: '還不能換背景，也不能把背景變模糊。可以先去背；證件照可以換底色。', instead: ['圖片去背', '製作證件照'] },
  { match: /(提高|提升|增強|加強|放大|改善|修復).*(解析度|畫質)|(變|更|弄)清(晰|楚)|無損放大|銳利|清晰化|upscale|sharpen/, note: '不能提高畫質或讓模糊的照片變清楚。', instead: ['圖片調色'] },
  { match: /舊照片|老照片|修復|上色|色溫|復古/, note: '不能修復或替舊照片上色，可以調整亮度、對比與飽和度。', instead: ['圖片調色', '移除雜物與修圖'] },
  { match: both(IMAGE, '(圓角|圓形|邊框|加框|外框|陰影)'), note: '不能替圖片加邊框、圓角或陰影。', instead: [] },
  { match: /^(圓角|圓形裁切|圓形頭像|邊框|相框)$/, note: '不能替圖片加邊框、圓角或陰影。', instead: [] },
  { match: /(轉|變)(成)?(svg|向量)|向量化|vectorize/, note: '不能把圖片變成 SVG 向量圖。', instead: [] },
  { match: /取色|吸色|色碼|colorpicker/, note: '不能查圖片的色碼。', instead: [] },
  { match: /qr ?code|條碼|二維碼|barcode/, note: '不能產生或讀取 QR Code。', instead: [] },
];
