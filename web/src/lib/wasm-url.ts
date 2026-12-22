/** 組出帶內容版本的 WASM 網址，讓長期快取在核心更新後失效。 */
export function buildWasmUrl(baseUrl: string, pageUrl: string, version: string): string {
  const url = new URL(`${baseUrl}wasm/media_wasm.wasm`, pageUrl);
  url.searchParams.set('v', version);
  return url.href;
}

/** 目前這一版核心的網址。所有工具都要用這個，離線快取只存有版本的網址。 */
export function currentWasmUrl(): string {
  return buildWasmUrl(import.meta.env.BASE_URL, window.location.href, __WASM_VERSION__);
}
