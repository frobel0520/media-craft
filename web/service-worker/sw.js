/*
 * media-craft 離線快取。建置時由 plugin.ts 填入 MANIFEST。
 *
 * - precache：安裝時一次存好，沒有網路也能開啟並使用。
 * - onDemand：去背引擎與模型合計近 20 MB，以及少用的 PDF 字元對照表，第一次用到才下載並保留。
 * - 首頁與功能頁（/crop-image）一律先向網路要最新版，連不上或太慢才用快取裡的首頁，程式會照網址打開功能。
 * - 新版 worker 等所有分頁關閉後才接手；還開著的舊分頁可以繼續用舊檔案。
 */
const MANIFEST = self.__MEDIA_CRAFT_MANIFEST__;
const APP_CACHE = `media-craft-app-${MANIFEST.version}`;
const LARGE_CACHE = 'media-craft-large';
const NAVIGATION_TIMEOUT_MS = 4000;

const toUrl = (path) => new URL(path, self.registration.scope).href;
const home = toUrl('./');
const pages = new Set([home, ...MANIFEST.pages.map(toUrl)]);
const precached = new Set(MANIFEST.precache.map(toUrl));
const onDemand = new Set(MANIFEST.onDemand.map(toUrl));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) =>
      // no-cache：向伺服器確認過才採用，避免把瀏覽器裡的舊檔存成新版。
      cache.addAll([...precached].map((url) => new Request(url, { cache: 'no-cache' }))),
    ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('media-craft-app-') && name !== APP_CACHE) await caches.delete(name);
      }
      const large = await caches.open(LARGE_CACHE);
      for (const request of await large.keys()) {
        if (!onDemand.has(request.url)) await large.delete(request);
      }
      await self.clients.claim();
    })(),
  );
});

async function openPage(request) {
  const cached = await caches.open(APP_CACHE).then((cache) => cache.match(home, { ignoreVary: true }));
  if (!cached) return fetch(request);
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(cached), NAVIGATION_TIMEOUT_MS);
  });
  const network = fetch(request).then(
    (response) => (response.status >= 500 ? cached : response),
    () => cached,
  );
  const response = await Promise.race([network, timeout]);
  clearTimeout(timer);
  return response;
}

async function fromCache(request, cacheName, store) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request.url, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (store && response.status === 200) {
    // 空間不足時照樣能用，只是下次要重新下載。
    await cache.put(request.url, response.clone()).catch(() => undefined);
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.hash = '';
  if (request.mode === 'navigate') {
    url.search = '';
    if (pages.has(url.href)) event.respondWith(openPage(request));
    return;
  }
  if (precached.has(url.href)) event.respondWith(fromCache(request, APP_CACHE, false));
  else if (onDemand.has(url.href)) event.respondWith(fromCache(request, LARGE_CACHE, true));
});
