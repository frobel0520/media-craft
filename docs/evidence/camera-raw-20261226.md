# 驗收：相機 RAW 轉 JPG

日期：2026-12-26

## 範圍

- 新增「相機 RAW 轉 JPG」：取出相機拍照時存在 RAW 裡的 JPEG，一次最多 500 張，可以選要不要保留拍攝時間、相機與曝光。
- 收照片的工具（壓縮、轉檔、證件照、拼貼、圖片轉 PDF 等）都能直接加入 RAW。
- 「看照片的拍攝資訊」列出 RAW 的紀錄、裡面照片的大小與拍攝地點；「照片依拍攝日期改名」讀得到 RAW 的拍攝時間。
- 首頁搜尋「raw 轉 jpg」「cr2」「nef 轉檔」「相機照片打不開」找得到；「raw 調色」「lightroom」說明不能調整 RAW 的原始資料。

## 檢查

用公開的相機樣本 38 個檔案檢查，包含 14 個廠牌（只在本機量測，不放進 repo；測試用程式組出的檔案結構）：

| 結果 | 檔案數 | 相機 |
| --- | --- | --- |
| 完整大小的照片 | 15 | Canon 600D、70D、R3、R8；Nikon D70、D70s、D810、D5100；Sony A7M4；Pentax K-1 II、K-x、Q-S1；Samsung NX1、NX3000；Sigma dp1 Quattro |
| 較小的照片 | 17 | Sony A100、A5000、A7M3；Canon 10D、350D；Fujifilm、Panasonic、Olympus、Leica、Ricoh、DJI 的樣本 |
| 沒有照片，說明原因 | 6 | LG Nexus 5X、Olympus C8080（只有 160 × 120 的縮圖）、Sigma SD10、Kodak、一個不完整的 RW2、一個格式測試檔 |

- 16 個檔案可以和 `exiftool` 取出的同一張照片比較，解碼後每個像素相同。
- 取出的 32 張裡，`exiftool` 找不到位置、機身與鏡頭序號、擁有者、廠牌自己的資料；檔案結構檢查通過。
- 直拍的 3 張方向正確。位置讀數和 `exiftool` 相同。
- 相機設成 Adobe RGB 的照片（Sony A7M3）：補上的描述檔和規格算出的顏色一致；Chromium 顯示的平均顏色和 LittleCMS 換算的差不到 0.1。沒有描述檔時會偏淡。
- 每個檔案找照片只要 1–47 毫秒；7 張共 270 MB，從選檔到列出不到 1 秒。整片都是 FF 的 200 MB 檔案也只要 25 毫秒。
- Chromium、Firefox、WebKitGTK 打包的 ZIP，每張照片逐位元組相同。
- Chromium 與 Firefox 1280、375 px，WebKitGTK 1280、447 px：沒有橫向捲動，沒有對外連線，主控台沒有錯誤。
- 壓縮圖片、圖片轉 PDF、製作證件照在 Chromium、Firefox 與 WebKitGTK 直接加入 RAW 都能處理。

驗收時修正：

- Firefox 顯示不出縮圖，其他工具也打不開取出的照片：檔案第一塊只有 2 個位元組時，Firefox 認不出是 JPEG，改成把前面的說明接成一塊。
- 有些 Pentax 與 Ricoh 的照片放在檔案最後，沒有結束標記，原本會找不到。
- 首頁放入 RAW 時，「相機 RAW 轉 JPG」排在第一個。

## 已知限制

- 不解 RAW 本身，不能重新調整曝光或白平衡；照片是相機處理好的樣子。
- 有些相機只存較小的照片，畫面會說明；Canon 舊的 CRW 不知道原本多大，不會提醒。
- 手機的 DNG 常常沒有另外存照片，這種打不開。
- iPhone ProRAW、Hasselblad 與 Phase One 沒有樣本，還沒驗；真的 Safari 與手機也還沒驗。
