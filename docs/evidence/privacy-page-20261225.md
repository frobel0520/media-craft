# 驗收：檔案與隱私頁

日期：2026-12-25

頁尾新增「檔案與隱私」（`/privacy/`）。每一句都對照程式或正式站的回應，沒有查到根據的不寫。

| 頁面上的說法 | 根據 |
|---|---|
| 檔案不會上傳，瀏覽器只能向本站讀取 | 正式站回應的 CSP 有 `connect-src 'self'`、`form-action 'self'`；網站只有靜態檔案，沒有 Functions |
| 不用 Cookie | 程式沒有使用 `document.cookie`；正式站首頁的回應沒有 `Set-Cookie` |
| 沒有流量分析或追蹤程式 | 正式站首頁只載入一支本站的程式；CSP 的 `script-src` 不允許其他網站的程式 |
| 瀏覽器裡存了主題、側欄、最近用過的功能名稱 | `App.tsx` 與 `recent-features.ts` 是唯一使用 `localStorage` 的地方，沒有使用 IndexedDB |
| 網頁本身的檔案會留著 | `service-worker/sw.js` 的兩個快取 |
| 連線錯誤可能回報給 Cloudflare | 正式站回應有 Cloudflare 加上的 `NEL` 與 `Report-To`，`success_fraction` 是 0，只回報失敗 |

- 375 px 沒有左右捲動；從頁尾打開、再回到首頁正常。
- 這一頁列入 `sitemap.xml` 與 `llms.txt`，不放進離線快取。

## 沒有處理

- 這是事實說明，不是律師寫的隱私權政策。
- 沒有聯絡方式。要公開哪些由 Owner 決定。
