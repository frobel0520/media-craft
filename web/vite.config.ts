import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { featurePagesPlugin } from './feature-pages/plugin';
import { offlinePlugin } from './service-worker/plugin';

/**
 * public/ 內的檔名不會被 Vite 加上雜湊，但 _headers 把 /wasm/* 設為一年 immutable。
 * 用檔案內容產生版本字串接在網址後面，核心一更新，回訪者就會取得新檔。
 */
function readWasmVersion(name: string): string {
  const wasmPath = fileURLToPath(new URL(`./public/wasm/${name}`, import.meta.url));
  if (!existsSync(wasmPath)) return 'missing';
  return createHash('sha256').update(readFileSync(wasmPath)).digest('hex').slice(0, 12);
}

const wasmVersion = readWasmVersion('media_wasm.wasm');
const videoWasmVersion = readWasmVersion('media_video.wasm');

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? './',
  plugins: [react(), featurePagesPlugin(), offlinePlugin({ 'wasm/media_wasm.wasm': wasmVersion, 'wasm/media_video.wasm': videoWasmVersion })],
  define: {
    __WASM_VERSION__: JSON.stringify(wasmVersion),
    __VIDEO_WASM_VERSION__: JSON.stringify(videoWasmVersion),
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
