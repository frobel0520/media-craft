/** 組出帶內容版本的 WASM 網址，讓長期快取在內容更新後失效。 */
export function buildWasmUrl(baseUrl: string, pageUrl: string, version: string, file = 'media_wasm.wasm'): string {
  const url = new URL(`${baseUrl}wasm/${file}`, pageUrl);
  url.searchParams.set('v', version);
  return url.href;
}

/** 目前這一版核心的網址。所有工具都要用這個，離線快取只存有版本的網址。 */
export function currentWasmUrl(): string {
  return buildWasmUrl(import.meta.env.BASE_URL, window.location.href, __WASM_VERSION__);
}

/** 影片去雜訊用的那一份，需要 SIMD，所以和核心分開。 */
export function videoWasmUrl(): string {
  return buildWasmUrl(import.meta.env.BASE_URL, window.location.href, __VIDEO_WASM_VERSION__, 'media_video.wasm');
}
