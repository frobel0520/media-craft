import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

const LARGE_FILE_BYTES = 2 * 1024 * 1024;

/** 不需要離線使用，或不能直接當成網頁資源讀取的檔案。 */
const SKIPPED = /^(_headers|index\.html|sw\.js|robots\.txt|sitemap\.xml|llms\.txt|og-.*|icon-maskable-.*|(licenses|privacy)\/.*)$/;

/** 每個功能自己的頁面，內容和首頁一樣（見 `feature-pages/plugin.ts`），離線時用快取裡的首頁代替。 */
const PAGE = /^([a-z-]+)\.html$/;

/** 數量多但很少用到（PDF 沒有內嵌字型時的字元對照表），用到才下載。 */
const RARELY_USED = /\.bcmap$/;

export interface OfflineManifest {
  version: string;
  /** 功能頁的網址，不含 .html。 */
  pages: string[];
  precache: string[];
  onDemand: string[];
}

function listFiles(root: string, folder = ''): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    return entry.isDirectory() ? listFiles(root, path) : [path];
  });
}

/** 依實際輸出檔產生清單；任何檔案內容、安全標頭或 worker 本身改變，版本都會跟著變。`versions` 是網址要帶版本的檔案。 */
export function buildOfflineManifest(outDir: string, workerSource: string, versions: Readonly<Record<string, string>>): OfflineManifest {
  const hash = createHash('sha256').update(workerSource);
  const manifest: OfflineManifest = { version: '', pages: [], precache: ['./'], onDemand: [] };
  for (const path of listFiles(outDir).sort()) {
    if (path === 'sw.js') continue;
    const content = readFileSync(join(outDir, path));
    hash.update(`${path}\0`).update(createHash('sha256').update(content).digest());
    if (SKIPPED.test(path)) continue;
    const page = PAGE.exec(path)?.[1];
    if (page) {
      manifest.pages.push(page);
      continue;
    }
    // 主程式以帶版本的網址讀取核心，快取要用同一個網址才對得到。
    const url = versions[path] ? `${path}?v=${versions[path]}` : path;
    (content.byteLength > LARGE_FILE_BYTES || RARELY_USED.test(path) ? manifest.onDemand : manifest.precache).push(url);
  }
  manifest.version = hash.digest('hex').slice(0, 12);
  return manifest;
}

export function offlinePlugin(versions: Readonly<Record<string, string>>): Plugin {
  let outDir = '';
  return {
    name: 'media-craft-offline',
    apply: 'build',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    closeBundle() {
      const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
      const manifest = buildOfflineManifest(outDir, source, versions);
      writeFileSync(join(outDir, 'sw.js'), source.replace('self.__MEDIA_CRAFT_MANIFEST__', JSON.stringify(manifest, null, 2)));
    },
  };
}
