// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';
import { SITE_TITLE } from './lib/modules';
import type { InspectReport, WorkerRequest, WorkerResponse } from './types';

// 真的元件要用瀏覽器的 Worker 才能讀 PDF。
vi.mock('./lib/pdf-preview', () => ({ readFirstPage: async () => ({ pageCount: 3, url: 'blob:page' }) }));

const report: InspectReport = {
  format: 'png', mimeType: 'image/png', byteLength: 4, width: 2, height: 2,
  hasExif: false, hasGps: false, hasXmp: false, hasIcc: false, hasComments: false,
  hasPrivacyRisk: false, metadataBytes: 0, cameraMake: null, cameraModel: null,
  software: null, dateTime: null, dpi: null, tagsFound: [],
  shot: { exposure: null, aperture: null, iso: null, focalLength: null, focalLength35mm: null, lens: null, location: null },
};

const openImageTool = () => window.history.replaceState(null, '', '/#image');

/** 側欄的工具收在分類裡，先展開再點。 */
function openTool(category: string, tool: string) {
  const button = screen.getByRole('button', { name: category });
  if (button.getAttribute('aria-expanded') === 'false') fireEvent.click(button);
  fireEvent.click(screen.getByRole('button', { name: tool }));
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it.each(['read', 'send', 'worker'] as const)('allows batch retry after a %s failure', async (failure) => {
  let failOnce = true;
  let releaseFailure: (() => void) | undefined;
  const dispatched: string[] = [];

  class TestWorker extends EventTarget {
    onmessage: ((message: MessageEvent<WorkerResponse>) => void) | null = null;

    postMessage(request: WorkerRequest): void {
      if (request.type === 'init') this.reply({ type: 'ready', unsupported: [] });
      if (request.type !== 'process') return;

      dispatched.push(request.fileName);
      if (failOnce && failure === 'send') {
        failOnce = false;
        throw new DOMException('test send failure', 'DataCloneError');
      }
      if (failOnce && failure === 'worker') {
        failOnce = false;
        releaseFailure = () => this.reply({ type: 'error', id: request.id, message: 'test worker failure' });
        return;
      }

      this.reply({
        type: 'processed', id: request.id, buffer: new ArrayBuffer(4), mimeType: 'image/png',
        fileName: request.fileName, width: 2, height: 2, beforeReport: report, afterReport: report,
        target: null, durationMs: 1,
      });
    }

    reply(message: WorkerResponse): void {
      queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: message })));
    }

    terminate(): void {}
  }

  vi.stubGlobal('Worker', TestWorker);
  openImageTool();
  const { container } = render(<App />);
  const filePicker = container.querySelector('#file-picker')!;
  const files = ['first.png', 'second.png'].map((name) => {
    const file = new File(['test'], name, { type: 'image/png' });
    const read = vi.fn(async () => new ArrayBuffer(4));
    read.mockImplementationOnce(async () => new ArrayBuffer(4)); // Initial inspection.
    if (name === 'first.png' && failure === 'read') {
      read.mockImplementationOnce(() => new Promise((_, reject) => {
        releaseFailure = () => reject(new Error('test read failure'));
      }));
    }
    return Object.assign(file, { arrayBuffer: read });
  });

  fireEvent.change(filePicker, { target: { files } });
  // 加入後自動開始，不必按任何按鈕。
  if (failure === 'send') {
    await screen.findByText('已完成 1 張，1 張失敗');
    await screen.findByText('無法讀取或送出圖片，請重試');
    expect(dispatched).toEqual(['first.png', 'second.png']);
  } else {
    await waitFor(() => expect(releaseFailure).toBeTypeOf('function'));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    releaseFailure!();
    await screen.findByRole('button', { name: '開始處理（2 張）' });
    const message = failure === 'read' ? '無法讀取或送出圖片，請重試' : 'test worker failure';
    await screen.findByText(message);
  }
  // 失敗與取消之後都不會自己再試。
  const tried = dispatched.length;
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
  expect(dispatched).toHaveLength(tried);
  if (failure !== 'send') expect(dispatched).not.toContain('second.png');

  fireEvent.click(screen.getByRole('button', { name: failure === 'send' ? '重試（1 張）' : '開始處理（2 張）' }));
  await screen.findByText(/已完成 2 張/);
  expect(screen.queryByRole('button', { name: /^開始處理/ })).toBeNull();
  expect(dispatched.slice(-2).sort()).toEqual(['first.png', 'second.png']);
  if (failure === 'send') expect(dispatched).toHaveLength(3); // 只補做失敗的那張。

  // 改了設定會自動重做；還沒做好之前，不能下載先前的結果。
  const before = dispatched.length;
  fireEvent.change(screen.getByLabelText('輸出格式'), { target: { value: 'image/jpeg' } });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載全部（ZIP）' }).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: /^下載 PNG/ })).toBeNull();
  expect(screen.getAllByRole('button', { name: '等候處理' })).toHaveLength(2);
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: '下載全部（ZIP）' }).disabled).toBe(false));
  expect(dispatched).toHaveLength(before + 2);
  expect(screen.getAllByRole('button', { name: '比較' })).toHaveLength(2);
});

it('waits for a crop before starting when the picture was chosen for cropping', async () => {
  const dispatched: WorkerRequest[] = [];
  class CropWorker extends EventTarget {
    onmessage: ((message: MessageEvent<WorkerResponse>) => void) | null = null;
    postMessage(request: WorkerRequest): void {
      if (request.type === 'process') dispatched.push(request);
      if (request.type !== 'init') return;
      queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: { type: 'ready', unsupported: [] } })));
    }
    terminate(): void {}
  }
  vi.stubGlobal('Worker', CropWorker);
  window.history.replaceState(null, '', '/crop-image');
  const { container } = render(<App />);
  fireEvent.change(container.querySelector('#file-picker')!, {
    target: { files: ['a.png', 'b.png'].map((name) => Object.assign(new File(['x'], name, { type: 'image/png' }), { arrayBuffer: async () => new ArrayBuffer(4) })) },
  });
  await screen.findByText('2 張待處理');
  const wait = () => act(() => new Promise((resolve) => setTimeout(resolve, 600)));
  await wait();
  expect(dispatched).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: /右轉 90°/ }));
  await wait();
  expect(dispatched).toHaveLength(1);
});

it.each([
  ['send', '無法送出 GIF，請重試'],
  ['error', 'GIF 處理時發生錯誤，請重試'],
  ['messageerror', '無法讀取 GIF 處理結果，請重試'],
  ['timeout', 'GIF 處理逾時，請重試'],
] as const)('allows a GIF retry after a %s failure', async (failure, message) => {
  let attempts = 0;

  class GifWorker extends EventTarget {
    onmessage: ((message: MessageEvent<WorkerResponse>) => void) | null = null;

    postMessage(request: WorkerRequest): void {
      if (request.type === 'init') this.reply({ type: 'ready', unsupported: [] });
      if (request.type !== 'gif-optimize') return;

      if (++attempts === 1) {
        if (failure === 'send') throw new DOMException('fixture send failure', 'DataCloneError');
        if (failure !== 'timeout') queueMicrotask(() => this.dispatchEvent(new Event(failure)));
        return;
      }

      this.reply({ type: 'gif-optimized', id: request.id, buffer: new ArrayBuffer(2) });
    }

    reply(message: WorkerResponse): void {
      queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: message })));
    }

    terminate(): void {}
  }

  vi.stubGlobal('Worker', GifWorker);
  render(<App />);
  await screen.findByText(/檔案不會上傳/);
  openTool('GIF', '壓縮 GIF');
  const panel = screen.getByRole('region', { name: '壓縮 GIF' });
  const picker = panel.parentElement!.querySelector('input[type=file]')!;
  const file = Object.assign(new File(['test'], 'fixture.gif', { type: 'image/gif' }), {
    arrayBuffer: async () => new ArrayBuffer(4),
  });

  if (failure === 'timeout') {
    vi.useFakeTimers();
    try {
      fireEvent.change(picker, { target: { files: [file] } });
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    } finally {
      vi.useRealTimers();
    }
  } else {
    fireEvent.change(picker, { target: { files: [file] } });
  }

  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '更換 GIF' }).disabled).toBe(false);
  fireEvent.change(picker, { target: { files: [file] } });
  await screen.findByRole('button', { name: '下載 GIF' });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(attempts).toBe(2);
});

it('says which formats the browser cannot write', async () => {
  class LimitedWorker extends EventTarget {
    onmessage: ((message: MessageEvent<WorkerResponse>) => void) | null = null;
    postMessage(request: WorkerRequest): void {
      if (request.type !== 'init') return;
      const data: WorkerResponse = { type: 'ready', unsupported: ['image/webp', 'image/avif'] };
      queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
    }
    terminate(): void {}
  }
  vi.stubGlobal('Worker', LimitedWorker);
  openImageTool();
  const { container } = render(<App />);
  // 沒有圖片時先不顯示設定。
  expect(screen.queryByRole('region', { name: '處理設定' })).toBeNull();
  addImages(container, 'a.webp');

  expect(await screen.findByText('這個瀏覽器無法輸出 AVIF')).toBeTruthy();
  const select = screen.getByLabelText<HTMLSelectElement>('輸出格式', { selector: '#output-format' });
  expect(select.value).toBe('same');
  expect(Array.from(select.options).filter((option) => option.disabled).map((option) => option.value)).toEqual(['image/avif']);

  // WebP 用自己的編碼器，只能存成無損。
  fireEvent.change(select, { target: { value: 'image/webp' } });
  const by = screen.getByLabelText<HTMLSelectElement>('壓縮方式', { selector: '#compress-by' });
  expect([by.value, ...Array.from(by.options, (option) => option.textContent)]).toEqual(['lossless', '無損（畫質不變）', '限制檔案大小']);
  expect(screen.getByText(/這個瀏覽器只能存成無損的 WebP/)).toBeTruthy();
});

const addImages = (container: Element, ...names: string[]) => fireEvent.change(container.querySelector('#file-picker')!, {
  target: { files: names.map((name) => new File(['x'], name, { type: 'image/jpeg' })) },
});

class IdleWorker extends EventTarget {
  onmessage = null;
  postMessage(): void {}
  terminate(): void {}
}

it('links to the third-party license page from the footer', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  expect(screen.getByRole('link', { name: '檔案與隱私' }).getAttribute('href')).toMatch(/privacy\/index\.html$/);
  expect(screen.getByRole('link', { name: '第三方授權聲明' }).getAttribute('href')).toMatch(/licenses\/index\.html$/);
});

it('finds a tool by keyword, opens it with Enter and restores the full list', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  // 首頁只有中間那個搜尋框。
  expect(screen.queryByRole('searchbox', { name: '搜尋功能' })).toBeNull();
  openTool('PDF', 'PDF 工具');
  const search = screen.getByRole('searchbox', { name: '搜尋功能' });
  fireEvent.change(search, { target: { value: '剪音樂' } });
  expect(screen.queryByRole('button', { name: 'PDF 工具' })).toBeNull();
  fireEvent.submit(search.closest('form')!);
  expect(screen.getByRole('heading', { name: '剪輯音訊' })).toBeTruthy();
  expect(window.location.pathname).toBe('/trim-audio');
  // 側欄跟著展開目前工具的那一類，其他收起來。
  expect(screen.getByRole('button', { name: '音訊工具' }).getAttribute('aria-current')).toBe('page');
  expect(screen.queryByRole('button', { name: 'PDF 工具' })).toBeNull();

  fireEvent.change(search, { target: { value: '沒有這個' } });
  expect(screen.getByText('找不到符合的功能，換個說法試試')).toBeTruthy();

  // 做不到的事：先說明，按 Enter 不會直接跳去別的功能。
  fireEvent.change(search, { target: { value: '影片自動辨識人臉' } });
  expect(screen.getByText(/不能自動找出臉或車牌/)).toBeTruthy();
  fireEvent.submit(search.closest('form')!);
  expect(window.location.pathname).toBe('/trim-audio');
  fireEvent.click(screen.getByRole('button', { name: '影片打碼' }));
  expect(window.location.pathname).toBe('/redact-video');
});

it('opens the tool named in the address and follows back navigation', () => {
  vi.stubGlobal('Worker', IdleWorker);
  window.history.replaceState(null, '', '/#svg');
  render(<App />);
  expect(screen.getByRole('heading', { name: '清理與壓縮 SVG' })).toBeTruthy();
  // 舊網址換成功能自己的網址。
  expect(window.location.pathname + window.location.hash).toBe('/optimize-svg');
  window.history.replaceState(null, '', '/');
  fireEvent(window, new PopStateEvent('popstate'));
  expect(screen.queryByRole('heading', { name: '清理與壓縮 SVG' })).toBeNull();
  // 工具裡的說明連結接在目前的網址後面。
  window.history.replaceState(null, '', '/batch-audio#audio');
  fireEvent(window, new PopStateEvent('popstate'));
  expect(screen.getByRole('heading', { name: '音訊工具' })).toBeTruthy();
  expect(window.location.pathname + window.location.hash).toBe('/#audio');
});

it('shows the categories after the sidebar is collapsed with a search still typed, and widens to list one', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  openTool('PDF', 'PDF 工具');
  fireEvent.change(screen.getByRole('searchbox', { name: '搜尋功能' }), { target: { value: 'pdf' } });
  fireEvent.click(screen.getByRole('button', { name: '收合側邊欄' }));
  fireEvent.click(screen.getByRole('button', { name: '圖片' }));
  expect(screen.getByRole('button', { name: '圖片去背' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '收合側邊欄' })).toBeTruthy();
});

it('keeps the chosen files and settings when switching to another tool and back', async () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  openTool('PDF', 'PDF 工具');
  const file = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
  fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [file] } });
  fireEvent.change(await screen.findByLabelText('第 1 份要留下的頁碼，留白就是全部'), { target: { value: '1-3' } });
  expect(document.title).toBe('PDF 工具 · media-craft');

  openTool('圖片', '圖片加浮水印');
  expect(screen.queryByText('report.pdf')?.closest('[hidden]')).toBeTruthy();
  // 切走的 PDF 工具不應該再接收檔案。
  fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [file] } });
  expect(screen.getByRole('alert').textContent).toContain('無法加入「report.pdf」，這裡支援 JPEG、PNG、WebP、TIFF、PSD、相機 RAW。');

  openTool('PDF', 'PDF 工具');
  expect(screen.getByLabelText<HTMLInputElement>('第 1 份要留下的頁碼，留白就是全部').value).toBe('1-3');
  expect(screen.getByText('已加入 1 份 PDF，共 3 頁')).toBeTruthy();
});

it('returns the focus to the menu button when the mobile tool list closes', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: '開啟工具列表' }));
  const item = screen.getByRole('button', { name: '圖片' });
  item.focus();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '開啟工具列表' }));
});

const home = () => screen.getByRole('heading', { name: '想做什麼？' }).closest<HTMLElement>('.tool')!;

it('starts from the list of features and returns to it from the logo', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  expect(document.title).toBe(SITE_TITLE);
  fireEvent.click(within(home()).getByRole('radio', { name: 'PDF' }));
  fireEvent.click(within(home()).getByRole('link', { name: /^PDF 轉圖片/ }));
  expect(window.location.pathname).toBe('/pdf-to-images');
  // 標題就是選的那件事，其他功能先收起來。
  expect(screen.getByRole('heading', { level: 1, name: 'PDF 轉圖片' })).toBeTruthy();
  expect(document.title).toBe('PDF 轉圖片 · media-craft');
  expect(screen.queryByRole('navigation', { name: '這裡能做的事' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: /回到首頁/ }));
  expect(window.location.pathname).toBe('/');
  expect(home().hidden).toBe(false);
  // 回來還在剛才的分類；常用那一頁多了剛用過的功能，可以清掉。
  expect(within(home()).getByRole('radio', { name: 'PDF' }).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(within(home()).getByRole('radio', { name: '常用' }));
  expect(within(within(home()).getByRole('region', { name: '最近用過' })).getByRole('link', { name: /^PDF 轉圖片/ })).toBeTruthy();
  fireEvent.click(within(home()).getByRole('button', { name: '清除紀錄' }));
  expect(within(home()).queryByRole('region', { name: '最近用過' })).toBeNull();
});

it('offers what a chosen file can do and hands the file to the right mode once', async () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  const photo = new File(['x'], 'trip.jpg', { type: 'image/jpeg' });
  fireEvent.drop(window, { dataTransfer: { types: ['Files'], files: [photo] } });
  expect(within(home()).getByText('可以對這個檔案做的事')).toBeTruthy();
  expect(within(home()).queryByRole('link', { name: /^壓縮 PDF/ })).toBeNull();
  fireEvent.click(within(home()).getByRole('link', { name: /^圖片轉 PDF/ }));

  expect(screen.getByRole('heading', { level: 1, name: '圖片轉 PDF' })).toBeTruthy();
  expect(screen.getByText('已加入 1 張圖片')).toBeTruthy();
  // 換模式再換回來，不會重複加入。
  for (const name of ['合併 PDF', '圖片轉 PDF']) {
    fireEvent.click(screen.getByRole('button', { name: '換成其他 PDF 功能' }));
    fireEvent.click(within(screen.getByRole('navigation', { name: '這裡能做的事' })).getByRole('button', { name }));
    expect(screen.getByRole('heading', { level: 1, name })).toBeTruthy();
  }
  expect(window.location.pathname).toBe('/images-to-pdf');
  expect(screen.getByText('已加入 1 張圖片')).toBeTruthy();

  fireEvent.click(screen.getByRole('link', { name: /回到首頁/ }));
  expect(within(home()).queryByText('可以對這個檔案做的事')).toBeNull();
});

it('explains when the chosen files cannot be handled together', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  const files = [new File(['x'], 'a.jpg', { type: 'image/jpeg' }), new File(['x'], 'b.mp3', { type: 'audio/mpeg' })];
  fireEvent.drop(window, { dataTransfer: { types: ['Files'], files } });
  expect(within(home()).getByText('不同種類的檔案只能一起改檔名')).toBeTruthy();
  expect(within(home()).getByRole('link', { name: /^批次改檔名/ })).toBeTruthy();
  fireEvent.click(within(home()).getByRole('button', { name: '看全部功能' }));
  expect(within(home()).getByRole('heading', { name: '常用功能' })).toBeTruthy();
});

it('says where to do it when several features share one screen', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  fireEvent.click(within(home()).getByRole('radio', { name: '圖片' }));
  fireEvent.click(within(home()).getByRole('link', { name: /^調整圖片尺寸/ }));
  expect(screen.getByRole('heading', { level: 1, name: '調整圖片尺寸' })).toBeTruthy();
  expect(screen.getByText('在「輸出尺寸」選最長邊、寬、高或百分比。檔案不會離開你的裝置。')).toBeTruthy();
  // 從同一個畫面換成另一件事。
  fireEvent.click(screen.getByRole('button', { name: '換成其他圖片功能' }));
  fireEvent.click(screen.getByRole('button', { name: '清除照片隱私資訊' }));
  expect(screen.getByRole('heading', { level: 1, name: '清除照片隱私資訊' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '換成其他圖片功能' }));
  fireEvent.click(screen.getByRole('button', { name: '調整圖片尺寸' }));
  fireEvent.click(screen.getByRole('button', { name: '圖片壓縮與轉檔' }));
  expect(screen.queryByRole('heading', { level: 1, name: '調整圖片尺寸' })).toBeNull();
});

it('is ready to shrink a PNG when that is what the user picked', () => {
  vi.stubGlobal('Worker', IdleWorker);
  const { container } = render(<App />);
  fireEvent.click(within(home()).getByRole('radio', { name: '圖片' }));
  fireEvent.click(within(home()).getByRole('link', { name: /^壓縮 PNG/ }));
  addImages(container, 'a.png');
  expect(['輸出格式', '壓縮方式', '最多幾種顏色'].map((label) => screen.getByLabelText<HTMLSelectElement>(label).value)).toEqual(['image/png', 'colors', '256']);
});

it('shows only the settings for the chosen feature, and keeps earlier ones while working on the same picture', () => {
  vi.stubGlobal('Worker', IdleWorker);
  vi.stubGlobal('Image', class { decode = () => new Promise(() => {}); });
  const { container } = render(<App />);
  const pick = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: '換成其他圖片功能' }));
    fireEvent.click(screen.getByRole('button', { name }));
  };
  const groups = () => [...within(screen.getByRole('region', { name: '處理設定' })).getAllByText((_, node) => node?.tagName === 'SUMMARY')]
    .filter((summary) => !summary.closest('.fold .fold')).map((summary) => summary.textContent);
  fireEvent.click(within(home()).getByRole('radio', { name: '圖片' }));
  fireEvent.click(within(home()).getByRole('link', { name: /^調整圖片尺寸/ }));
  addImages(container, 'a.jpg', 'b.jpg');
  expect(groups()).toEqual(['輸出尺寸最長邊 1920 px', '其他調整壓縮、裁切與旋轉、調色、去雜訊、銳利度、素描、檔名', '輸出格式跟原檔一樣']);
  pick('圖片轉檔');
  expect(groups()).toEqual(['輸出格式JPEG', '其他調整已改：輸出尺寸']);
  pick('壓縮圖片');
  expect(groups()).toEqual(['壓縮品質 82%', '其他調整已改：輸出尺寸', '輸出格式JPEG']);
  // 清除隱私資訊沒有東西要設定。
  pick('清除照片隱私資訊');
  expect(screen.queryByRole('region', { name: '處理設定' })).toBeNull();
  // 清空後換功能就從頭開始。
  fireEvent.click(screen.getByRole('button', { name: '清空' }));
  pick('圖片調色');
  addImages(container, 'c.jpg');
  expect(groups()).toEqual(['調色原色', '其他調整壓縮、尺寸、裁切與旋轉、去雜訊、銳利度、素描、檔名', '輸出格式跟原檔一樣']);
});

it('opens the crop window right away when there is only one picture', () => {
  vi.stubGlobal('Worker', IdleWorker);
  const { container } = render(<App />);
  const dialog = () => screen.queryByRole('dialog', { name: /裁切/ });
  fireEvent.click(within(home()).getByRole('radio', { name: '圖片' }));
  fireEvent.click(within(home()).getByRole('link', { name: /^裁切與旋轉圖片/ }));
  addImages(container, 'a.jpg', 'b.jpg');
  expect(dialog()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '清空' }));
  addImages(container, 'a.jpg');
  expect(dialog()).toBeTruthy();
  fireEvent.click(within(dialog()!).getByRole('button', { name: '取消' }));
  // 手上只有一張時，換到轉正也直接打開。
  fireEvent.click(screen.getByRole('button', { name: '換成其他圖片功能' }));
  fireEvent.click(screen.getByRole('button', { name: '照片轉正' }));
  expect(dialog()).toBeTruthy();
});

it('searches by what the user wants to do and opens the first match', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  const search = within(home()).getByRole('searchbox');
  fireEvent.change(search, { target: { value: '照片去gps' } });
  fireEvent.submit(search.closest('form')!);
  expect(window.location.pathname).toBe('/remove-exif');
  expect(screen.getByRole('heading', { level: 1, name: '清除照片隱私資訊' })).toBeTruthy();
});

it('asks for the video first', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  fireEvent.click(within(home()).getByRole('link', { name: /^剪影片與變速/ }));
  expect(window.location.pathname).toBe('/trim-video');
  expect(screen.queryByRole('region', { name: '影片處理設定' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: /回到首頁/ }));
  fireEvent.click(within(home()).getByRole('link', { name: /^壓縮影片/ }));
  // 還沒有影片時只要選檔，不先列一堆設定。
  expect(screen.queryByRole('region', { name: '影片處理設定' })).toBeNull();
  expect(screen.getByRole('link', { name: '批次處理影片' })).toBeTruthy();
});

it('answers common questions on the home page until something is searched', () => {
  vi.stubGlobal('Worker', IdleWorker);
  render(<App />);
  expect(screen.getByRole('region', { name: '常見問題' })).toBeTruthy();
  expect(screen.getByText('檔案真的不會上傳嗎？')).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox', { name: '搜尋想做的事' }), { target: { value: '去背' } });
  expect(screen.queryByRole('region', { name: '常見問題' })).toBeNull();
});
