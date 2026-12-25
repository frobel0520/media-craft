import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActionBar } from './components/ActionBar';
import { ContinueButton, ContinueWith } from './components/ContinueButton';
import { AudioMerge } from './components/AudioMerge';
import { AudioWorkbench } from './components/AudioWorkbench';
import { CollageWorkbench } from './components/CollageWorkbench';
import { CompareModal } from './components/CompareModal';
import { CropDialog } from './components/CropDialog';
import { FaviconWorkbench } from './components/FaviconWorkbench';
import { FeatureHome } from './components/FeatureHome';
import { FilePicker } from './components/FilePicker';
import { Hero } from './components/Hero';
import { ImageColorFields } from './components/ImageColorFields';
import { ImageOutputFields, supportsTarget } from './components/ImageOutputFields';
import { WatermarkWorkbench } from './components/WatermarkWorkbench';
import { GifMaker } from './components/GifMaker';
import { GifWorkbench } from './components/GifWorkbench';
import { PdfWorkbench } from './components/PdfWorkbench';
import { SvgWorkbench } from './components/SvgWorkbench';
import { ModeSwitch } from './components/ModeSwitch';
import { ModuleIcon } from './components/ModuleIcon';
import { OpenFeature, ToolPane, type ToolEntry } from './components/ToolPane';
import { VideoMerge } from './components/VideoMerge';
import { VideoWorkbench } from './components/VideoWorkbench';
import { PLAIN_LOOK } from './lib/picture-look';
import { angleLabel } from './lib/straighten';
import { UnreadableImageError } from './lib/decode-image';
import type { FaviconOptions } from './lib/favicon-kit';
import { formatBytes, formatSavings, uniqueNames } from './lib/format';
import { featureAt, searchFeatures, type Feature } from './lib/features';
import { categoryOf, MODULES, MODULE_GROUPS, hashOf, placeFromHash, type CategoryTitle, type ModuleId, type Place } from './lib/modules';
import { addRecent, clearRecent, readRecent } from './lib/recent-features';
import { formatName } from './lib/image-encoders';
import { explainLargerImage, formatOutputFileName, isAcceptedImageFile, planOutput } from './lib/image-file';
import { describeTags } from './lib/metadata-labels';
import { useOfflineReady } from './lib/offline';
import { isSvgFile, rasterizeSvg } from './lib/rasterize-svg';
import { describeTarget } from './lib/target-size';
import { currentWasmUrl } from './lib/wasm-url';
import type { SvgSettings } from './lib/svg-settings';
import type {
  CropRatio,
  CropSelection,
  FaviconBundle,
  ImageTask,
  OutputFormat,
  ProcessMode,
  ProcessOptions,
  RotationDeg,
  SvgCleanReport,
  WorkerRequest,
  WorkerResponse,
} from './types';

const GIF_WORKER_TIMEOUT_MS = 30_000;
const IMAGE_MAX_BYTES = 100 * 1024 * 1024;
const AnnotateWorkbench = lazy(() => import('./components/AnnotateWorkbench'));
const GifEditWorkbench = lazy(() => import('./components/GifEditWorkbench'));
const PhotoVideo = lazy(() => import('./components/PhotoVideo'));
const VideoLayout = lazy(() => import('./components/VideoLayout'));
const CutoutWorkbench = lazy(() => import('./components/CutoutWorkbench'));
const IdPhotoWorkbench = lazy(() => import('./components/IdPhotoWorkbench'));
const RedactWorkbench = lazy(() => import('./components/RedactWorkbench'));
const ScanWorkbench = lazy(() => import('./components/ScanWorkbench'));
const AudioBatch = lazy(() => import('./components/AudioBatch'));
const MediaSplit = lazy(() => import('./components/MediaSplit'));
const VideoBatch = lazy(() => import('./components/VideoBatch'));
const ColorsWorkbench = lazy(() => import('./components/ColorsWorkbench'));
const QrWorkbench = lazy(() => import('./components/QrWorkbench'));
const BarcodeWorkbench = lazy(() => import('./components/BarcodeWorkbench'));
const InfoWorkbench = lazy(() => import('./components/InfoWorkbench'));
const FrameWorkbench = lazy(() => import('./components/FrameWorkbench'));
const StickerWorkbench = lazy(() => import('./components/StickerWorkbench'));
const RenameWorkbench = lazy(() => import('./components/RenameWorkbench'));
const SongTagsWorkbench = lazy(() => import('./components/SongTagsWorkbench'));
const SplitWorkbench = lazy(() => import('./components/SplitWorkbench'));
const RetouchWorkbench = lazy(() => import('./components/RetouchWorkbench'));

const IMAGE_ACCEPT =
  'image/jpeg,image/png,image/webp,image/avif,image/gif,image/bmp,image/svg+xml,image/x-icon,.avif,.svg,.ico';

const IMAGE_MODES: ReadonlyArray<{ id: ProcessMode; title: string; desc: string }> = [
  { id: 'compress', title: '壓縮與轉檔', desc: '調整格式、檔案大小與尺寸，並清除隱私資訊' },
  { id: 'lossless-strip', title: '只清除隱私資訊', desc: '移除拍攝地點、相機與註解，畫質不變（JPEG、PNG、WebP）' },
];

/** 用同樣設定做過的圖片不必重做；檔名含流水號時，位置變了就要重做。 */
function isUpToDate({ status, processedWith, crop }: ImageTask, options: ProcessOptions, index: number): boolean {
  if (status !== 'done' || !processedWith) return false;
  const sameOptions = (Object.keys(options) as Array<keyof ProcessOptions>)
    .every((key) => processedWith.options[key] === options[key]);
  return sameOptions
    && (options.mode !== 'compress' || processedWith.crop === crop)
    && (!options.fileNameTemplate.includes('{index}') || processedWith.index === index);
}

const WASM_URL = currentWasmUrl();

type ThemePreference = 'system' | 'light' | 'dark';

const THEME_OPTIONS: Array<{ id: ThemePreference; label: string }> = [
  { id: 'system', label: '系統' },
  { id: 'light', label: '淺色' },
  { id: 'dark', label: '深色' },
];

function getInitialTheme(): ThemePreference {
  try {
    const saved = window.localStorage.getItem('media-craft.theme');
    if (saved === 'system' || saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage restriction
  }
  return 'system';
}

function getInitialSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem('media-craft.sidebar') === 'collapsed';
  } catch {
    return false;
  }
}

function resolveTheme(pref: ThemePreference): 'light' | 'dark' {
  if (pref === 'light' || pref === 'dark') return pref;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** 沒有指定功能，但這個模式只做一件事時（例如 #pdf/number），就當成選了那個功能。 */
function entryFor(place: Place | Feature, files?: File[]): ToolEntry {
  const feature = 'title' in place ? place : featureAt(place);
  return { mode: place.mode, part: feature?.part, feature, files };
}

export function App() {
  const [initialPlace] = useState(() => placeFromHash(window.location.hash));
  /** null 是首頁。 */
  const [activeModule, setActiveModule] = useState<ModuleId | null>(initialPlace?.tool ?? null);
  // 用過的工具留在頁面上，切回來時檔案、設定與結果都還在。
  const [openedModules, setOpenedModules] = useState<readonly ModuleId[]>([]);
  if (activeModule && !openedModules.includes(activeModule)) setOpenedModules([...openedModules, activeModule]);
  const [entries, setEntries] = useState<Partial<Record<ModuleId, ToolEntry>>>(
    () => (initialPlace ? { [initialPlace.tool]: entryFor(initialPlace) } : {}),
  );
  const [theme, setTheme] = useState<ThemePreference>(getInitialTheme);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(getInitialSidebarCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [toolQuery, setToolQuery] = useState('');
  /** 側欄一次只展開一類，清單才不會太長。 */
  const [openCategory, setOpenCategory] = useState<CategoryTitle | null>(initialPlace && categoryOf(initialPlace.tool));
  const [recent, setRecent] = useState(readRecent);
  const offlineReady = useOfflineReady();
  const [wasmReady, setWasmReady] = useState(false);
  const [wasmError, setWasmError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState<readonly OutputFormat[]>([]);
  const [tasks, setTasks] = useState<ImageTask[]>([]);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [cropId, setCropId] = useState<string | null>(null);
  const [zipping, setZipping] = useState(false);
  const [zipError, setZipError] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [options, setOptions] = useState<ProcessOptions>({
    mode: initialPlace?.mode === 'lossless-strip' ? 'lossless-strip' : 'compress',
    outputFormat: 'image/webp',
    quality: 82,
    targetBytes: null,
    pngColors: null,
    sizeMode: 'original',
    sizeValue: 1920,
    rotate: 0,
    flipH: false,
    flipV: false,
    cropRatio: 'original',
    ...PLAIN_LOOK,
    fileNameTemplate: '{name}-craft',
  });

  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const batchCancelRef = useRef(false);
  const nextImageRequest = useRef(0);
  const pendingImageTasks = useRef(new Map<string, {
    requestId: string;
    done: Promise<void>;
    processedWith: ImageTask['processedWith'];
    finish: () => void;
  }>());
  const wavPendingRef = useRef<
    Map<string, { resolve: (buf: ArrayBuffer) => void; reject: (err: Error) => void }>
  >(new Map());
  const svgPendingRef = useRef<
    Map<string, { resolve: (res: { buffer: ArrayBuffer; report: SvgCleanReport }) => void; reject: (err: Error) => void }>
  >(new Map());
  const zipPendingRef = useRef<
    Map<string, { resolve: (buf: ArrayBuffer) => void; reject: (err: Error) => void }>
  >(new Map());
  const faviconPendingRef = useRef(new Map<string, {
    resolve: (bundle: FaviconBundle) => void;
    reject: (error: Error) => void;
  }>());
  const gifPendingRef = useRef(new Map<string, {
    resolve: (buffer: ArrayBuffer) => void;
    reject: (error: Error) => void;
  }>());
  const tasksRef = useRef<ImageTask[]>([]);
  tasksRef.current = tasks;

  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(theme);
    };
    apply();
    try {
      window.localStorage.setItem('media-craft.theme', theme);
    } catch {
      // Ignore storage restriction
    }
    if (theme !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);

  useEffect(() => {
    try {
      window.localStorage.setItem('media-craft.sidebar', sidebarCollapsed ? 'collapsed' : 'expanded');
    } catch {
      // Ignore storage restriction
    }
  }, [sidebarCollapsed]);

  /** 換到指定的工具與模式，並交給它已經選好的檔案；沒有指定就回首頁。 */
  const show = useCallback((place: Place | Feature | null, files?: File[]) => {
    setActiveModule(place?.tool ?? null);
    setMobileNavOpen(false);
    setToolQuery('');
    if (!place) return;
    setOpenCategory(categoryOf(place.tool));
    const entry = entryFor(place, files);
    setEntries((previous) => ({ ...previous, [place.tool]: entry }));
    if (place.mode === 'compress' || place.mode === 'lossless-strip') {
      setOptions((previous) => ({
        ...previous, mode: place.mode as ProcessMode,
        ...(entry.part === 'png' && { outputFormat: 'image/png', targetBytes: null, pngColors: 256 }),
      }));
    }
  }, []);

  useEffect(() => {
    const followHash = () => show(placeFromHash(window.location.hash));
    window.addEventListener('hashchange', followHash);
    return () => window.removeEventListener('hashchange', followHash);
  }, [show]);

  const activeLabel = MODULES.find(({ id }) => id === activeModule)?.label;
  const activeEntry = activeModule && entries[activeModule];
  useEffect(() => {
    // 工具的分頁標題由 Hero 決定，才會跟著選的功能。
    if (!activeModule) document.title = 'media-craft · 本地多媒體工作台';
    document.documentElement.scrollTop = 0;
  }, [activeModule, activeEntry]);

  const open = useCallback((place: Parameters<typeof show>[0], files?: File[]) => {
    show(place, files);
    if (place && 'title' in place) setRecent((titles) => addRecent(titles, place.title));
    const hash = place ? hashOf(place) : '';
    if (window.location.hash !== hash) window.history.pushState(null, '', hash || window.location.pathname + window.location.search);
  }, [show]);

  const [handed, setHanded] = useState<File[]>();
  const continueWith = useCallback((...files: File[]) => {
    setHanded(files);
    open(null);
  }, [open]);

  // 桌面收合時看不到搜尋框，不套用還沒清掉的關鍵字，避免工具莫名消失。
  const searching = toolQuery.trim() !== '' && !(sidebarCollapsed && !mobileNavOpen);
  const { features: found, note: searchNote } = searchFeatures(searching ? toolQuery : '');

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    const sidebar = sidebarRef.current;
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      // 側欄收起後看不見，焦點還在裡面的話要還給開啟它的按鈕。
      if (sidebar?.contains(document.activeElement)) menuButtonRef.current?.focus();
    };
  }, [mobileNavOpen]);

  const failImageTask = useCallback((id: string, error: string, onlyIdle = false) => {
    setTasks((prev) => prev.map((task) =>
      task.id === id && (!onlyIdle || task.status === 'idle')
        ? { ...task, status: 'error', error }
        : task,
    ));
  }, []);

  useEffect(() => {
    const worker = new Worker(new URL('./workers/media.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;

    const pending = pendingImageTasks.current;
    const pendingGifs = gifPendingRef.current;
    const failPendingGifs = (message: string) => {
      for (const operation of pendingGifs.values()) operation.reject(new Error(message));
    };
    let initialized = false;

    const failPendingImages = (error: string) => {
      if (!initialized) setWasmError(error);
      for (const [id, operation] of pending) {
        failImageTask(id, error);
        operation.finish();
      }
    };
    worker.addEventListener('error', () => {
      failPendingImages('圖片處理時發生錯誤，請重試');
      failPendingGifs('GIF 處理時發生錯誤，請重試');
    });
    worker.addEventListener('messageerror', () => {
      failPendingImages('無法讀取圖片處理結果，請重試');
      failPendingGifs('無法讀取 GIF 處理結果，請重試');
    });

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (msg.type === 'ready') {
        initialized = true;
        setUnsupported(msg.unsupported);
        setOptions((prev) => (msg.unsupported.includes(prev.outputFormat) ? { ...prev, outputFormat: 'image/jpeg' } : prev));
        setWasmReady(true);
        setWasmError(null);
        return;
      }
      if (msg.type === 'inspected') {
        const id = msg.id.slice('inspect:'.length);
        setTasks((prev) =>
          prev.map((item) => (item.id === id ? { ...item, beforeReport: msg.report } : item)),
        );
        return;
      }
      if (msg.type === 'processed') {
        const id = msg.id.split(':', 1)[0];
        const operation = pending.get(id);
        if (operation?.requestId !== msg.id) return;
        const blob = new Blob([msg.buffer], { type: msg.mimeType });
        const url = URL.createObjectURL(blob);
        setTasks((prev) =>
          prev.map((item) => {
            if (item.id !== id) return item;
            if (item.output?.url) URL.revokeObjectURL(item.output.url);
            return {
              ...item,
              status: 'done',
              // SVG 送出前已畫成點陣圖，保留一開始讀到的原始尺寸。
              beforeReport: item.beforeReport ?? msg.beforeReport,
              error: null,
              processedWith: operation.processedWith,
              output: {
                blob,
                url,
                fileName: msg.fileName,
                width: msg.width,
                height: msg.height,
                byteLength: blob.size,
                afterReport: msg.afterReport,
                target: msg.target,
                durationMs: msg.durationMs,
              },
            };
          }),
        );
        operation.finish();
        return;
      }
      if (msg.type === 'svg-cleaned') {
        const pending = svgPendingRef.current.get(msg.id);
        if (pending) {
          svgPendingRef.current.delete(msg.id);
          pending.resolve({ buffer: msg.buffer, report: msg.report });
        }
        return;
      }
      if (msg.type === 'zipped') {
        const zipPending = zipPendingRef.current.get(msg.id);
        zipPendingRef.current.delete(msg.id);
        zipPending?.resolve(msg.buffer);
        return;
      }
      if (msg.type === 'wav-encoded') {
        const pending = wavPendingRef.current.get(msg.id);
        if (pending) {
          wavPendingRef.current.delete(msg.id);
          pending.resolve(msg.buffer);
        }
        return;
      }
      if (msg.type === 'favicon-generated') {
        const pending = faviconPendingRef.current.get(msg.id);
        faviconPendingRef.current.delete(msg.id);
        pending?.resolve(msg.bundle);
        return;
      }
      if (msg.type === 'gif-optimized') {
        pendingGifs.get(msg.id)?.resolve(msg.buffer);
        return;
      }
      if (msg.type === 'error') {
        if (msg.id === 'init') {
          setWasmError(msg.message);
          return;
        }
        const faviconPending = faviconPendingRef.current.get(msg.id);
        if (faviconPending) {
          faviconPendingRef.current.delete(msg.id);
          faviconPending.reject(new Error(msg.message));
          return;
        }
        const gifPending = pendingGifs.get(msg.id);
        if (gifPending) {
          gifPending.reject(new Error(msg.message));
          return;
        }
        const svgPending = svgPendingRef.current.get(msg.id);
        if (svgPending) {
          svgPendingRef.current.delete(msg.id);
          svgPending.reject(new Error(msg.message));
          return;
        }
        const zipPending = zipPendingRef.current.get(msg.id);
        if (zipPending) {
          zipPendingRef.current.delete(msg.id);
          zipPending.reject(new Error(msg.message));
          return;
        }
        const wavPending = wavPendingRef.current.get(msg.id);
        if (wavPending) {
          wavPendingRef.current.delete(msg.id);
          wavPending.reject(new Error(msg.message));
          return;
        }
        if (msg.id.startsWith('inspect:')) {
          failImageTask(msg.id.slice('inspect:'.length), msg.message, true);
          return;
        }
        const id = msg.id.split(':', 1)[0];
        const operation = pending.get(id);
        if (operation?.requestId === msg.id) {
          failImageTask(id, msg.message);
          operation.finish();
        }
      }
    };

    const initMsg: WorkerRequest = { type: 'init', wasmUrl: WASM_URL };
    worker.postMessage(initMsg);

    return () => {
      worker.terminate();
      workerRef.current = null;
      for (const operation of pending.values()) operation.finish();
      failPendingGifs('GIF 處理已停止，請重試');
      for (const task of tasksRef.current) {
        URL.revokeObjectURL(task.previewUrl);
        if (task.output?.url) URL.revokeObjectURL(task.output.url);
      }
    };
  }, [failImageTask]);

  const encodeWavViaWorker = useCallback(
    (pcmBuffer: ArrayBuffer, sampleRate: number, channels: number): Promise<ArrayBuffer> => {
      const worker = workerRef.current;
      if (!worker) return Promise.reject(new Error('工具還在載入，請稍候再試'));
      const id = `wav-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise<ArrayBuffer>((resolve, reject) => {
        wavPendingRef.current.set(id, { resolve, reject });
        const req: WorkerRequest = { type: 'encode-wav', id, pcmBuffer, sampleRate, channels };
        worker.postMessage(req, [pcmBuffer]);
      });
    },
    [],
  );

  const generateFavicon = useCallback((buffer: ArrayBuffer, options: FaviconOptions): Promise<FaviconBundle> => {
    const worker = workerRef.current;
    if (!worker) return Promise.reject(new Error('圖示工具尚未就緒'));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      faviconPendingRef.current.set(id, { resolve, reject });
      const request: WorkerRequest = { type: 'favicon-bundle', id, buffer, options };
      worker.postMessage(request, [buffer]);
    });
  }, []);

  const optimizeGif = useCallback((buffer: ArrayBuffer): Promise<ArrayBuffer> => {
    const worker = workerRef.current;
    if (!worker) return Promise.reject(new Error('GIF 工具尚未就緒'));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const pending = gifPendingRef.current;
      const finish = () => {
        window.clearTimeout(timeout);
        pending.delete(id);
      };
      const fail = (error: Error) => {
        finish();
        reject(error);
      };
      const timeout = window.setTimeout(() => {
        fail(new Error('GIF 處理逾時，請重試'));
      }, GIF_WORKER_TIMEOUT_MS);
      pending.set(id, {
        resolve: (result) => {
          finish();
          resolve(result);
        },
        reject: fail,
      });

      try {
        const request: WorkerRequest = { type: 'gif-optimize', id, buffer };
        worker.postMessage(request, [buffer]);
      } catch {
        fail(new Error('無法送出 GIF，請重試'));
      }
    });
  }, []);

  const cleanSvgViaWorker = useCallback(
    (buffer: ArrayBuffer, settings: SvgSettings): Promise<{ buffer: ArrayBuffer; report: SvgCleanReport }> => {
      const worker = workerRef.current;
      if (!worker) return Promise.reject(new Error('工具還在載入，請稍候再試'));
      const id = `svg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise((resolve, reject) => {
        svgPendingRef.current.set(id, { resolve, reject });
        const req: WorkerRequest = { type: 'svg-clean', id, buffer, settings };
        worker.postMessage(req, [buffer]);
      });
    },
    [],
  );

  const zipViaWorker = useCallback(
    (files: Array<{ name: string; buffer: ArrayBuffer }>): Promise<ArrayBuffer> => {
      const worker = workerRef.current;
      if (!worker) return Promise.reject(new Error('工具還在載入，請稍候再試'));
      const id = `zip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      return new Promise((resolve, reject) => {
        zipPendingRef.current.set(id, { resolve, reject });
        const req: WorkerRequest = { type: 'zip', id, files };
        worker.postMessage(
          req,
          files.map((f) => f.buffer),
        );
      });
    },
    [],
  );

  const addFiles = useCallback(async (files: File[]) => {
    const created: ImageTask[] = files.map((file) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      file,
      previewUrl: URL.createObjectURL(file),
      status: 'idle',
      beforeReport: null,
      crop: null,
      output: null,
      processedWith: null,
      error: null,
    }));

    setTasks((prev) => [...created, ...prev]);

    const worker = workerRef.current;
    if (!worker) return;

    for (const item of created) {
      try {
        const buffer = await item.file.arrayBuffer();
        const req: WorkerRequest = { type: 'inspect', id: `inspect:${item.id}`, buffer };
        worker.postMessage(req, [buffer]);
      } catch {
        failImageTask(item.id, '無法讀取或檢查圖片，請重試', true);
      }
    }
  }, [failImageTask]);

  const processTask = useCallback(
    async (task: ImageTask, opts: ProcessOptions, index: number) => {
      const worker = workerRef.current;
      if (!worker || !wasmReady) return;
      const pending = pendingImageTasks.current;
      const existing = pending.get(task.id);
      if (existing) return existing.done;

      setTasks((prev) =>
        prev.map((item) => (item.id === task.id ? { ...item, status: 'processing', error: null } : item)),
      );
      const requestId = `${task.id}:${++nextImageRequest.current}`;
      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      const operation = {
        requestId,
        done,
        processedWith: { options: opts, crop: task.crop, index },
        finish() {
          pending.delete(task.id);
          resolveDone();
        },
      };
      pending.set(task.id, operation);

      try {
        const buffer = opts.mode === 'compress' && isSvgFile(task.file)
          ? await rasterizeSvg(task.file, ({ width, height }) => {
            const plan = planOutput(width, height, opts, { crop: task.crop, enlarge: true });
            return plan.width / (plan.rotated ? plan.crop.sh : plan.crop.sw);
          })
          : await task.file.arrayBuffer();
        if (pending.get(task.id) === operation) {
          const req: WorkerRequest = {
            type: 'process',
            id: requestId,
            fileName: task.file.name,
            buffer,
            options: supportsTarget(opts) ? opts : { ...opts, targetBytes: null },
            crop: task.crop,
            index,
          };
          worker.postMessage(req, [buffer]);
        }
      } catch (failure) {
        if (pending.get(task.id) === operation) {
          failImageTask(task.id, failure instanceof UnreadableImageError ? failure.message : '無法讀取或送出圖片，請重試');
          operation.finish();
        }
      }
      return done;
    },
    [failImageTask, wasmReady],
  );

  const processAll = useCallback(async () => {
    const waiting = tasks.map((task, i) => ({ task, index: i + 1 }))
      .filter(({ task, index }) => !isUpToDate(task, options, index));
    if (waiting.length === 0) return;
    batchCancelRef.current = false;
    setBatchProgress({ done: 0, total: waiting.length });
    try {
      for (const [i, { task, index }] of waiting.entries()) {
        if (batchCancelRef.current) break;
        await processTask(task, options, index);
        setBatchProgress({ done: i + 1, total: waiting.length });
      }
    } finally {
      setBatchProgress(null);
      batchCancelRef.current = false;
    }
  }, [tasks, options, processTask]);

  const cancelBatch = useCallback(() => {
    batchCancelRef.current = true;
  }, []);

  const removeTask = useCallback((id: string) => {
    setTasks((prev) => {
      const target = prev.find((t) => t.id === id);
      if (target) {
        URL.revokeObjectURL(target.previewUrl);
        if (target.output?.url) URL.revokeObjectURL(target.output.url);
      }
      return prev.filter((t) => t.id !== id);
    });
    setCompareId((curr) => (curr === id ? null : curr));
  }, []);

  const applyCrop = useCallback((ids: readonly string[], crop: CropSelection | null) => {
    setTasks((prev) => prev.map((task) => (ids.includes(task.id) ? { ...task, crop } : task)));
    setCropId(null);
  }, []);

  const clearAll = useCallback(() => {
    for (const task of tasks) {
      URL.revokeObjectURL(task.previewUrl);
      if (task.output?.url) URL.revokeObjectURL(task.output.url);
    }
    setTasks([]);
    setCompareId(null);
  }, [tasks]);

  const downloadSingle = useCallback((task: ImageTask) => {
    if (!task.output) return;
    const link = document.createElement('a');
    link.href = task.output.url;
    link.download = task.output.fileName;
    link.click();
  }, []);

  const downloadBatchZip = useCallback(async () => {
    const ready = tasks.flatMap(({ status, output }) => (status === 'done' && output ? [output] : []));
    if (ready.length === 0) return;

    setZipping(true);
    setZipError(null);
    const names = uniqueNames(ready.map(({ fileName }) => fileName));
    const files: Array<{ name: string; buffer: ArrayBuffer }> = [];

    try {
      for (const [index, { blob }] of ready.entries()) {
        files.push({ name: names[index], buffer: await blob.arrayBuffer() });
      }
      const url = URL.createObjectURL(new Blob([await zipViaWorker(files)], { type: 'application/zip' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'media-craft-batch.zip';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setZipError('無法打包 ZIP，請減少張數再試，或改為逐張下載');
    } finally {
      setZipping(false);
    }
  }, [tasks, zipViaWorker]);

  const finished = useMemo(() => tasks.filter((t) => t.status === 'done' && t.output), [tasks]);
  const summary = useMemo(() => {
    const totalBefore = finished.reduce((acc, t) => acc + t.file.size, 0);
    const totalAfter = finished.reduce((acc, t) => acc + (t.output?.byteLength ?? 0), 0);
    const strippedCount = finished.filter((t) => t.beforeReport?.hasPrivacyRisk).length;
    return {
      totalBefore,
      totalAfter,
      savings: formatSavings(totalBefore, totalAfter),
      strippedCount,
    };
  }, [finished]);

  const compareTask = useMemo(
    () => tasks.find((t) => t.id === compareId && t.output !== null) ?? null,
    [tasks, compareId],
  );

  const cropTask = tasks.find((t) => t.id === cropId) ?? null;
  const sameSizeIds = tasks.filter(({ id, beforeReport: report }) => id !== cropId && report?.width && report.height
    && report.width === cropTask?.beforeReport?.width && report.height === cropTask.beforeReport.height).map(({ id }) => id);

  const waiting = tasks.filter((task, i) => !isUpToDate(task, options, i + 1));
  const waitingCount = waiting.length;
  const failedCount = waiting.filter(({ status }) => status === 'error').length;
  const countText = [
    finished.length > 0 && `已完成 ${finished.length} 張`,
    failedCount > 0 && `${failedCount} 張失敗`,
    waitingCount > failedCount && `${waitingCount - failedCount} 張待處理`,
  ].filter(Boolean).join('，');

  const tools: Record<Exclude<ModuleId, 'image'>, ReactNode> = {
    svg: <SvgWorkbench wasmReady={wasmReady} cleanSvg={cleanSvgViaWorker} buildZip={zipViaWorker} />,
    watermark: <WatermarkWorkbench />,
    info: <Suspense fallback={<p role="status">正在載入檔案資訊…</p>}><InfoWorkbench /></Suspense>,
    collage: <CollageWorkbench />,
    sticker: <Suspense fallback={<p role="status">正在載入貼圖工具…</p>}><StickerWorkbench wasmReady={wasmReady} buildZip={zipViaWorker} /></Suspense>,
    frame: <Suspense fallback={<p role="status">正在載入邊框與圓角…</p>}><FrameWorkbench /></Suspense>,
    split: <Suspense fallback={<p role="status">正在載入圖片分割…</p>}><SplitWorkbench wasmReady={wasmReady} buildZip={zipViaWorker} /></Suspense>,
    favicon: <FaviconWorkbench wasmReady={wasmReady} generate={generateFavicon} />,
    colors: <Suspense fallback={<p role="status">正在載入查色碼工具…</p>}><ColorsWorkbench /></Suspense>,
    'qr-code': <Suspense fallback={<p role="status">正在載入 QR Code 工具…</p>}><QrWorkbench /></Suspense>,
    barcode: <Suspense fallback={<p role="status">正在載入條碼工具…</p>}><BarcodeWorkbench /></Suspense>,
    gif: <GifWorkbench wasmReady={wasmReady} wasmUrl={WASM_URL} optimize={optimizeGif} />,
    'gif-edit': <Suspense fallback={<p role="status">正在載入 GIF 編輯…</p>}><GifEditWorkbench wasmReady={wasmReady} wasmUrl={WASM_URL} /></Suspense>,
    'video-split': <Suspense fallback={<p role="status">正在載入影片工具…</p>}><MediaSplit kind="video" /></Suspense>,
    'audio-batch': <Suspense fallback={<p role="status">正在載入批次轉換音訊…</p>}><AudioBatch /></Suspense>,
    rename: <Suspense fallback={<p role="status">正在載入批次改檔名…</p>}><RenameWorkbench /></Suspense>,
    'audio-tags': <Suspense fallback={<p role="status">正在載入歌曲資訊…</p>}><SongTagsWorkbench /></Suspense>,
    'audio-split': <Suspense fallback={<p role="status">正在載入音訊工具…</p>}><MediaSplit kind="audio" /></Suspense>,
    'video-batch': <Suspense fallback={<p role="status">正在載入批次處理影片…</p>}><VideoBatch wasmReady={wasmReady} encodeWav={encodeWavViaWorker} /></Suspense>,
    'video-merge': <VideoMerge />,
    'video-layout': <Suspense fallback={<p role="status">正在載入影片並排…</p>}><VideoLayout /></Suspense>,
    'audio-merge': <AudioMerge />,
    'gif-maker': <GifMaker wasmReady={wasmReady} wasmUrl={WASM_URL} />,
    'photo-video': <Suspense fallback={<p role="status">正在載入照片做成影片…</p>}><PhotoVideo /></Suspense>,
    video: <VideoWorkbench wasmReady={wasmReady} encodeWav={encodeWavViaWorker} unsupported={unsupported} />,
    audio: <AudioWorkbench wasmReady={wasmReady} encodeWav={encodeWavViaWorker} />,
    pdf: <PdfWorkbench wasmReady={wasmReady} buildZip={zipViaWorker} />,
    scan: <Suspense fallback={<p role="status">正在載入掃描工具…</p>}><ScanWorkbench wasmReady={wasmReady} buildZip={zipViaWorker} /></Suspense>,
    cutout: <Suspense fallback={<p role="status">正在載入去背工具…</p>}><CutoutWorkbench /></Suspense>,
    retouch: <Suspense fallback={<p role="status">正在載入修圖工具…</p>}><RetouchWorkbench /></Suspense>,
    'id-photo': <Suspense fallback={<p role="status">正在載入證件照…</p>}><IdPhotoWorkbench /></Suspense>,
    redact: <Suspense fallback={<p role="status">正在載入圖片打碼…</p>}><RedactWorkbench /></Suspense>,
    annotate: <Suspense fallback={<p role="status">正在載入圖片標註…</p>}><AnnotateWorkbench /></Suspense>,
  };

  const imageWorkbench = (
    <>
      <Hero tool="image" mode={options.mode}>縮小檔案、轉換格式、裁切、旋轉與調色，並清除照片裡的拍攝地點與相機資訊。可以一次處理多張。</Hero>

      <FilePicker what="圖片" accept={IMAGE_ACCEPT} accepts={isAcceptedImageFile} multiple
        formats="JPEG、PNG、WebP、AVIF、GIF、BMP、SVG、ICO" limits="單檔最大 100 MB" maxBytes={IMAGE_MAX_BYTES}
        inputId="file-picker" current={tasks.length ? `已加入 ${tasks.length} 張圖片` : undefined}
        onFiles={(files) => void addFiles(files)} />

      <section className="panel controls" aria-label="處理設定">
        <ModeSwitch label="處理模式" modes={IMAGE_MODES} value={options.mode}
          onChange={(mode) => setOptions((prev) => ({ ...prev, mode }))} />

        {options.mode === 'compress' && (
          <div className="controls-grid">
            <div className="field">
              <label htmlFor="output-format" className="field__label">
                輸出格式
              </label>
              <select
                id="output-format"
                className="field__input"
                value={options.outputFormat}
                aria-describedby={unsupported.length > 0 ? 'output-format-hint' : undefined}
                onChange={(e) =>
                  setOptions((prev) => ({ ...prev, outputFormat: e.target.value as OutputFormat }))
                }
              >
                <option value="image/webp" disabled={unsupported.includes('image/webp')}>WebP（檔案小，適合網頁）</option>
                <option value="image/jpeg">JPEG（相容性最高，透明處會變白）</option>
                <option value="image/png">PNG（保留透明，適合截圖與圖示）</option>
                <option value="image/avif" disabled={unsupported.includes('image/avif')}>AVIF（檔案更小，舊裝置可能打不開）</option>
                <option value="image/bmp">BMP（無壓縮）</option>
                <option value="image/x-icon">ICO（圖示，最大 256 px）</option>
              </select>
              {unsupported.length > 0 && (
                <span id="output-format-hint" className="field__hint">這個瀏覽器無法輸出 {unsupported.map(formatName).join('、')}</span>
              )}
            </div>

            <ImageOutputFields options={options} onChange={(change) => setOptions((prev) => ({ ...prev, ...change }))} />

            <div className="field">
              <label htmlFor="crop-ratio" className="field__label">
                整批裁切（從中央裁）
              </label>
              <select
                id="crop-ratio"
                className="field__input"
                value={options.cropRatio}
                onChange={(e) =>
                  setOptions((prev) => ({ ...prev, cropRatio: e.target.value as CropRatio }))
                }
              >
                <option value="original">維持原比例</option>
                <option value="1:1">1:1（正方形，適合頭像）</option>
                <option value="4:3">4:3（一般相片）</option>
                <option value="16:9">16:9（寬螢幕、影片封面）</option>
                <option value="3:2">3:2（單眼相機）</option>
                <option value="9:16">9:16（手機直式）</option>
              </select>
              <span className="field__hint">想自己選範圍，按圖片旁的「裁切／轉正」</span>
            </div>

            <div className="field">
              <span className="field__label">
                旋轉與翻轉
                {options.rotate !== 0 || options.flipH || options.flipV
                  ? `（${options.rotate}°${options.flipH ? ' · 水平翻轉' : ''}${options.flipV ? ' · 垂直翻轉' : ''}）`
                  : ''}
              </span>
              <div className="transform-toolbar" role="group" aria-label="旋轉與翻轉">
                <button
                  type="button"
                  className="btn btn--secondary btn--compact"
                  onClick={() =>
                    setOptions((prev) => ({
                      ...prev,
                      rotate: (((prev.rotate + 270) % 360) as RotationDeg),
                    }))
                  }
                >
                  ↺ 左轉 90°
                </button>
                <button
                  type="button"
                  className="btn btn--secondary btn--compact"
                  onClick={() =>
                    setOptions((prev) => ({
                      ...prev,
                      rotate: (((prev.rotate + 90) % 360) as RotationDeg),
                    }))
                  }
                >
                  ↻ 右轉 90°
                </button>
                <button
                  type="button"
                  className={`btn btn--secondary btn--compact ${options.flipH ? 'btn--active' : ''}`}
                  aria-pressed={options.flipH}
                  onClick={() => setOptions((prev) => ({ ...prev, flipH: !prev.flipH }))}
                >
                  ⇄ 水平翻轉
                </button>
                <button
                  type="button"
                  className={`btn btn--secondary btn--compact ${options.flipV ? 'btn--active' : ''}`}
                  aria-pressed={options.flipV}
                  onClick={() => setOptions((prev) => ({ ...prev, flipV: !prev.flipV }))}
                >
                  ⇅ 垂直翻轉
                </button>
                {(options.rotate !== 0 || options.flipH || options.flipV) && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--compact"
                    onClick={() =>
                      setOptions((prev) => ({ ...prev, rotate: 0, flipH: false, flipV: false }))
                    }
                  >
                    重設
                  </button>
                )}
              </div>
            </div>

            <div className="field">
              <label htmlFor="filename-template" className="field__label">
                檔名規則
              </label>
              <input
                id="filename-template"
                type="text"
                className="field__input"
                value={options.fileNameTemplate}
                placeholder="{name}-craft"
                onChange={(e) =>
                  setOptions((prev) => ({ ...prev, fileNameTemplate: e.target.value }))
                }
              />
              <span className="field__hint">
                {'{name}'} 原檔名、{'{width}'} {'{height}'} 寬高、{'{index}'} 順序。預覽：
                {formatOutputFileName(
                  'photo.jpg',
                  options.outputFormat === 'image/jpeg'
                    ? 'jpg'
                    : options.outputFormat === 'image/x-icon'
                      ? 'ico'
                      : options.outputFormat.replace('image/', ''),
                  options.fileNameTemplate,
                  { width: 1280, height: 720, index: 1 },
                )}
              </span>
            </div>
          </div>
        )}
        {options.mode === 'compress' && (
          <ImageColorFields options={options} tasks={tasks} open={entries.image?.part === 'color'}
            onChange={(change) => setOptions((prev) => ({ ...prev, ...change }))} />
        )}
      </section>

      {tasks.length > 0 && (
        <section className="panel queue" aria-label="圖片清單">
          <div className="queue__bar">
            <strong>共 {tasks.length} 張圖片</strong>
            <button type="button" className="btn btn--ghost" disabled={batchProgress !== null} onClick={clearAll}>清空</button>
          </div>

          <ul className="task-list">
            {tasks.map((task, i) => {
              const report = task.beforeReport;
              const outdated = task.status === 'done' && !isUpToDate(task, options, i + 1);
              const savings = task.output
                ? formatSavings(task.file.size, task.output.byteLength)
                : null;
              return (
                <li key={task.id} className="task-card">
                  <img
                    src={task.output?.url ?? task.previewUrl}
                    alt={task.file.name}
                    className="task-card__thumb"
                  />
                  <div className="task-card__body">
                    <div className="task-card__top">
                      <strong className="task-card__name">{task.file.name}</strong>
                      <span className="task-card__dims">
                        {report?.width && report?.height
                          ? `${report.width} × ${report.height}`
                          : report ? '尺寸不明' : '讀取中…'}
                        {' · '}
                        {formatBytes(task.file.size)}
                      </span>
                    </div>

                    <div className="badges">
                      {report && report.tagsFound.length > 0 && (
                        <span className={`badge ${task.status !== 'done' && report.hasGps ? 'badge--warn' : 'badge--info'}`}>
                          {task.status === 'done' ? '已清除' : '含有'}：
                          {describeTags(report.tagsFound)}
                          {report.cameraModel ? `（${report.cameraModel}）` : ''}
                        </span>
                      )}
                      {report && report.format !== 'unknown' && !report.hasPrivacyRisk && (
                        <span className="badge badge--ok">沒有隱私資訊</span>
                      )}
                      {task.output && savings && (
                        <span className={`badge ${savings.reduced ? 'badge--ok' : 'badge--info'}`}>
                          輸出 {formatName(task.output.blob.type)} · {task.output.width} × {task.output.height} · {formatBytes(task.output.byteLength)}
                          {/* 向量圖轉點陣圖一定變大，比例沒有參考價值。 */}
                          {!isSvgFile(task.file) && `（${savings.label}）`}
                        </span>
                      )}
                      {task.crop && options.mode === 'compress' && (
                        <span className="badge badge--info">{task.crop.angle ? `轉正：${angleLabel(task.crop.angle)}` : '自選裁切範圍'}</span>
                      )}
                      {outdated && <span className="badge badge--warn">設定已改，下載的是先前的結果</span>}
                      {task.output?.target && (
                        <span className={`badge ${task.output.target.reached ? 'badge--info' : 'badge--warn'}`}>
                          {describeTarget(task.output.target)}
                        </span>
                      )}
                    </div>

                    {savings?.larger && !outdated && !isSvgFile(task.file) && (
                      <p className="field__hint">{explainLargerImage(task.output!.blob.type)}</p>
                    )}
                    {task.error && (
                      <p className="task-card__error" role="alert">
                        {task.error}
                      </p>
                    )}
                  </div>

                  <div className="task-card__actions">
                    {options.mode === 'compress' && (
                      <button
                        type="button"
                        className="btn btn--secondary"
                        disabled={task.status === 'processing'}
                        aria-label={`裁切與轉正 ${task.file.name}`}
                        onClick={() => setCropId(task.id)}
                      >
                        裁切／轉正
                      </button>
                    )}
                    {task.status === 'done' && task.output && (
                      <>
                        {!outdated && (
                          <button
                            type="button"
                            className="btn btn--secondary"
                            onClick={() => setCompareId(task.id)}
                          >
                            比較
                          </button>
                        )}
                        <button
                          type="button"
                          className={`btn ${outdated ? 'btn--secondary' : 'btn--primary'}`}
                          onClick={() => downloadSingle(task)}
                        >
                          下載 {formatName(task.output.blob.type)}
                        </button>
                      </>
                    )}
                    {(task.status !== 'done' || outdated) && (
                      <button
                        type="button"
                        className={`btn ${outdated ? 'btn--primary' : 'btn--secondary'}`}
                        disabled={!wasmReady || task.status === 'processing'}
                        onClick={() => void processTask(task, options, i + 1)}
                      >
                        {task.status === 'processing' ? '處理中…' : outdated ? '重新處理' : task.status === 'error' ? '重試' : '處理'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn--ghost"
                      onClick={() => removeTask(task.id)}
                      aria-label={`移除 ${task.file.name}`}
                    >
                      ✕
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {tasks.length > 0 && (
        <ActionBar error={zipError} progress={batchProgress && Math.round((batchProgress.done / batchProgress.total) * 100)}
          status={batchProgress ? `處理中 ${batchProgress.done}／${batchProgress.total} 張` : finished.length === 0 ? countText : (
            <>
              <strong>{countText}</strong>
              <span className="muted">
                {formatBytes(summary.totalBefore)} → {formatBytes(summary.totalAfter)}
                {!finished.some(({ file }) => isSvgFile(file)) && `（${summary.savings.label}）`}
                {summary.strippedCount > 0 && ` · 已清除 ${summary.strippedCount} 張的隱私資訊`}
              </span>
            </>
          )}>
          {(batchProgress || waitingCount > 0) && (
            <button type="button" className="btn btn--primary" disabled={!wasmReady || batchProgress !== null} onClick={() => void processAll()}>
              {batchProgress ? '處理中…' : `${failedCount === waitingCount ? '重試' : '開始處理'}（${waitingCount} 張）`}
            </button>
          )}
          {batchProgress && <button type="button" className="btn btn--secondary" onClick={cancelBatch}>取消</button>}
          {!batchProgress && finished.length > 0 && <ContinueButton onUse={(deliver) => {
            const names = uniqueNames(finished.map(({ output }) => output!.fileName));
            deliver(...finished.map(({ output }, index) => new File([output!.blob], names[index], { type: output!.blob.type })));
          }} />}
          {!batchProgress && finished.length > 0 && (
            <button type="button" className={`btn ${waitingCount > 0 ? 'btn--secondary' : 'btn--primary'}`} disabled={zipping}
              onClick={() => (finished.length === 1 ? downloadSingle(finished[0]) : void downloadBatchZip())}>
              {finished.length === 1 ? `下載 ${formatName(finished[0].output!.blob.type)}` : zipping ? '打包中…' : '下載全部（ZIP）'}
            </button>
          )}
        </ActionBar>
      )}
    </>
  );

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar__inner">
          <div className="topbar__left">
            <button
              ref={menuButtonRef}
              type="button"
              className="icon-btn topbar__menu-mobile"
              onClick={() => setMobileNavOpen((open) => !open)}
              aria-label={mobileNavOpen ? '關閉工具列表' : '開啟工具列表'}
              aria-expanded={mobileNavOpen}
              aria-controls="workbench-sidebar"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            </button>
            <button
              type="button"
              className="icon-btn topbar__menu-desktop"
              onClick={() => setSidebarCollapsed((c) => !c)}
              aria-label={sidebarCollapsed ? '展開側邊欄' : '收合側邊欄'}
              aria-expanded={!sidebarCollapsed}
              aria-controls="workbench-sidebar"
              title={sidebarCollapsed ? '展開側邊欄' : '收合側邊欄'}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <path d="M9 4v16" />
              </svg>
            </button>

            <a className="brand" href={import.meta.env.BASE_URL} aria-label={activeLabel ? `media-craft，回到首頁（目前是${activeLabel}）` : 'media-craft'}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.preventDefault();
                open(null);
              }}>
              <img
                src={`${import.meta.env.BASE_URL}favicon.svg`}
                alt=""
                width={32}
                height={32}
                className="brand__icon"
              />
              <span className="brand__name">media-craft</span>
              {activeLabel && <span className="brand__sep" aria-hidden="true">/</span>}
              {activeLabel && <span className="brand__module">{activeLabel}</span>}
            </a>
          </div>

          <div className="topbar__right">
            <span className="privacy-pill" title="檔案只在瀏覽器裡處理，網站設定也禁止對外傳送">
              <span className={`dot ${wasmReady ? 'dot--ok' : ''}`} aria-hidden="true" />
              {!wasmReady ? '正在載入工具…' : offlineReady ? '檔案不會上傳，沒有網路也能用' : '檔案不會上傳'}
            </span>
            <select className="field__input theme-select" aria-label="外觀主題" value={theme}
              onChange={(event) => setTheme(event.target.value as ThemePreference)}>
              {THEME_OPTIONS.map((opt) => <option key={opt.id} value={opt.id}>{opt.label}</option>)}
            </select>
          </div>
        </div>
      </header>

      <div className={`workbench ${sidebarCollapsed ? 'workbench--collapsed' : ''}`}>
        {mobileNavOpen && (
          <div
            className="sidebar-backdrop"
            aria-hidden="true"
            onClick={() => setMobileNavOpen(false)}
          />
        )}

        <aside
          ref={sidebarRef}
          id="workbench-sidebar"
          className={`sidebar ${sidebarCollapsed ? 'sidebar--collapsed' : ''} ${mobileNavOpen ? 'sidebar--mobile-open' : ''}`}
          aria-label="工具列表"
        >
          {/* 首頁中間已經有搜尋框，不重複放。 */}
          {activeModule && (
            <form
              className="sidebar__search"
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                if (searching && found[0] && !searchNote) open(found[0]);
              }}
            >
              <input
                type="search"
                className="field__input"
                placeholder="搜尋功能"
                aria-label="搜尋功能"
                value={toolQuery}
                onChange={(event) => setToolQuery(event.target.value)}
              />
            </form>
          )}

          {searching ? (
            <div className="sidebar__section" role="group" aria-label="搜尋結果">
              {searchNote && <p className="sidebar__empty" role="status">{searchNote}</p>}
              {found.map((feature) => (
                <button key={feature.title} type="button" className="sidebar-item" onClick={() => open(feature)}>
                  <span className="sidebar-item__icon"><ModuleIcon id={feature.tool} /></span>
                  <span className="sidebar-item__text">{feature.title}</span>
                </button>
              ))}
            </div>
          ) : (
            <>
              <button type="button" className={`sidebar-item ${activeModule ? '' : 'sidebar-item--active'}`} title="首頁"
                aria-current={activeModule ? undefined : 'page'} onClick={() => open(null)}>
                <span className="sidebar-item__icon">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m3 11 9-8 9 8M5.5 9v11h13V9" />
                  </svg>
                </span>
                <span className="sidebar-item__text">首頁</span>
              </button>
              {MODULE_GROUPS.map(({ title, modules }) => {
                const isOpen = openCategory === title;
                return (
                  <div key={title} className="sidebar__section" role="group" aria-label={title}>
                    <button type="button" title={title} aria-expanded={isOpen}
                      className={`sidebar-item sidebar-category ${activeModule && categoryOf(activeModule) === title ? 'sidebar-category--current' : ''}`}
                      onClick={() => {
                        // 窄的側欄放不下工具名稱，先展開再列。
                        const wasHidden = sidebarCollapsed && !mobileNavOpen;
                        if (wasHidden) {
                          setSidebarCollapsed(false);
                          setToolQuery('');
                        }
                        setOpenCategory(isOpen && !wasHidden ? null : title);
                      }}>
                      <span className="sidebar-item__icon"><ModuleIcon id={modules[0]!.id} /></span>
                      <span className="sidebar-item__text">{title}</span>
                      <svg className="sidebar-category__arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m9 6 6 6-6 6" />
                      </svg>
                    </button>
                    {isOpen && modules.map((mod) => (
                      <button key={mod.id} type="button" title={mod.label}
                        className={`sidebar-item sidebar-tool ${activeModule === mod.id ? 'sidebar-item--active' : ''}`}
                        aria-current={activeModule === mod.id ? 'page' : undefined} onClick={() => open({ tool: mod.id })}>
                        <span className="sidebar-item__text">{mod.label}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </>
          )}
        </aside>

        <div className="workspace">
          <ContinueWith value={continueWith}>
          <OpenFeature value={open}>
          <main className="main">
            {wasmError && (
              <div className="alert alert--error" role="alert">
                {wasmError}
              </div>
            )}
            <ToolPane active={activeModule === null}>
              <FeatureHome given={handed} recent={recent} onOpen={open} onForget={() => setRecent(clearRecent())} />
            </ToolPane>
            {MODULES.filter(({ id }) => openedModules.includes(id)).map(({ id }) => (
              <ToolPane key={id} active={id === activeModule} entry={entries[id]}>
                {id === 'image' ? imageWorkbench : tools[id]}
              </ToolPane>
            ))}
          </main>
          </OpenFeature>
          </ContinueWith>

          <footer className="footer">
            <p>
              media-craft · 以 Rust 與 WebAssembly 打造，檔案只在你的瀏覽器裡處理
            </p>
            <p>
              <a href={`${import.meta.env.BASE_URL}licenses/index.html`}>第三方授權聲明</a>
            </p>
          </footer>
        </div>
      </div>

      {compareTask && (
        <CompareModal
          task={compareTask}
          onClose={() => setCompareId(null)}
          onDownload={downloadSingle}
        />
      )}
      {cropTask && (
        <CropDialog
          key={cropTask.id}
          task={cropTask}
          options={options}
          sameSizeCount={sameSizeIds.length}
          onApply={(crop, toSameSize) => applyCrop(toSameSize ? [cropTask.id, ...sameSizeIds] : [cropTask.id], crop)}
          onClose={() => setCropId(null)}
        />
      )}
    </div>
  );
}
