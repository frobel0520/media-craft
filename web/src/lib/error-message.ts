/**
 * 給使用者看的錯誤說明。自己寫的說明都是中文，直接顯示；
 * 瀏覽器丟出來的英文訊息看不懂也沒辦法處理，改用 `fallback`。
 */
export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && /[一-鿿]/.test(error.message) ? error.message : fallback;
}
