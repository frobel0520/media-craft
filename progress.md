# media-craft Progress

更新：2026-12-26（Asia/Taipei）。專案級別：**公開級**（100% 純靜態 Cloudflare Pages + Rust WebAssembly，零後端、零資料庫、零月費）。

## 現況

- **第七輪功能（2026-12-24 起）**：依[第五次盤點](docs/05-roadmap.md#2-後續功能候選)的順序逐項實作，Owner 已授權檢查通過後直接合併與發布。
  - UX 整理第一步：首頁改成七個分頁（常用、圖片、影片、GIF、音訊、PDF、其他），每類再依想做的事分段，並記得最近用過的功能；側欄一次只展開一類。首頁高度在電腦從 4,749 px 降到 908 px，在手機從 5,453 px 降到 987 px，見[驗收](docs/evidence/ux-home-20261225.md)。
  - UX 整理第二步：進到工具後，標題與說明就是剛才選的功能；PDF 的選項平常收起，名稱與首頁一致；工具名稱統一用動詞開頭，見[驗收](docs/evidence/ux-focus-20261225.md)。
  - UX 整理第三步：影片的五個模式改成一個功能選單；選的那組設定排在預覽正下方，其他收成「其他調整」；靜音、縮時、倒轉、重複、淡入淡出與補成直式會先設好，見[驗收](docs/evidence/ux-settings-20261225.md)。
  - UX 整理第四步：音訊工具用同一套做法；做鈴聲先選好 29 秒與格式，去雜音、壓縮與單邊聲音也先設好；原本是 MP3 這類格式時預設存 M4A，不再變成大好幾倍的 WAV，見[驗收](docs/evidence/ux-audio-20261225.md)。
  - UX 整理第五步：對外的說法從「本地多媒體工作台」改成「圖片、影片與 PDF 工具，檔案不上傳」；分享圖、搜尋摘要與 README 一起改寫，首頁加上常見問題。README 的功能表由測試確認與網站一致。
  - UX 整理第六步：可以裝成 App。首頁在瀏覽器允許時顯示「安裝」，iPhone 顯示步驟；裝好後有 4 個捷徑，電腦版 Chrome 與 Edge 可以直接用它開啟檔案。見[驗收](docs/evidence/ux-install-20261225.md)。
  - UX 整理第七步：圖片壓縮與轉檔的 9 個功能只先顯示要用的設定，並先設好起點；輸出格式改成跟原檔一樣，不再一律存成 WebP；裁切一張圖時直接打開裁切視窗。見[驗收](docs/evidence/ux-image-20261225.md)。
  - UX 整理第八步：127 個功能各有自己的網址，可以重新整理、加書籤與分享，搜尋引擎也找得到；舊網址照常能用。見[驗收](docs/evidence/ux-links-20261225.md)。
  - UX 整理第九步：壓縮影片、影片轉檔、影片轉 GIF 等功能只先問一件事，其他收起來；影片轉檔改成維持原畫質，不再默默壓縮。見[驗收](docs/evidence/ux-video-20261225.md)。
  - UX 整理第十步：GIF 編輯、圖片邊框、浮水印、拼貼、合成 GIF 與網站圖示也只攤開要用的設定，預覽排在最前面。見[驗收](docs/evidence/ux-images-20261225.md)。
  - UX 整理第十一步：影片的聲音拆成音量、去除雜音、聲道與配樂，選哪個就先開哪個；去除雜音先選好強度，換配樂時直接決定要不要留原聲。見[驗收](docs/evidence/ux-video-sound-20261225.md)。
  - UX 整理第十二步：名稱不同的功能，打開的畫面也要不同。截圖標註先選好箭頭、手寫先選好畫筆、移除註解不再動到表單、統一音量加入檔案就能處理；還沒選檔不顯示設定。見[驗收](docs/evidence/ux-ready-20261225.md)。
  - UX 整理第十三步：要排順序的工具（貼圖、影片並排、照片做成影片、掃描檔、合併音訊）先看到預覽與檔案清單，少用的設定收合。見[驗收](docs/evidence/ux-lists-20261225.md)。
  - UX 整理第十四步：首頁先選檔案時，最適合這種檔案的功能與最近用過的排前面。見[驗收](docs/evidence/ux-file-first-20261225.md)。
  - UX 整理第十五步：合併 PDF 可以混著放圖片，圖片轉 PDF 不重新壓縮；上限從 32 MB 提高到 200 MB，用縮圖排順序，按一次就下載。見[驗收](docs/evidence/pdf-merge-pictures-20261225.md)。
  - UX 整理第十六步：圖片工具的上限從 2,400 萬提高到 5,000 萬像素，新手機拍的照片不會再被擋；大照片銳利化快一倍以上。見[驗收](docs/evidence/large-photos-20261225.md)。
  - UX 整理第十七步：浮水印、邊框、拍攝日期與拼貼按一次就下載，不必先套用。見[驗收](docs/evidence/one-click-download-20261225.md)。
  - UX 整理第十八步：圖片壓縮、轉檔、調整尺寸、調色與清除隱私資訊，選好圖片就自動處理，改設定自動重做。見[驗收](docs/evidence/auto-convert-20261225.md)。
  - UX 整理第十九步：擷取 PDF 頁面改成點縮圖，新增「刪除 PDF 頁面」。見[驗收](docs/evidence/pdf-pick-pages-20261225.md)。
  - UX 整理第二十步：新增「檔案與隱私」頁（`/privacy/`），寫明檔案怎麼處理、瀏覽器裡存了什麼、Cloudflare 會收到什麼。見[驗收](docs/evidence/privacy-page-20261225.md)。
  - UX 整理第二十一步：排順序的縮圖卡片少一到兩列按鈕，移除改成右上角的 ✕。見[驗收](docs/evidence/compact-cards-20261225.md)。
  - 128 個功能在 375 px 重新用網址打開並放入檔案，沒有左右捲動或程式錯誤；修正壓縮 PNG 變大時叫人選「已經選了」的減少顏色。
  - 比較 PDF：放入新舊兩份，列出修改、新增、刪除與搬移的字，以及不一樣的圖片與線條，左右對照，也能下載標好的對照 PDF。用 40 份隨機改過的文件測試，400 處改動都有列出。首頁共 155 個功能，見[驗收](docs/evidence/pdf-compare-20261226.md)。
  - 相機 RAW 轉 JPG：取出相機存在 RAW 裡的 JPEG，畫質不變，一次可以很多張；其他圖片工具也能直接加入 RAW，看資訊與依日期改名讀得到 RAW 的紀錄。實測 14 個廠牌的 38 個檔案，32 個取得出照片。首頁共 154 個功能，見[驗收](docs/evidence/camera-raw-20261226.md)。
  - 影片與 GIF 打碼可以自動跟著移動：框住一次，按一下就一格一格往後找；短暫被擋住時多遮一些並列出時間，跟丟時停下來說跟到哪裡。不用模型，也不上傳。首頁共 153 個功能，見[驗收](docs/evidence/follow-redact-20261226.md)。
  - 取出影片的字幕：MKV、MP4、MOV、WebM 裡的每一份字幕列出來，存成 SRT、ASS、VTT 或純文字，也能接著調整時間；和 ffmpeg、mkvextract 取出的內容相同。首頁共 153 個功能，見[驗收](docs/evidence/video-subtitles-20261226.md)。
  - 低音加強與等化器：低音到高音分五段調整，播放時馬上聽得到；調大會破音時整段自動變小聲。試聽與輸出的結果相同。首頁共 152 個功能，見[驗收](docs/evidence/audio-equalizer-20261226.md)。
  - PDF 一頁拆成兩頁：攤開掃描的書自動找每一頁的中縫，左右或上下分開，畫質與檔案大小不變；同時修正首頁搜尋十多個答錯或找不到的說法。首頁共 151 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/pdf-halve-20261226.md)。
  - 字幕檔轉檔與調整：SRT、VTT、ASS、LRC、SBV 互轉或存成純文字，整份提前、延後，或用兩句對準，自動判斷編碼並還原亂碼；影片與 GIF 上字幕也能用 ASS、LRC。首頁共 150 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/subtitle-file-20261226.md)。
  - 圖片轉 SVG：商標、圖示、線稿描成向量圖，可選顏色數量、去掉底色，照片變成色塊；馬上看到結果，也能放大 4 倍比較。首頁共 147 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/image-to-svg-20261226.md)。
  - 照片去雜訊：自動量出顆粒與色斑的大小，強度可調，原尺寸預覽，可以一次很多張，首頁共 146 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/photo-noise-20261226.md)。
  - 照片轉素描：鉛筆、彩色鉛筆與線稿，可以一次很多張，左右對照原圖，首頁共 145 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/sketch-20261226.md)。
  - 錄音加配樂：說話的錄音疊上音樂，說話時音樂自動變小聲，可以邊聽邊調，首頁共 144 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/audio-mix-20261226.md)；人耳試聽待 Owner 驗證。
  - 讀取 TIFF：掃描檔、傳真與修圖軟體的檔案，在每個收照片的工具都能直接選；多頁會換成多張圖，也能直接轉成 PDF。自己寫的解碼器和參考程式逐像素相同，三個瀏覽器核心驗收通過，見[驗收](docs/evidence/tiff-20261226.md)。
  - 去人聲做伴奏：減弱立體聲正中間的主唱，結果還是立體聲，低音會留著，播放時馬上聽得到；單聲道會說明原因，首頁共 143 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/vocals-20261226.md)。
  - 音訊轉影片與製作聲波影片：聲音配上圖片、封面或歌名做成影片，可以加跟著聲音跳動的長條；畫面不動時一小時也只要幾秒，首頁共 142 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/audio-video-20261226.md)。
  - PDF 轉文字：取出整份文字，可以複製或存成 TXT；認得直書、雙欄與表格，被換行切斷的句子自動接好，首頁共 140 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/pdf-text-20261226.md)。
  - GIF 重播次數：GIF、WebP 與 APNG 改成一直重播、只播一次或播幾次，畫面資料完全不動，首頁共 139 個功能。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/gif-repeat-20261225.md)；聊天軟體會不會照次數播尚未驗證。
  - 無損的 WebP：圖片轉檔選 WebP 時可以選「無損（畫質不變）」；Safari 原本不能存 WebP，現在也能存，WhatsApp 貼圖也能做。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/lossless-webp-20261225.md)；真的 Safari 尚未驗證。
  - GIF、動態 WebP 與 APNG 互轉：新增工具「GIF、WebP 互轉」與三個功能，首頁共 138 個功能。不失真的 WebP 編碼器自己寫，Safari 也能輸出；三個瀏覽器核心驗收通過，見[驗收](docs/evidence/animated-image-convert-20261225.md)；真的 Safari 與聊天軟體尚未驗證。
  - 輸出 MP3：所有輸出聲音的工具都能存成 MP3，新增「影片轉 MP3」與「音訊轉 MP3」，首頁共 135 個功能。編碼器自己寫，三個瀏覽器核心驗收通過，見[驗收](docs/evidence/mp3-output-20261225.md)；人耳試聽、車用音響與舊播放器尚未驗證。
  - PDF 解除密碼：知道密碼就能存成不用密碼的檔案，帳單可以一次解除 50 份；各種加密方式的 119 個輸出和原檔內容相同，三個瀏覽器核心驗收通過，見[驗收](docs/evidence/pdf-unlock-20261225.md)；真的帳單待 Owner 驗證。
  - 讀取 AC-3 聲音：攝影機、電視錄影與 MKV 的影片現在預覽和成品都有聲音；解碼器自行撰寫，用 ffmpeg 解同一批檔案比對，5,760 幀有 5,734 幀逐點相同，三個瀏覽器核心驗收通過，見[驗收](docs/evidence/ac3-sound-20261225.md)；真的攝影機與電視錄影待 Owner 驗證。
  - TS、MTS 檔：所有影片工具都能直接選，選檔時無損換成 MP4；見[驗收](docs/evidence/transport-stream-20261225.md)；真的攝影機檔案待 Owner 驗證。
  - 影片加轉場：合併影片時可以淡入、經過黑畫面或從右邊推進來，聲音一起換；三個瀏覽器核心驗收通過，見[驗收](docs/evidence/video-transitions-20261225.md)；手機錄的長影片待 Owner 驗證。
  - PDF 轉長圖：好幾頁接成一張，先裁掉白邊讓手機上的字比較大，太長自動分張；三個瀏覽器核心驗收通過，見[驗收](docs/evidence/pdf-long-image-20261225.md)；實際傳到聊天軟體待 Owner 驗證。
  - PDF 轉灰階：直接改寫頁面裡的顏色，文字還能選取，照片不重新壓縮；用三個獨立的程式檢查沒有剩下顏色，三個瀏覽器核心驗收通過，見[驗收](docs/evidence/pdf-gray-20261225.md)；實際列印待 Owner 驗證。
  - 讀取 QR Code 與條碼：從截圖或照片讀出內容，整理成網址、Wi-Fi、聯絡人或電子發票；辨識程式自行撰寫，合成照片讀到的比率不低於 ZXing，沒有讀錯；三個瀏覽器核心驗收通過，見[驗收](docs/evidence/code-reader-20261225.md)；真實照片與手機待驗。
  - 產生條碼：EAN-13、EAN-8、UPC-A、Code 128、Code 39 與發票載具的手機條碼，一次最多 100 個，存成 PNG 或 SVG；用獨立的程式讀回 1,400 個都正確，三個瀏覽器核心驗收通過，見[驗收](docs/evidence/barcode-20261225.md)；實際印刷與掃描槍待 Owner 驗證。
  - 影片並排與子母畫面：兩到四部影片同時播放，左右、上下、格子或角落的小畫面，可預覽、對齊時間與混合聲音；三個瀏覽器核心驗收通過，見[驗收](docs/evidence/video-layout-20261225.md)；手機待 Owner 驗證。
  - 其他平台會動的貼圖：LINE 表情貼、Telegram、WhatsApp 與 Discord，格式、長度與檔案大小自動符合；核心驗收通過，見[驗收](docs/evidence/moving-platforms-20261225.md)；實際上傳待 Owner 驗證。
  - 其他平台的貼圖：LINE 表情貼、Telegram、WhatsApp 與 Discord，尺寸、格式與檔案大小自動符合；核心驗收通過，見[驗收](docs/evidence/sticker-platforms-20261225.md)；實際上傳待 Owner 驗證。
  - 壓縮 PNG：減少顏色並保留透明，截圖約小三分之二；無損的 PNG 也比瀏覽器輸出的小 25% 以上；三個瀏覽器核心驗收通過，見[驗收](docs/evidence/png-palette-20261225.md)。
  - 會動的 LINE 貼圖：圖片套上動作，或取 GIF 與影片的一段，自動去背並輸出 APNG；三個瀏覽器核心驗收通過，見[驗收](docs/evidence/animated-stickers-20261225.md)；實際上傳待 Owner 驗證。
  - 批次改檔名：依拍攝日期、編號或自訂文字，一次改好最多 500 個檔案；三個瀏覽器核心驗收通過，見[驗收](docs/evidence/batch-rename-20261225.md)。
  - PDF 文件資訊與固定表單：查看、修改或清除作者、軟體與照片的拍攝資訊；填好的欄位、螢光筆與便利貼可以固定在頁面上，或移除所有註解。PDF 的處理方式改成四欄，不必捲動就看得到檔案。三個瀏覽器核心驗收通過，見[驗收](docs/evidence/pdf-info-flatten-20261225.md)；Acrobat 待驗。
  - 歌曲資訊與封面：改歌名、演出者、專輯與封面，可以一次改很多首，也能修正 Big5 等舊編碼的亂碼；聲音不重新壓縮。17 種檔案改完後聲音和原檔完全相同，三個瀏覽器核心驗收通過，見[驗收](docs/evidence/song-tags-20261225.md)；手機與車用音響待驗。
  - iPhone 鈴聲：音訊剪輯可以存成 M4R，太長時一鍵留下前 29 秒。WebKit 輸出驗收通過，見[驗收](docs/evidence/iphone-ringtone-20261225.md)；實機待驗。
  - PDF 畫重點與標註：螢光筆、底線與刪除線自動對齊文字，也能手寫、畫箭頭、方框與圓圈；存成標準註解或固定在頁面上。圖片標註同時新增圓圈。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/pdf-draw-20261225.md)；Safari、Acrobat 與手寫筆待驗。
  - 音訊升降 key 與左右聲道：最多升降一個八度、速度不變；轉單聲道、左右對調，或讓只有一邊有聲音的錄音與影片兩邊都聽得到。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/audio-pitch-channels-20261225.md)；Safari 與真實歌曲待驗。
  - 去除雜音：壓低風扇、冷氣、電流聲與底噪，有三種強度；音訊剪輯、合併音訊、影片與兩個批次工具都能用。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/audio-denoise-20261225.md)；Safari 與真人錄音待驗。
  - PDF 壓到指定大小：輸入上限（例如 2 MB），自動找出放得下的最好畫質。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/pdf-target-size-20261225.md)；Safari 與真實掃描檔待驗。
  - 圖片轉正：在裁切視窗轉任意角度，也能自動找水平線。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/image-straighten-20261225.md)；Safari 與真實照片待驗。
  - 圖片銳利度、色溫、暗角與負片：色溫也適用於影片；新增暖色、冷色與復古三種風格。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/picture-look-20261225.md)；Safari 與真實顯示卡待驗。
  - 第六次盤點：用 286 個常見說法檢查搜尋，補上做得到卻找不到的說法，並說明做不到的事（例如 AVI、下載網路影片、相機 RAW）；14 項候選見[路線圖](docs/05-roadmap.md#2-後續功能候選)。
  - GIF 逐句上字幕：邊看邊加，或使用 SRT、VTT 字幕檔；同時修正換另一個 GIF 後，畫面寫著還有文字、輸出卻沒有字。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/gif-subtitles-20261225.md)；Safari 待驗。
  - 查看檔案資訊：照片（含 HEIC、AVIF）、GIF、影片與聲音的規格和拍攝資訊，可以存成 CSV；同時修正 AVIF 照片有拍攝地點卻顯示「沒有隱私資訊」。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/file-info-20261225.md)；Safari 與真實手機檔案待驗。
  - 照片加上拍攝日期：讀每張照片的拍攝紀錄，寫上自己的日期，可加時間；沒有紀錄的由使用者填。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/photo-date-20261225.md)；Safari 與真實手機照片待驗。
  - 圖片補成正方形或指定比例：不裁切，四周補模糊的畫面、顏色或透明，一次 50 張。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/image-pad-20261225.md)；Safari 與實體手機待驗。
  - PDF 統一紙張大小與插入空白頁：大小不一的頁面都放到 A4 或其他紙上，文字、連結與書籤都保留；合併時可以補空白頁，方便雙面列印。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/pdf-paper-20261225.md)；Safari 與實體手機待驗。
  - 取出 PDF 裡的圖片：拿到原本的照片與插圖，JPEG 是原檔、其他格式的像素不變，透明背景保留。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/pdf-pictures-20261225.md)；Safari 與實體手機待驗。
  - PDF 裁白邊：打開檔案就自動找出四周的空白，也能拖曳或輸入寬度；滿版的封面不裁，掃描檔的黑邊與灰塵會忽略，文字、連結與書籤都保留。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/pdf-crop-20261225.md)；Safari 與實體手機待驗。
  - 統一音量：處理音訊與影片時，可以調成一樣大聲（-16 或 -14 LUFS），不會破音。響度和 ffmpeg 量到的一致，Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/loudness-20261224.md)；影片剪輯、批次處理與合併影片也能用，見[驗收](docs/evidence/video-loudness-20261225.md)。Safari 與實體手機待驗。
  - 影片淡入淡出：開頭漸漸出現、結尾漸漸變暗，聲音與配樂一起；倒轉與重複播放也適用。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/video-fade-20261224.md)；Safari 與實體手機待驗。
  - 合併 GIF：好幾個 GIF 接成一個，也能插入圖片，每一格維持原本的時間；尺寸相同時像素不變。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/gif-merge-20261224.md)；Safari 與實體手機待驗。
  - 影片補滿比例：橫式改直式時不必裁掉左右，四周補上模糊的畫面或單一顏色；轉 GIF 與擷取畫面也適用。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/video-fit-20261224.md)；Safari 與實體手機待驗。
  - GIF 旋轉與翻轉：像素不變，裁切、打碼與文字跟著轉；同時修正影片轉成直的之後，「水平翻轉」變成上下對調。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/gif-turn-20261224.md)；Safari 與實體手機待驗。
  - GIF 剪頭尾：看著每一格的畫面選要留下的部分，畫質不變；轉影片與拆成圖片也適用。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/gif-trim-20261224.md)；Safari 與實體手機待驗。
- **第六輪功能（2026-12-24 起）**：[第四次盤點](docs/05-roadmap.md#已完成2026-12-24-第四次盤點)的 11 項都已完成，Owner 已授權檢查通過後直接合併與發布。
  - GIF 加文字與打碼：不必先轉成影片，可以精準選到某一格，轉影片與拆成圖片也適用；同時修正影片的文字和打碼重疊時，預覽的上下順序和輸出不同。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/gif-cover-20261224.md)；Safari 與實體手機待驗。
  - 查圖片色碼：點一下圖片就知道色碼，放大鏡可以對準像素，也會自動列出主要顏色。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/color-picker-20261224.md)；Safari 與實體手機待驗。
  - QR Code 產生：網址、文字、Wi-Fi 或聯絡人變成 QR Code，可以換顏色與放商標，存成 PNG 或 SVG；編碼自行撰寫，和獨立的編碼器逐格相同。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/qr-code-20261224.md)；實體手機掃描與印刷待驗。
  - PDF 多頁合一：一張紙放 2 到 16 頁、同一頁重複放滿，或排成對折的小冊子；預覽就是輸出的樣子，文字仍可選取。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/pdf-sheets-20261224.md)；實際列印待驗。
  - 縮時影片：播放速度最快 120 倍，1 小時的影片可以變成 1 分鐘；只解碼需要的格。批次處理影片也適用。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/timelapse-20261224.md)；Safari 與實體手機待驗。
  - GIF 拆成圖片：每一格存成 PNG 或 JPEG，挑選要下載的幾格，打包成 ZIP。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/gif-frames-20261224.md)；Safari 與實體手機待驗。
  - 批次轉換音訊：最多 50 段用同一組設定轉檔或壓縮，保留歌名與封面，和批次處理影片共用同一套流程；同時修正 WebKit 核心不能轉換與合併 FLAC。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/audio-batch-20261224.md)；Safari 與實體手機待驗。
  - 影片與音訊分段：依長度、段數、檔案大小或章節時間切成好幾個檔案，直接切開、品質不變；影片也可以選準確切點，改為重新壓縮。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/media-split-20261224.md)；Safari 與實體手機待驗。
  - 影片調色：亮度、對比、飽和度與黑白，預覽直接顯示效果，轉 GIF 與擷取畫面也適用；優先用顯示卡計算。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/video-color-20261224.md)；有顯示卡的電腦、Safari 與實體手機待驗。
  - 圖片邊框與圓角：一次替多張圖片加上圓角、邊框、背景或陰影，也能裁成圓形頭像；圖片浮水印共用同一套批次流程，上限提高到 50 張、合計 200 MB。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/image-frame-20261224.md)；Safari 與實體手機待驗。
  - 自動剪掉停頓：依每段錄音自己的音量找出安靜的地方，一次剪掉，可以逐段還原；影片與音訊都能用。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/remove-silence-20261224.md)；真人錄音、Safari 與實體手機待驗。
- **第五輪功能（2026-12-24 起）**：Owner 選定先補測、修好搜尋，再做[後續功能候選](docs/05-roadmap.md#2-後續功能候選)的前三項，接著做第 4 至 6 項，再做第 7 至 10 項。
  - 批次處理影片：多部影片用同一組設定壓縮、轉檔或取出音訊，可以取消後繼續、只重做失敗的，再打包成 ZIP。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/video-batch-20261224.md)；Safari 與實體手機待驗。
  - LINE 貼圖製作：自動去背（照片找主體、手繪圖去底色）、白色外框與文字，打包成規定尺寸與檔名的 ZIP。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/line-stickers-20261224.md)；實際上傳到 LINE、Safari 與實體手機待驗。
  - 照片換背景：去背後換成單一顏色或自己的照片，主體可以移動與縮放，也能把原本的背景變模糊。同時修正「顯示原圖」時下載會存到原圖。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/cutout-background-20261224.md)；Safari 與實體手機待驗。
  - 影片音量與聲音格式：原本的聲音可調 0–300%，播放預覽就能試聽，畫面不重新壓縮；取出的聲音可存 M4A、Opus 或 WAV。同時修正 5.1 聲道的影片取出聲音時少了人聲。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/video-volume-20261224.md)；Safari 與實體手機待驗。
  - 影片打碼：用方框遮住臉、車牌或畫面的一部分，可以中途換位置，不會自動跟著移動。同時修正轉 GIF 時第一格是黑的。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/video-redact-20261224.md)；Safari 與實體手機待驗。
  - PDF 拆成多份：每幾頁一份，或看縮圖選從哪一頁分開。同時修正擷取頁面會把其他頁的圖片一起帶走。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/pdf-split-20261224.md)；Safari 與實體手機待驗。
  - 拍照轉掃描檔：自動找出紙張並拉正、去陰影，四個角也能自己拖曳，存成一份 PDF 或好幾張 JPEG。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/document-scan-20261224.md)；Safari 與實體手機待驗。
  - PDF 加密碼：打開檔案時要輸入密碼，整份以 AES-256 加密，不加套件。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/pdf-password-20261224.md)；Adobe Acrobat、macOS 預覽程式、Safari 與實體手機待驗。同時修正合併加密的 PDF 時，誤說檔案不完整。
  - 剪掉中間：影片與音訊都能剪掉好幾段，其他部分自動接起來，也能還原；影片可以同時裁切、變速、上字幕、倒轉與配樂。Chromium、Firefox 與 WebKit 核心驗收通過，見[驗收](docs/evidence/cut-middle-20261224.md)；Safari 與實體手機待驗。
  - 接著處理：做好的結果不必下載，直接交給其他工具；Chromium 逐一走過 32 個交接點，Firefox 與 WebKit 各走 4 個，見[驗收](docs/evidence/continue-tool-20261224.md)。
  - 首頁與側欄搜尋：先認出要處理的是影片、圖片、GIF、PDF 還是音訊，不再給不相干的功能；常被搜尋但還做不到的事會直接說明，並列出替代做法，見[驗收](docs/evidence/feature-search-20261224.md)。
  - 補測第三、四輪的 20 項功能：Firefox 與 WebKit 核心都通過。修正 WebKit 裁切影片時畫面被壓扁、壓縮影片時每秒格數不是 30 的檔案大小失準，以及工具載入中拖進來的檔案會消失，見[驗收](docs/evidence/cross-browser-20261224.md)。
- **第三輪功能（2026-12-23 起）**：依[後續功能候選](docs/05-roadmap.md#2-後續功能候選)，Owner 選定先做前三項，接著做第 4 至 6 項，再做第 7 至 10 項。
  - 壓縮 PDF：只縮小裡面的圖片，文字、連結、書籤與表單都保留；三種壓縮程度，可逐頁比較。Chromium 驗收通過，見[驗收](docs/evidence/pdf-compress-20261223.md)；Safari 與實體手機待驗。
  - 圖片打碼：用方框或筆刷遮住臉、車牌與個資，換成色塊或馬賽克，每一處都能調整與復原。Chromium 驗收通過，見[驗收](docs/evidence/image-redact-20261223.md)；Safari 與實體手機待驗。
  - 影片壓到指定大小：輸入 MB 上限，自動決定畫質與解析度，超過就降低後重做。Chromium 驗收通過，見[驗收](docs/evidence/video-target-size-20261223.md)；Safari 與實體手機待驗。
  - 證件照：裁成 1 吋、2 吋、美國簽證或自訂尺寸，可換底色，排滿一張 4 × 6 吋；去背的邊緣也一起改善。Chromium 驗收通過，見[驗收](docs/evidence/id-photo-20261223.md)；Safari、實體手機與實際沖印待驗。
  - PDF 簽名：手寫或放簽名圖，照片會自動去掉白紙，拖到頁面上再下載；其他內容都保留。Chromium 驗收通過，見[驗收](docs/evidence/pdf-sign-20261223.md)；Safari 與實體手機待驗。
  - PDF 加頁碼與浮水印：頁碼可選格式、位置並跳過封面；浮水印可用文字或商標，可指定頁。其他內容都保留。Chromium 驗收通過，見[驗收](docs/evidence/pdf-marks-20261223.md)；Safari 與實體手機待驗。
  - 影片裁切畫面：橫式改直式、正方形或自由調整，直接在預覽上拖曳；轉 GIF 與擷取畫面也能用。Chromium 驗收通過，見[驗收](docs/evidence/video-crop-20261224.md)；Safari 與實體手機待驗。
  - 影片加文字或商標：可放標題、來源或浮水印，整部影片或只在一段時間出現，直接顯示在預覽上。Chromium 驗收通過，見[驗收](docs/evidence/video-mark-20261224.md)；Safari 與實體手機待驗。
  - 影片換配樂：加背景音樂或蓋掉原本的聲音，各自調音量，播放預覽就能試聽；只換配樂時畫面不重新壓縮。Chromium 驗收通過，見[驗收](docs/evidence/video-music-20261224.md)；Safari 與實體手機待驗。
  - 合併音訊：把最多 50 段錄音接成一段，格式不同也可以；可試聽、排序、每段之間留空白，長錄音也能處理。Chromium 驗收通過，見[驗收](docs/evidence/audio-merge-20261224.md)；Safari 與實體手機待驗。
- **第四輪功能（2026-12-24 起）**：依更新後的[後續功能候選](docs/05-roadmap.md#2-後續功能候選)，Owner 選定先做前三項，再做第 4 到 6 項，最後做第 7 到 10 項。
  - 圖片加文字與標註：在截圖或照片上加文字、箭頭、方框、螢光筆與手繪，每一個都能再移動與修改。Chromium 驗收通過，見[驗收](docs/evidence/image-annotate-20261224.md)；Safari 與實體手機待驗。
  - 圖片調色：亮度、對比、飽和度與黑白，直接比較調色前後，可以整批套用。Chromium 驗收通過，見[驗收](docs/evidence/image-adjust-20261224.md)；Safari 與實體手機待驗。
  - PDF 塗黑個資：頁面換成圖片，被塗掉的內容從檔案裡刪除；預設整份都換，避免共用的字型洩漏用過的字。Chromium 驗收通過，見[驗收](docs/evidence/pdf-redact-20261224.md)；Safari 與實體手機待驗。
  - PDF 填寫文字：在頁面上點一下就能填文字、日期、打勾、打叉與圈選；同時修正簽名會被有底色的表單欄位擋住。Chromium 驗收通過，見[驗收](docs/evidence/pdf-fill-20261224.md)；Safari 與實體手機待驗。
  - 影片上字幕：讀 SRT、VTT（含 Big5），或邊播放邊逐句輸入，直接畫在影片上，也能存成 SRT。Chromium 驗收通過，見[驗收](docs/evidence/video-subtitles-20261224.md)；Safari 與實體手機待驗。
  - 照片做成影片：最多 100 張照片依序做成影片，可加配樂、淡入淡出與慢慢放大，輸出前就能播放預覽。Chromium 驗收通過，見[驗收](docs/evidence/photo-video-20261224.md)；Safari 與實體手機待驗。
  - 音訊變速：0.5 到 3 倍，音高不變，產生前就能試聽；處理時可以取消。Chromium 驗收通過，見[驗收](docs/evidence/audio-speed-20261224.md)；Safari 與實體手機待驗。
  - GIF 編輯與轉影片：裁切、變速、倒著播或來回播，也能轉成 MP4 或 WebM。Chromium 驗收通過，見[驗收](docs/evidence/gif-edit-20261224.md)；Safari 與實體手機待驗。
  - 圖片分割：切成九宮格或其他格數，或把長截圖切成多張並避開文字。Chromium 驗收通過，見[驗收](docs/evidence/image-split-20261224.md)；Safari 與實體手機待驗。
  - 影片倒轉與重複播放：倒著播、播完再倒回來，或重複最多 10 次，聲音跟著倒轉；分批處理，長片不會占滿記憶體。Chromium 驗收通過，見[驗收](docs/evidence/video-reverse-20261224.md)；Safari 與實體手機待驗。
- **合併影片（2026-12-23）**：把最多 30 部影片依序接成一部 MP4 或 WebM，尺寸、方向、影格率與聲音規格不同也可以；可排序、選輸出尺寸與畫質、留黑邊或裁切。Chromium 驗收通過，見[驗收](docs/evidence/video-merge-20261223.md)；Safari 與實體手機待驗。
  - 合併時可以剪掉每部的頭尾：在有畫面的時間軸上拖曳、輸入秒數，或用目前畫面當起點與終點，見[驗收](docs/evidence/video-merge-trim-20261223.md)。
  - 規格相同時預設直接接合，不重新壓縮；不能時說明是哪一部、為什麼，見[驗收](docs/evidence/video-merge-copy-20261223.md)。
- **全面檢查介面與文字（2026-12-23）**：規則寫進[介面規範](docs/04-ui-design-system.md)，見[驗收](docs/evidence/ux-review-20261223.md)。
  - 開始、取消、下載集中到畫面底部的操作列，不必捲到最後才按得到；每個工具的位置與寫法一致。
  - 模式切換支援方向鍵；圖片、PDF、浮水印等清單都能清空，圖片與 PDF 清單可依檔名排序。
  - 去背選好照片就自動開始；圖片修整與去背按一次就下載；音訊可以先試聽選取的片段。
  - 影片、GIF 改了設定後不會再把舊結果當成新的；圖片輸出比原檔大時說明原因。
  - 錯誤訊息全部改成中文說明，並寫出可以怎麼做。
- **第二輪功能（2026-12-22 起）**：依[後續功能候選](docs/05-roadmap.md#2-後續功能候選)依序進行。
  - 圖片自由裁切：每張可以自己選範圍，提供常用比例與證件照尺寸，也能套用到相同尺寸的圖片。
  - 音訊可輸出 M4A 或 Opus，並預估檔案大小；長錄音分段處理。
  - PDF 可看著縮圖逐頁旋轉、刪除與排序，也能混合多份檔案。縮圖使用新增的 PDF.js（Apache-2.0）。
  - PDF 可轉成 JPEG 或 PNG：選頁碼與解析度，多頁打包 ZIP，表單內容與註解也會畫出來。
  - 新首頁列出全部 27 個功能，可以直接點、搜尋，或先放檔案再選；側欄改成 5 類。分類規則見[系統設計](docs/03-system-design.md#首頁與功能分類)。
  - 影片的次要設定改成收合，標題旁顯示目前的值；手機上「開始」按鈕從 2,238 px 提前到 1,373 px，見[驗收紀錄](docs/evidence/video-settings-20261222.md)。
  - 剪影片預設維持原畫質、原解析度與原影格率，不再壓到 60% 和 720p；只剪結尾時直接複製，畫質完全不變，見[實測](docs/evidence/video-trim-quality-20261222.md)。
  - 修正：瀏覽器解不開的影片會輸出全黑畫面、錄製失敗時會給空檔案，卻都顯示「處理完成」；現在會說明原因，見[驗收](docs/evidence/video-undecodable-20261222.md)。
  - 變速改成逐格處理：電腦忙碌時不再漏格，也不必等影片播完；聲音保留音高，見[驗收](docs/evidence/video-speed-20261222.md)。
  - 檢查當天新增的全部內容，修正 8 項：照片方向與相同尺寸判斷、影片中止後的錯誤、沒有長度資訊的錄影無法裁切、SVG 小座標系變形、波形拖到結尾無法輸出、ZIP 同名檔案、PDF 轉圖片的提示，以及商標讀取中就能套用。
  - 圖片處理完後，卡片與下載按鈕會標示輸出格式（例如「輸出 PNG」「下載 PNG」），不再只看得到原檔的副檔名。
  - 圖片浮水印可放自己的圖片或商標（PNG、SVG、JPEG、WebP）；修正斜向平鋪時長文字互相重疊。
  - 多張圖片可拼成長圖、並排或格子，聊天與網頁截圖重複的部分會自動接合。
  - 多張圖片可合成 GIF：排序、每張停留時間、尺寸、留邊或裁切、透明背景與重播次數。
  - 改設定後，卡片會標示下載的是先前的結果，並提供「重新處理」。
  - 在 WebKit（Safari 核心）與 Firefox 測試所有工具，修正 WebP 輸出、M4A 與影片音軌的時間問題，見[跨瀏覽器驗收](docs/evidence/cross-browser-20261222.md)。

- **第一輪介面與功能改善（2026-12-22）**：[功能盤點與後續候選](docs/05-roadmap.md)。Chromium、Firefox 與 WebKit 核心測試通過，尚未在 Safari 與實體手機驗證。
  - 圖片可指定每張上限 KB，或指定最長邊、寬、高、百分比。
  - 檔案可拖到頁面任何位置或直接貼上；切換工具不會清掉檔案與結果；不能加入的檔案會說明原因。
  - 介面改用一般用語，補齊文字對比、44 px 觸控高度與手機版面。
  - 修正：離線時圖片修整、去背與圖片轉 PDF 無法使用；SVG 不能輸入；清除隱私資訊後照片變橫、偏色，以及動態照片的附加影片沒有清除。

- **參考可商用工具補強七項功能（2026-12-22）**：只取用公開說明裡的功能方向，程式、圖示與文案都是自行撰寫，[參考對象與界線](docs/03-system-design.md#功能參考來源與界線)。
  - SVG 可單獨開關最佳化選項、設定小數位數，並顯示 gzip 後大小與前後比對。
  - GIF 可指定目標大小，或自訂寬度、顏色數、影格數與容許誤差。
  - Favicon 產生完整圖示組、`site.webmanifest`、可貼上的 HTML 與平台預覽。
  - 音訊可在波形上選取區間，加淡入淡出、調整音量或倒轉。
  - 側欄工具分成三組並可搜尋，每個工具有自己的網址。
  - 開啟過一次後可離線使用。
  - 影片在 1x 速度且瀏覽器支援時直接轉檔，不必等影片播放完；其他情況沿用即時錄製。
  - 已部署（[CI 與部署](https://github.com/frobel0520/media-craft/actions/runs/50951925014)）。正式站以 Chromium 在 375 px 與 1280 px、淺色與深色複驗通過；影片轉檔與斷網使用只驗 1280 px 淺色。Safari、Firefox 與手機實機待驗。

- **修正兩個既有問題（2026-12-22）**：SVG 的短標籤後面接中文或表情符號時清理會當掉；WASM 核心沿用固定網址並快取一年，回訪者更新後可能用到舊檔。

- **第三方授權聲明（2026-12-22）**：網站頁尾連到授權頁，內容由 `npm run licenses` 依 `package-lock.json` 產生，CI 檢查是否一致。

- **影片壓縮與轉檔工作台升級（2026-12-21）**：新增 FlexClip 風格的目標壓縮比例（10%–95% 滑桿與快速預設，即時估算輸出大小與位元率）、擴充輸入與輸出格式（輸出支援 MP4 H.264、WebM VP9/VP8/AV1、MKV H.264/VP9，依瀏覽器 `MediaRecorder` 能力自動偵測）、解析度（含 360p）與 FPS（30/24/15）、時間區間裁切、播放變速（0.5x–2x）、90° 旋轉與水平／垂直翻轉、零外部相依影片轉 GIF（GIF89a），並讓無損 WAV 抽離與封面擷取分別套用裁切／旋轉設定。單元與元件測試通過；正式站與手機實機待驗。

- 圖片去背功能分支已完成本機主體分離、擦除／還原筆刷與透明 PNG 輸出。合成圖已通過 375 px 觸控模擬和 1280 px 滑鼠驗收，正式站與手機實機待驗。[模型與限制](docs/03-system-design.md#圖片去背)

- 圖片修整、批次文字浮水印、PDF 合併與擷取、圖片轉 PDF 已上線。12/14 以合成檔在正式站 375 px 觸控模擬與 1280 px 滑鼠驗收通過，手機實機待驗。[下載與內容讀回](docs/evidence/media-live-20261214.md)

- **線上正式站**：https://media-craft.pages.dev（100% 純靜態 Cloudflare Pages，無 Pages Functions middleware，享免費無上限靜態請求與頻寬；由 Harbor 監控在線健康燈號、CI 狀態與開發進度）。
- **核心引擎（Rust + WebAssembly）**：
  - `crates/media-core`（`#![forbid(unsafe_code)]`，零外部相依，`cargo test` **47/47**、`cargo clippy -- -D warnings` **0 警告**）：
    - 8 種圖片格式偵測與標頭尺寸解析（JPEG / PNG / WebP / AVIF / GIF / BMP / SVG / ICO）。
    - TIFF/EXIF/GPS 隱私掃描與 JPEG/PNG/WebP 無損二進位去 EXIF。
    - 純 Rust 編碼器：24-bit Windows BMP、PNG-in-ICO（`≤ 256px`）、16-bit PCM WAV、IEEE 802.3 CRC-32 ZIP。
    - SVG 安全清理與最佳化（`svg.rs`），已透過 [PR #13](https://github.com/frobel0520/media-craft/pull/13) 合併並部署。
  - `crates/media-wasm`：極輕量 `wasm32-unknown-unknown` 執行檔，透過專屬 Web Worker 執行。
- **Web 工作台與視覺系統（`web/`）**：
  - **GCP × iOS 視覺設計系統**（見 [`docs/04-ui-design-system.md`](docs/04-ui-design-system.md)）：`系統 / 淺色 / 深色` 三段式主題切換（預設跟隨系統）、多彩科技光圈（Prismatic Tech Aperture）Brand Icon 與全套書籤／主畫面縮圖（`favicon.svg`、`apple-touch-icon.png`、`icon-512.png`、`site.webmanifest`）。
  - **Canva × Photoshop 工作台骨架**：單層 `56px` 毛玻璃上方欄＋可收合左側導覽欄（桌面展開 `232px` / 窄軌 `72px`、行動版滑出抽屜）。
  - **圖片工作台**：支援 **8 種輸入**（JPEG/PNG/WebP/AVIF/GIF/BMP/SVG/ICO）與 **6 種輸出**（WebP/JPEG/PNG/AVIF/BMP/ICO）、品質滑桿、最大寬度縮放、純無損去 EXIF、Before/After 拉桿對比、批次 ZIP 下載。
  - **影片壓縮與轉檔工作台**：支援多容器輸入（MP4/MOV/WebM/MKV/OGV/3GP/M4V，依瀏覽器解碼支援），提供按比例壓縮（%）或指定位元率、MP4 / WebM（VP9・VP8・AV1）/ MKV 本地轉檔、片段裁切、變速、旋轉翻轉、影片轉 GIF（GIF89a）、Rust WASM 抽離無損 WAV 音訊與時間軸封面擷取。
- **效能與安全驗收通過**：
  - 本機 Headless Chrome 實測通過（見 [`docs/evidence/perf-20261120.md`](docs/evidence/perf-20261120.md)）。
  - 正式網址（`https://media-craft.pages.dev`）HTTP 安全標頭（`_headers` 全數生效）與 7 次清快取線上 Web Vitals 驗收通過（LCP `p50=336ms / p95=460ms`、CLS `0.0004`、TBT `p50=0ms / max=2ms`、WASM `7/7` 就緒、第三方請求與 CSP 違規皆為 `0`，見 [`docs/evidence/live-audit-20261120.md`](docs/evidence/live-audit-20261120.md)）。

## 待辦

- [x] 【Owner 決定】2026-12-22 決定保留所有權利：新增 [`LICENSE`](LICENSE)，並移除 `Cargo.toml` 的 MIT 標示。
- [ ] 【中】12/22 的功能在實體手機（iOS Safari、Android Chrome）與桌面 Safari 複驗一次；Chromium、Firefox 與 WebKit 核心已通過。
- [x] 【中】正式網址（`https://media-craft.pages.dev`）實測效能與安全標頭核對（已完成，見 [`docs/evidence/live-audit-20261120.md`](docs/evidence/live-audit-20261120.md)）。
- [x] 【中】UI 視覺定調與工作台骨架（GCP × iOS 設計系統、系統預設主題、多彩科技光圈 Icon、Canva × Photoshop 單層頂欄與可收合側邊欄）。
- [x] 【中】圖片轉檔格式擴充（8 輸入 × 6 輸出）與影片轉檔工作台方案 A（MP4/WebM/MOV/OGV → WebM/MP4/WAV/封面圖）。
- [x] 【中】圖片工作台進階編輯（智慧置中裁切比例、90° 旋轉與水平／垂直翻轉、自訂輸出檔名規則、批次進度條與中止鈕）。
- [x] 【中】圖片批次保留原檔名與失敗後重試已合併（[PR #23](https://github.com/frobel0520/media-craft/pull/23)，合併提交 `d201b75`，[CI 與部署](https://github.com/frobel0520/media-craft/actions/runs/45381455434) 成功），見[圖片批次回復驗收](docs/evidence/image-batch-recovery-20261124.md)；正式站 Chromium 已複驗，實體手機待驗。
- [x] 【低】Favicon／PWA 圖示組產生器（已合併，見 [圖示驗收](docs/evidence/favicon-pwa-20261123.md)）。
- [x] 【低】SVG 清理工作台：[正式部署](https://github.com/frobel0520/media-craft/actions/runs/45103253934) 成功，Rust 單元測試與 Clippy 由 CI 通過。2026-11-24 正式站 Chromium（375px、1280px）確認可預覽與下載，輸出可重新解析、保留 viewBox、移除中繼資料及外部引用；預覽 0 外部請求、0 CSP 違規，兩種寬度均無橫向溢出。另見[2026-11-23 正式站驗證](docs/evidence/svg-production-20261123.md)，涵蓋腳本與事件屬性清理及單一小檔耗時。WASM 由約 74 KB 增為約 94 KB。
- [x] 【低】站內 0 成本 SEO 與 AI 搜尋優化（已合併，見 [SEO 驗收](docs/evidence/static-seo-20261123.md)）。
- [x] 【低】前端補齊自動化單元／元件測試（Vitest）並納入 CI（已合併，見 [Vitest 驗收](docs/evidence/web-vitest-ci-20261123.md)）。
- [x] 【低】GIF 最佳化已合併（[PR #18](https://github.com/frobel0520/media-craft/pull/18)，合併提交 `52481fa`，[CI 與部署](https://github.com/frobel0520/media-craft/actions/runs/45520788706) 成功），影格、透明與播放時間驗證見 [GIF 驗收](docs/evidence/gif-optimize-20261123.md)；正式站 Chromium 已複驗透明、影格與時序，實體手機待驗。
- [x] 【低】音訊區間試聽與 WAV 匯出已合併（[PR #19](https://github.com/frobel0520/media-craft/pull/19)，合併提交 `b180dfb`，[CI 與部署](https://github.com/frobel0520/media-craft/actions/runs/45326891372) 成功），見[音訊剪輯驗收](docs/evidence/audio-clip-20261123.md)；正式站 Chromium 已複驗試聽、WAV 與 27.47 MiB 大檔，實體手機待驗。

## 暫緩

- 商店上架與營收：Owner 2026-12-22 決定列為長遠目標，現階段以強化功能為主。順序、費用、缺口與界線見[路線圖](docs/05-roadmap.md#3-長遠目標上架與營收暫緩)。
- HEIC 本機解碼：Owner 2026-11-28 決定先不做。Chromium 原生解碼不可行；可行做法是按需載入 `libheif-js` WASM 版，但需先決定 LGPL-3.0 義務與 HEVC 專利立場。評估與候選比較見 [HEIC 可行性評估](docs/evidence/heic-feasibility-20261126.md)，恢復時從該文件的「是否達到實作前提」開始。

## 限制

- 尚未完成實體手機（iOS Safari / Android Chrome）大圖／影片批次處理實測。
- 清除隱私資訊只用合成樣本驗證過，待用實際手機照片（含動態照片與 HDR）複驗。
- 影片只能處理瀏覽器播得動的檔案（AVI 等容器通常不行）；可用的輸出格式依瀏覽器的 WebCodecs 與 `MediaRecorder` 而定。
- 瀏覽器解不開的影片（例如沒有 HEVC 支援時的 iPhone 影片）只能取出音訊，畫面上會說明原因。Safari 的影片變速待實機確認，變速後的聲音待實際試聽。
- `crates/media-core` 維持零外部相依；若未來模組（如 HEIC 或 FFmpeg.wasm）需引入外部相依，須先於 `docs/03-system-design.md` 記錄體積、授權與安全評估。已用合成 HEIC 確認目前 Chromium 的原生 Worker 解碼不支援該樣本，候選解碼器尚待選型。[可行性證據](docs/evidence/heic-feasibility-20261126.md)
