# 05 — 功能盤點與路線圖

更新：2026-12-25。現階段以強化功能為主；上架與營收是長遠目標，先記錄、不排程。

## 1. 現有功能

| 工具 | 可以做什麼 | 目前的限制 |
| --- | --- | --- |
| 圖片壓縮與轉檔 | 10 種輸入（含 SVG、多頁 TIFF、相機 RAW）轉 6 種輸出；品質或每張上限 KB；PNG 可減少到 16–256 色，保留透明；WebP 可選無損；指定最長邊、寬、高或百分比；單張自由裁切（常用比例、證件照尺寸）與轉正（任意角度、自動找水平線）、整批置中裁切、旋轉、翻轉；調色（亮度、對比、飽和度、色溫、復古、黑白、負片）、銳利度與暗角；去雜訊；素描（鉛筆、彩色鉛筆、線稿）；檔名規則；前後比較；ZIP | AVIF 依瀏覽器支援；Safari 的 WebP 只能存成無損 |
| 圖片壓縮與轉檔：只清除隱私資訊 | 不重新壓縮，移除相機、時間、GPS 與附加影片，保留方向與色彩 | 只支援 JPEG、PNG、WebP；TIFF 會先換成 PNG |
| 相機 RAW 轉 JPG | 取出相機存在 RAW 裡的 JPEG，畫質不變、方向轉正；保留或清除拍攝時間、相機與曝光，位置與序號一律不留；一次很多張 | 一次最多 500 張，每張 400 MB；不解 RAW 本身，有些相機只存了較小的照片；相機沒有存照片的打不開 |
| 圖片轉 SVG | 商標、插圖與線稿描成向量圖，自動猜圖片類型，顏色數與細節可以調整 | 圖片先縮到最長邊 1,400 px；照片會變成色塊；最多 80,000 條線 |
| 圖片去背 | 本機模型自動去背，筆刷擦除與還原；輸出透明 PNG，或換成單一顏色、自己的照片（主體可移動與縮放）、把原本的背景變模糊 | 最長邊 2048 px；第一次要下載約 20 MB 模型 |
| 製作貼圖 | 自動去背（照片或單色底的手繪圖）、白色外框、每張加文字；LINE 貼圖與表情貼、Telegram、WhatsApp、Discord 的尺寸、格式與檔案上限自動符合，連同附加圖片照規定命名打包。會動的貼圖：圖片套 7 種動作，或取 GIF 與影片的一段，自動壓在 1 MB 以內 | 會動的貼圖一組最多 24 張，LINE 表情貼 40 張；不能做有聲貼圖 |
| 製作證件照 | 2 吋、1 吋、美國簽證或自訂尺寸；頭部位置參考線；可換底色；排滿一張 4 × 6 吋，300 dpi | 一次一張；護照、身分證與簽證不收換過底色的照片 |
| 移除雜物與修圖 | 液化推移、仿製、移除物件、復原與重做、縮放 | 只輸出 PNG |
| 圖片打碼 | 框選或塗抹，換成色塊或馬賽克；每一處都能調整與復原；維持原尺寸與原格式，並清除隱私資訊 | 一次一張；50 MB、5,000 萬像素；不會自動找出人臉 |
| 圖片加文字與標註 | 文字（描邊、底色、只有文字）、箭頭、方框、螢光筆、畫筆；每一個都能移動、改大小、換顏色與復原；維持原尺寸與原格式，並清除隱私資訊 | 一次一張；50 MB、5,000 萬像素；文字不能旋轉 |
| 圖片拼貼與長圖 | 直向長圖、橫向並排、格子拼貼；自動接合重複的截圖；間距、底色、格子形狀；輸出 JPEG 或 PNG | 30 張、合計 200 MB；輸出最多 6,400 萬像素 |
| 圖片分割 | 切成九宮格或任意格數，可選每張的形狀；長截圖切成多張，自動避開文字；維持原格式與原尺寸，ZIP 下載 | 一次一張，50 MB、6,400 萬像素；最多 100 張 |
| 圖片加浮水印 | 文字、圖片或商標（PNG、SVG、JPEG、WebP），9 個位置或斜向平鋪；自動加上每張照片自己的拍攝日期（5 種格式，可加時間）；一次 50 張，ZIP | 一次一種浮水印 |
| 圖片邊框與圓角 | 圓角、圓形、邊框、單色或漸層背景、陰影、補成正方形等 8 種比例（模糊畫面、顏色、漸層或透明）、縮到指定的最長邊；一次 50 張，ZIP | 所有圖片用同一組設定 |
| 查看檔案資訊 | 照片（含 HEIC、AVIF）的拍攝時間、地點、相機、曝光與 300 dpi 印刷尺寸；影片、GIF 與聲音的長度、每秒格數、編碼與位元率；一次 100 個，複製或存成 CSV | 不讀 AVI、WMV 與 PDF；拍攝日期與 DPI 要到「修改照片日期與 DPI」改 |
| 修改照片日期與 DPI | 拍攝日期：自己填（每張可以不同）、整批提前或延後、用檔名裡的日期或檔案的修改日期；DPI：常用的 5 種或自訂，同時列出印出來的大小；只改紀錄，畫面不重新壓縮；一次 500 張 | JPEG、PNG、WebP、TIFF，單檔 100 MB；HEIC 與 AVIF 原本就有欄位才能改；地點與相機不能改 |
| 批次改檔名 | 日期、時間、編號、原檔名與自訂文字自由組合；日期取自拍攝紀錄、檔名或修改時間；5 種日期寫法；取代原檔名的文字；一次 500 個，任何格式 | 網頁不能直接改電腦裡的檔案，要下載改好的複本；合計上限 4 GB |
| 查圖片色碼 | 點圖片查 HEX、RGB、HSL，有放大鏡；自動列出最多 8 種主要顏色；一次複製 | JPEG、PNG、WebP，50 MB、5,000 萬像素；不能取圖片以外的畫面 |
| 清理與壓縮 SVG | 安全清理、選用最佳化、gzip 後大小、前後比較、ZIP | |
| 產生網站圖示 | 一張圖片（含 SVG）產生整組圖示、`site.webmanifest` 與 HTML，附平台預覽 | |
| 產生 QR Code | 網址或文字、Wi-Fi、聯絡人；顏色、透明背景、中間放商標、四種大小、容錯；PNG 與 SVG | 一次一個 |
| 產生條碼 | EAN-13、EAN-8、UPC-A、Code 128、Code 39 與發票載具；自動補檢查碼；一次最多 100 個；PNG 與 SVG | 沒有排成 A4 貼紙 |
| 讀取 QR Code 與條碼 | 從截圖或照片讀出 QR Code、EAN-13、EAN-8、UPC-A、Code 128 與 Code 39，一張裡有好幾個也可以；整理成網址、Wi-Fi、聯絡人、電子發票等欄位；複製、開啟網址或存成 CSV；一次 50 張 | JPEG、PNG、WebP，50 MB、5,000 萬像素；沒有即時的相機畫面；不讀 ITF、Data Matrix、PDF417 |
| 影片工具 | 壓到指定大小，或依比例、位元率壓縮；MP4、WebM、MKV；維持原畫質剪片段、剪掉中間、自動剪掉停頓、變速、縮時（最快 120 倍）、調色、裁切畫面（橫式改直式），或不裁切、四周補模糊的畫面或顏色、打碼（可自動跟著移動）、加文字或商標、上字幕、調整或統一音量、換配樂、旋轉、翻轉、淡入淡出、倒轉、重複播放；轉 GIF；取出音訊（MP3、M4A、Opus、WAV）；擷取封面 | 一次一部；只能處理瀏覽器播得動的檔案；打碼要自己框一次，不會自動找出人臉 |
| 批次處理影片 | 多部影片套用同一組設定，壓縮、轉檔或取出音訊；去除雜音、每部調成一樣大聲；取消後可繼續、只重做失敗的；打包成 ZIP | 50 部；ZIP 約 4 GB；不能逐部裁切或剪片段 |
| 合併影片 | 多部影片依序接成一部；尺寸、方向、影格率與格式可以不同；剪掉每部的頭尾、排序、輸出尺寸、留黑邊或裁切、畫質、是否保留聲音、每部調成一樣大聲、轉場（淡入、經過黑畫面、推進來）；規格相同時直接接合，畫質不變；MP4 或 WebM | 30 部；輸出約 1.5 GB；剪過頭尾就要重新編碼；要有 WebCodecs |
| 影片並排與子母畫面 | 兩到四部影片同時播放：左右、上下、格子或角落的小畫面；每部剪頭尾、加文字與調音量；即時預覽 | 輸出最長邊 1920；子母畫面只有一個小畫面 |
| 影片防手震 | 自動分析每一格怎麼晃，換成平穩的畫面；三種程度，可以和原本的畫面比較，顯示裁掉多少；只處理其中一段；聲音不變 | 一次一部；四周會裁掉 6–20%；畫面幾乎看不清楚或整片同色時沒有效果；不能修正拍攝時的模糊與果凍效應 |
| 影片綠幕去背 | 自動找出綠幕或藍幕的顏色與強度，也能點畫面取色；換成圖片、影片（太短會重複）、單一顏色或透明；調整大小與位置、裁掉四邊、消除反光；選用哪邊的聲音；即時預覽 | 一次一部，輸出最長邊 1920；要有綠色或藍色的布幕，一般背景不能去背；透明只有 WebM |
| 影片切成好幾段 | 依長度、段數、檔案大小或章節時間切成好幾個檔案，畫質不變；可改選準確切點（重新壓縮）；標題放進檔名；ZIP | 一次一部；200 段；每段約 1.5 GB；直接切開時切點會提早到完整畫面 |
| 字幕檔轉檔與調整 | 取出 MKV、MP4、MOV、WebM 裡的字幕；SRT、VTT、ASS、LRC、SBV 互轉，或存成純文字；整份提前、延後，或用兩句對準；自動判斷編碼、還原亂碼；多個檔案一起處理 | 一次最多 100 個，每個 10 MB；轉成其他格式時，字型、顏色與位置不會帶過去；藍光與 DVD 的圖片字幕不能轉成文字 |
| 壓縮 GIF | 無損精簡、指定檔案大小、自訂寬度、顏色與影格數 | |
| 照片做成影片 | 多張 JPEG、PNG、WebP 依序做成 MP4 或 WebM；排序、每張停留時間、橫式直式與正方形、周圍模糊或單色、淡入淡出、慢慢放大、配樂 | 100 張、合計 500 MB、最長 30 分鐘 |
| GIF 編輯與轉檔 | 裁切、旋轉與翻轉、剪頭尾、變速、倒著播或來回播，顏色和透明不變；加文字或商標、打碼（可自動跟著移動），可只在一段時間；逐句上字幕，或用 SRT、VTT 字幕檔；轉成 MP4 或 WebM，可重複播 1–10 次、替透明處選顏色；拆成 PNG 或 JPEG，可挑選要下載的幾格 | 32 MB；轉影片要有 WebCodecs；拆出的圖片合計 1 GB |
| 合成與合併 GIF | 多張 JPEG、PNG、WebP 依序合成，或把好幾個 GIF 接成一個，可以混著接；排序、每張停留時間、尺寸、留邊或裁切、透明背景、重播一次或不停 | 100 個、合計 200 MB；最長邊 1600 px；每張固定 256 色 |
| GIF、WebP 互轉 | GIF、會動的 WebP 與 APNG 互相轉換，保留每格時間、重播次數與透明，也能改成一直重播、只播一次或指定次數；只改次數時畫面完全不動；WebP 可選無損或檔案較小；轉 GIF 時透明處可填底色；一次很多張，ZIP | 50 張，每張 32 MB；GIF 每格最多 256 色、沒有半透明；檔案較小的 WebP 依瀏覽器支援 |
| 批次轉換音訊 | 多段音訊用同一組設定轉檔或壓縮，保留歌名、演出者、專輯與封面；去除雜音、每段調成一樣大聲；取消後可繼續、只重做失敗的；輸出 MP3、M4A、Opus、WAV，打包成 ZIP | 50 段；每段輸出約 1.5 GB；ZIP 約 4 GB；不能逐段剪輯 |
| 合併音訊 | 多段聲音依序接成一段；格式、取樣率與聲道可以不同；排序、試聽、每段之間留空白、去除雜音、每段調成一樣大聲；輸出 MP3、M4A、Opus、WAV | 50 段；輸出約 1.5 GB；M4A 與 Opus 依瀏覽器支援 |
| 錄音加配樂 | 說話的錄音疊上音樂，說話時音樂自動變小聲；音樂音量以說話為準；前後多放幾秒、淡入淡出、重複播放、從第幾秒開始；邊聽邊調；去除雜音、統一音量；輸出 MP3、M4A、Opus、WAV | 錄音 500 MB、3 小時；音樂 32 MB；一次一段 |
| 音訊切成好幾段 | 依長度、段數、檔案大小或章節時間切成好幾個檔案，音質不變；標題放進檔名；ZIP | 一次一段；MP3、M4A（AAC）、WAV、FLAC、OGG、AAC；200 段 |
| 修改歌曲資訊與封面 | 歌名、演出者、專輯、專輯演出者、曲目編號、年份、類型與封面；多首一起改、依檔名填寫、依順序編號；修正 Big5、GBK 等舊編碼造成的亂碼；聲音不重新壓縮 | 100 首；MP3、M4A、FLAC、OGG、WAV；AAC 檔存不了資訊；封面縮到 1000 像素 |
| 音訊轉影片 | 一段聲音配上一張圖片或單色背景做成 MP4 或 WebM，長度和聲音一樣；自動用歌曲裡的封面與歌名；畫面上放字；跟著聲音跳動的長條；橫式、直式與正方形；能直接用的聲音不重新壓縮 | 一次一段；500 MB、3 小時；長條最長 30 分鐘；要有 WebCodecs |
| 音訊工具 | 波形選取、剪掉中間、自動剪掉停頓、去除雜音、變速不變調、升降 key、低音與高音（等化器）、去人聲做伴奏、單聲道與左右對調、淡入淡出、調到最大或統一音量、倒轉、試聽；輸出 MP3、M4A、Opus、WAV、iPhone 鈴聲（M4R） | 鈴聲要短於 30 秒；只去除一直都在的雜音；去人聲只能減弱立體聲正中間的主唱；升降最多一個八度；M4A 與 Opus 依瀏覽器支援 |
| PDF 工具 | 合併（PDF 與圖片可以混著排，書籤、連結、註解與填好的表單都保留）、擷取與刪除頁面（點縮圖選）、拆成多份（固定頁數、依書籤或自己選）、一頁拆成兩頁、自動裁白邊、統一紙張大小（A3–A5、B4、B5、Letter）、多頁合一（一張 2–16 頁）與小冊子、轉灰階（文字與線條不會變成圖片）、逐頁旋轉、刪除、排序與加空白頁（有縮圖）、圖片轉 PDF（不重新壓縮）、填寫文字、日期與打勾、畫重點（螢光筆、底線、刪除線會對齊文字）、手寫、箭頭、方框與圓圈、手寫簽名或簽名圖、塗黑個資（真的移除底下的內容）、加頁碼、加書籤（自動找標題、貼上目錄或自己加）、加文字或商標浮水印、固定表單與註解、移除註解、查看與清除作者等資訊、加密碼（AES-256）、解除密碼（知道密碼時，可以多份）、PDF 轉 JPEG 或 PNG、轉長圖、轉文字（複製或存成 TXT，認得直書、雙欄與表格）、轉 Word（段落、標題、清單、表格、圖片、頁首頁尾都能改）、表格轉 Excel（XLSX 或 CSV，跨頁接成一個，數字可以計算）、取出裡面原本的圖片、壓縮（三種程度或指定大小，可逐頁比較）、比較新舊兩份（列出改過的字、圖片與線條，下載左右對照的 PDF） | 合併與圖片轉 PDF：100 個、200 MB、2,000 頁；排序：20 份、100 MB、400 頁；轉圖片與長圖：一份、100 MB、一次 400 頁；轉文字與轉 Excel：一份、200 MB、2,000 頁，掃描檔沒有文字；轉 Word：一份、100 MB、300 頁，版面不會完全一樣；壓縮：一份、100 MB，只縮小圖片；比較：每份 100 MB、500 頁，掃描檔只比畫面；塗黑：頁面會變成圖片；填寫的文字是圖片，不能選取 |
| 拍照轉掃描檔 | 自動找出紙張的四個角並拉正，也能自己拖曳；去陰影（彩色或黑白）；自動判斷紙張比例；轉向、排序；輸出一份 PDF 或 JPEG（多張打包成 ZIP） | 20 張、每張 50 MB；彎曲或摺過的紙只能拉正四個角；白紙放在白桌上可能要自己拉 |

共用：首頁依類型分頁並記得最近用過的功能、先放檔案再選功能、功能搜尋、結果直接接著用其他工具、檔案不上傳、開啟過一次後可離線使用、每個工具與模式有自己的網址、拖放與貼上、深淺色主題。

## 2. 後續功能候選

挑選原則是「常用程度高、不必加新套件」。以下是 2026-12-27 第十一次盤點的結果，依序實作：

1. 影片防手震。已完成。
2. 找出重複或很像的照片，選要留哪一張。
3. QR Code 與條碼排成 A4 貼紙，存成 PDF。
4. SVG 轉 PDF，線條維持向量。
5. 會動的 WebP 與 APNG 直接編輯，影片也能直接轉成動態 WebP。
6. 影片畫面去雜訊（夜拍）。
7. 影片加上倒數計時與進度條。

暫時不做：

- 要加新套件或模型：放大畫質、自動找人臉打碼、自動產生字幕、文字辨識、Word 或 PowerPoint 轉 PDF。
- 要放寬網站目前關閉的麥克風等權限：錄音、螢幕錄影。
- HEIC 轉檔維持暫緩，原因見 [`progress.md`](../progress.md#暫緩)。日後重新評估時，除了自帶解碼器，也可以考慮請瀏覽器解碼：Safari 能直接打開 HEIC，部分裝置的 Chrome 能用內建的 HEVC 解碼器，兩者都不必加入 LGPL 套件；打不開的瀏覽器仍要說明。尚未驗證。

### 已完成（2026-12-27 第十一次盤點）

影片防手震（[驗收](evidence/steady-video-20261227.md)）。

### 已完成（2026-12-26 第十次盤點）

PDF 轉 Excel（[驗收](evidence/pdf-to-excel-20261226.md)）、PDF 轉 Word（[驗收](evidence/pdf-to-word-20261226.md)）、PDF 書籤（[驗收](evidence/pdf-bookmarks-20261226.md)）、修改照片日期與 DPI（[驗收](evidence/photo-date-dpi-20261226.md)）、影片綠幕去背（[驗收](evidence/green-screen-20261226.md)）。

### 已完成（2026-12-26 第九次盤點）

PDF 一頁拆成兩頁（[驗收](evidence/pdf-halve-20261226.md)）、低音加強與等化器（[驗收](evidence/audio-equalizer-20261226.md)）、取出影片的字幕（[驗收](evidence/video-subtitles-20261226.md)）、打碼自動跟著移動（[驗收](evidence/follow-redact-20261226.md)）、相機 RAW 轉 JPG（[驗收](evidence/camera-raw-20261226.md)）、比較 PDF（[驗收](evidence/pdf-compare-20261226.md)）。

### 已完成（2026-12-26 第八次盤點）

錄音加配樂（[驗收](evidence/audio-mix-20261226.md)）、照片轉素描（[驗收](evidence/sketch-20261226.md)）、照片去雜訊（[驗收](evidence/photo-noise-20261226.md)）、圖片轉 SVG（[驗收](evidence/image-to-svg-20261226.md)）、字幕檔轉檔與調整（[驗收](evidence/subtitle-file-20261226.md)）。

### 已完成（2026-12-26 第七次盤點）

PDF 轉文字（[驗收](evidence/pdf-text-20261226.md)）、音訊轉影片（[驗收](evidence/audio-video-20261226.md)）、去人聲做伴奏（[驗收](evidence/vocals-20261226.md)）、讀取 TIFF（[驗收](evidence/tiff-20261226.md)）。

### 已完成（2026-12-25 第六次盤點）

GIF 重播次數（[驗收](evidence/gif-repeat-20261225.md)）、無損的 WebP，Safari 也能存（[驗收](evidence/lossless-webp-20261225.md)）、GIF、動態 WebP 與 APNG 互轉（[驗收](evidence/animated-image-convert-20261225.md)）、輸出 MP3（[驗收](evidence/mp3-output-20261225.md)）、PDF 解除密碼（[驗收](evidence/pdf-unlock-20261225.md)）、讀取 AC-3 聲音（[驗收](evidence/ac3-sound-20261225.md)）、TS、MTS 檔（[驗收](evidence/transport-stream-20261225.md)）、影片轉場（[驗收](evidence/video-transitions-20261225.md)）、PDF 轉長圖（[驗收](evidence/pdf-long-image-20261225.md)）、PDF 轉灰階（[驗收](evidence/pdf-gray-20261225.md)）、圖片銳利度、色溫、暗角與負片（[驗收](evidence/picture-look-20261225.md)）、讀取 QR Code 與條碼（[驗收](evidence/code-reader-20261225.md)）、圖片轉正（[驗收](evidence/image-straighten-20261225.md)）、PDF 壓到指定大小（[驗收](evidence/pdf-target-size-20261225.md)）、去除雜音（[驗收](evidence/audio-denoise-20261225.md)）、音訊升降 key 與左右聲道（[驗收](evidence/audio-pitch-channels-20261225.md)）、PDF 畫重點與標註（[驗收](evidence/pdf-draw-20261225.md)）、iPhone 鈴聲（[驗收](evidence/iphone-ringtone-20261225.md)）、歌曲資訊與封面（[驗收](evidence/song-tags-20261225.md)）、PDF 文件資訊、固定表單與註解（[驗收](evidence/pdf-info-flatten-20261225.md)）、批次改檔名（[驗收](evidence/batch-rename-20261225.md)）、會動的 LINE 貼圖（[驗收](evidence/animated-stickers-20261225.md)）、壓縮 PNG（[驗收](evidence/png-palette-20261225.md)）、其他平台的貼圖與 LINE 表情貼（[驗收](evidence/sticker-platforms-20261225.md)）、其他平台會動的貼圖與表情貼（[驗收](evidence/moving-platforms-20261225.md)）、影片並排與子母畫面（[驗收](evidence/video-layout-20261225.md)）、產生商品條碼與發票載具條碼（[驗收](evidence/barcode-20261225.md)）。

### 已完成（2026-12-24 第五次盤點）

GIF 剪頭尾（[驗收](evidence/gif-trim-20261224.md)）、GIF 旋轉與翻轉（[驗收](evidence/gif-turn-20261224.md)）、影片補滿比例與模糊背景（[驗收](evidence/video-fit-20261224.md)）、合併 GIF（[驗收](evidence/gif-merge-20261224.md)）、影片淡入淡出（[驗收](evidence/video-fade-20261224.md)）、統一音量（[音訊驗收](evidence/loudness-20261224.md)、[影片驗收](evidence/video-loudness-20261225.md)）、PDF 裁白邊（[驗收](evidence/pdf-crop-20261225.md)）、取出 PDF 裡的圖片（[驗收](evidence/pdf-pictures-20261225.md)）、PDF 統一紙張大小與插入空白頁（[驗收](evidence/pdf-paper-20261225.md)）、圖片補成正方形或指定比例（[驗收](evidence/image-pad-20261225.md)）、照片加上拍攝日期（[驗收](evidence/photo-date-20261225.md)）、看圖片與影片的詳細資訊（[驗收](evidence/file-info-20261225.md)）、GIF 逐句上字幕（[驗收](evidence/gif-subtitles-20261225.md)）。

### 已完成（2026-12-24 第四次盤點）

自動剪掉停頓（[驗收](evidence/remove-silence-20261224.md)）、圖片邊框、圓角、圓形與陰影（[驗收](evidence/image-frame-20261224.md)）、影片調色（[驗收](evidence/video-color-20261224.md)）、影片與音訊分段（[驗收](evidence/media-split-20261224.md)）、批次轉換音訊（[驗收](evidence/audio-batch-20261224.md)）、GIF 拆成圖片（[驗收](evidence/gif-frames-20261224.md)）、縮時影片（[驗收](evidence/timelapse-20261224.md)）、PDF 多頁合一與小冊子（[驗收](evidence/pdf-sheets-20261224.md)）、QR Code 產生（[驗收](evidence/qr-code-20261224.md)）、查圖片色碼（[驗收](evidence/color-picker-20261224.md)）、GIF 加文字與打碼（[驗收](evidence/gif-cover-20261224.md)）。

### 已完成（2026-12-24 第三次盤點）

處理完接著用其他工具（[驗收](evidence/continue-tool-20261224.md)）、剪掉影片與音訊的中間（[驗收](evidence/cut-middle-20261224.md)）、PDF 加密碼（[驗收](evidence/pdf-password-20261224.md)）、拍照轉掃描檔（[驗收](evidence/document-scan-20261224.md)）、PDF 拆成多份（[驗收](evidence/pdf-split-20261224.md)）、影片打碼（[驗收](evidence/video-redact-20261224.md)）、影片音量與聲音格式（[驗收](evidence/video-volume-20261224.md)）、去背後換背景（[驗收](evidence/cutout-background-20261224.md)）、LINE 貼圖製作（[驗收](evidence/line-stickers-20261224.md)）、一次處理多部影片（[驗收](evidence/video-batch-20261224.md)）。

### 已完成（2026-12-24 第二次盤點）

圖片加文字與標註（[驗收](evidence/image-annotate-20261224.md)）、圖片調色（[驗收](evidence/image-adjust-20261224.md)）、PDF 塗黑個資（[驗收](evidence/pdf-redact-20261224.md)）、PDF 填寫文字（[驗收](evidence/pdf-fill-20261224.md)）、影片上字幕（[驗收](evidence/video-subtitles-20261224.md)）、照片做成影片（[驗收](evidence/photo-video-20261224.md)）、音訊變速（[驗收](evidence/audio-speed-20261224.md)）、GIF 編輯（[驗收](evidence/gif-edit-20261224.md)）、圖片分割（[驗收](evidence/image-split-20261224.md)）、影片倒轉與重複播放（[驗收](evidence/video-reverse-20261224.md)）。

### 已完成的更早一批（2026-12-23 盤點）

壓縮 PDF（[驗收](evidence/pdf-compress-20261223.md)）、圖片打碼（[驗收](evidence/image-redact-20261223.md)）、影片壓到指定大小（[驗收](evidence/video-target-size-20261223.md)）、證件照換底色與排版（[驗收](evidence/id-photo-20261223.md)）、PDF 簽名（[驗收](evidence/pdf-sign-20261223.md)）、PDF 加頁碼與浮水印（[驗收](evidence/pdf-marks-20261223.md)）、影片裁切畫面（[驗收](evidence/video-crop-20261224.md)）、影片加文字或商標（[驗收](evidence/video-mark-20261224.md)）、影片換配樂（[驗收](evidence/video-music-20261224.md)）、合併音訊（[驗收](evidence/audio-merge-20261224.md)）。

### 使用體驗待改善

- 補測 Safari、實體手機與螢幕報讀軟體（[Firefox 與 WebKit 核心已測](evidence/cross-browser-20261224.md)）。

## 3. 長遠目標：上架與營收（暫緩）

以下是 2026-12-22 查到的規定，恢復時要重新確認。

### 上架順序

1. **加到主畫面的網頁版**：現在就能用，沒有費用。首頁會在可以安裝時提供「安裝」按鈕，iPhone 與 iPad 顯示步驟；電腦版 Chrome 與 Edge 安裝後可以用它開啟檔案。
2. **Microsoft Store**：個人帳號免費，網頁應用打包後即可送審，後台有下載與使用報表。這些數據不能抵 Google Play 的測試要求。（[打包說明](https://learn.microsoft.com/microsoft-edge/progressive-web-apps/how-to/microsoft-store)、[報表](https://learn.microsoft.com/partner-center/insights/acquisitions-report)）
3. **Google Play**：一次性 US$25。
   - 新的個人帳號要先找 12 位測試者連續加入 14 天，才能申請正式發布。（[測試要求](https://support.google.com/googleplay/android-developer/answer/14151465)）
   - 商店頁會公開開發者姓名、國家與 email；有營利時還要公開完整地址。（[帳號資訊](https://support.google.com/googleplay/android-developer/answer/13628312)）
   - 網頁打包要在網站放 `.well-known/assetlinks.json`。（[Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity/android-for-web-devs)）
4. **App Store**：每年 US$99，與零月費原則衝突，要 Owner 另外決定。需要 Mac 與 Xcode，而且審核準則 4.2 會退回只是包裝網站的 App。（[費用](https://developer.apple.com/programs/enroll/)、[審核準則](https://developer.apple.com/app-store/review/guidelines/)）

Android 自 2027 年起會分批要求所有安裝來源的開發者驗證身分，網頁版不受影響。（[公告](https://developer.android.com/blog/posts/android-developer-verification-2027)）

### 上架前的缺口

- 隱私權政策頁：已有「檔案與隱私」（`/privacy/`）說明事實；上架時還要補開發者名稱與聯絡方式，由 Owner 決定公開哪些。
- 商店截圖與說明文字。
- 實體手機驗收。

### 營收順序

1. **Google Search Console**：先知道有沒有人搜尋得到，不必在網站放追蹤程式。
2. **贊助連結**：不影響隱私承諾，也不必改 CSP。
3. **教學文章**：累積搜尋流量，也是申請廣告的前提。
4. **Google AdSense**：流量足夠才評估，而且只放在與工具分開的文章頁。

**界線**：工具頁永遠不放廣告，也不連到外部服務。AdSense 只支援以 nonce 設定的 CSP（[說明](https://support.google.com/adsense/answer/16283098)），和本專案的 `connect-src 'self'` 不相容；放進工具頁會讓「檔案不會上傳」無法由瀏覽器驗證。`pages.dev` 子網域能否通過申請不確定，自訂網域有年費，兩者都要 Owner 決定。
