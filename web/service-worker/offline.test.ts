import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildOfflineManifest } from './plugin';

const SCOPE = 'https://example.com/';
const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
const VERSIONS = { 'wasm/media_wasm.wasm': 'abc', 'wasm/media_video.wasm': 'def' };

describe('buildOfflineManifest', () => {
  let dir: string;
  const put = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'offline-'));
    put('index.html', '<html>');
    put('_headers', '/*');
    put('assets/index-a.js', 'app');
    put('assets/model-a.onnx', Buffer.alloc(3 * 1024 * 1024));
    put('assets/UniCNS-a.bcmap', 'characters');
    put('wasm/media_wasm.wasm', 'core');
    put('wasm/media_video.wasm', 'video');
    put('licenses/index.html', 'license');
    put('privacy/index.html', 'privacy');
    put('crop-image.html', '<html>');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('separates large files and uses the versioned addresses of the WASM files', () => {
    const manifest = buildOfflineManifest(dir, 'worker', VERSIONS);
    expect(manifest.precache).toEqual(['./', 'assets/index-a.js', 'wasm/media_video.wasm?v=def', 'wasm/media_wasm.wasm?v=abc']);
    expect(manifest.onDemand).toEqual(['assets/UniCNS-a.bcmap', 'assets/model-a.onnx']);
    // 功能頁不另外存，離線時用首頁代替。
    expect(manifest.pages).toEqual(['crop-image']);
  });

  it('changes version with any file or the worker, and only then', () => {
    const version = (worker = 'worker') => buildOfflineManifest(dir, worker, VERSIONS).version;
    const first = version();
    put('sw.js', 'previous output');
    expect(version()).toBe(first);
    expect(version('worker 2')).not.toBe(first);
    put('_headers', '/* changed');
    expect(version()).not.toBe(first);
  });
});

type Handler = (event: Record<string, unknown>) => void;

/** 用最小的 Cache Storage 執行真正的 sw.js。 */
function startWorker(fetchImpl: (request: Request | string) => Promise<Response>) {
  const stores = new Map<string, Map<string, Response>>();
  const urlOf = (request: Request | string) => (typeof request === 'string' ? request : request.url);
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    return {
      match: async (request: Request | string) => store.get(urlOf(request))?.clone(),
      put: async (request: Request | string, response: Response) => void store.set(urlOf(request), response),
      delete: async (request: Request | string) => store.delete(urlOf(request)),
      keys: async () => [...store.keys()].map((url) => ({ url })),
      addAll: async (requests: Request[]) => {
        for (const request of requests) store.set(request.url, await fetchImpl(request));
      },
    };
  };
  const caches = { open, keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name) };
  const handlers = new Map<string, Handler>();
  const self = {
    __MEDIA_CRAFT_MANIFEST__: { version: 'v2', pages: ['crop-image'], precache: ['./', 'assets/app.js'], onDemand: ['assets/model.onnx'] },
    registration: { scope: SCOPE },
    clients: { claim: async () => undefined },
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
  };
  new Function('self', 'caches', 'fetch', source)(self, caches, fetchImpl);

  const lifecycle = async (type: 'install' | 'activate') => {
    let work: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ waitUntil: (promise: Promise<unknown>) => (work = promise) });
    await work;
  };
  /** 回傳 null 代表 worker 不處理，交給瀏覽器。 */
  const request = (path: string, { mode = 'cors', method = 'GET' } = {}): Promise<Response> | null => {
    let response: Promise<Response> | null = null;
    handlers.get('fetch')!({
      request: { url: new URL(path, SCOPE).href, mode, method },
      respondWith: (value: Promise<Response>) => (response = value),
    });
    return response;
  };
  return { stores, open, lifecycle, request };
}

describe('service worker', () => {
  afterEach(() => void vi.useRealTimers());

  const online = (body: string) => vi.fn(async (_request: Request | string) => new Response(body));

  it('serves the app from the cache when the network is gone', async () => {
    const network = online('v2');
    const worker = startWorker(network);
    await worker.lifecycle('install');
    network.mockRejectedValue(new TypeError('offline'));
    expect(await (await worker.request('/#gif', { mode: 'navigate' }))!.text()).toBe('v2');
    expect(await (await worker.request('/crop-image?from=x', { mode: 'navigate' }))!.text()).toBe('v2');
    expect(await (await worker.request('/assets/app.js'))!.text()).toBe('v2');
  });

  it('prefers the network for the page so a new release shows up at once', async () => {
    const network = online('v2');
    const worker = startWorker(network);
    await worker.lifecycle('install');
    network.mockImplementation(async () => new Response('v3'));
    expect(await (await worker.request('/?from=x', { mode: 'navigate' }))!.text()).toBe('v3');
    network.mockImplementation(async () => new Response('broken', { status: 503 }));
    expect(await (await worker.request('/', { mode: 'navigate' }))!.text()).toBe('v2');
  });

  it('falls back to the cached page when the network hangs', async () => {
    const network = online('v2');
    const worker = startWorker(network);
    await worker.lifecycle('install');
    network.mockImplementation(() => new Promise<Response>(() => undefined));
    vi.useFakeTimers();
    const response = worker.request('/', { mode: 'navigate' })!;
    await vi.advanceTimersByTimeAsync(4000);
    expect(await (await response).text()).toBe('v2');
  });

  it('downloads large files once and never stores a failed download', async () => {
    const network = online('model');
    const worker = startWorker(network);
    network.mockResolvedValueOnce(new Response('nope', { status: 404 }));
    expect((await worker.request('/assets/model.onnx'))!.status).toBe(404);
    await worker.request('/assets/model.onnx');
    await worker.request('/assets/model.onnx');
    expect(network).toHaveBeenCalledTimes(2);
  });

  it('removes only its own outdated entries on activation', async () => {
    const worker = startWorker(online('v2'));
    await worker.open('media-craft-app-v1');
    await worker.open('someone-else');
    const large = await worker.open('media-craft-large');
    await large.put(`${SCOPE}assets/model.onnx`, new Response('keep'));
    await large.put(`${SCOPE}assets/old-model.onnx`, new Response('drop'));
    await worker.lifecycle('install');
    await worker.lifecycle('activate');
    expect([...worker.stores.keys()].sort()).toEqual(['media-craft-app-v2', 'media-craft-large', 'someone-else']);
    expect([...worker.stores.get('media-craft-large')!.keys()]).toEqual([`${SCOPE}assets/model.onnx`]);
  });

  it('leaves everything else to the browser', () => {
    const worker = startWorker(online('v2'));
    expect(worker.request('/licenses/', { mode: 'navigate' })).toBeNull();
    expect(worker.request('/assets/unknown.js')).toBeNull();
    expect(worker.request('https://other.example/assets/app.js')).toBeNull();
    expect(worker.request('/assets/app.js', { method: 'POST' })).toBeNull();
  });
});
