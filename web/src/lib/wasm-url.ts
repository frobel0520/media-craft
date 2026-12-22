/** 組出帶內容版本的 WASM 網址，讓長期快取在核心更新後失效。 */
export function buildWasmUrl(baseUrl: string, pageUrl: string, version: string): string {
  const url = new URL(`${baseUrl}wasm/media_wasm.wasm`, pageUrl);
  url.searchParams.set('v', version);
  return url.href;
}
