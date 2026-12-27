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
import { ImageSettings } from './components/ImageSettings';
import { WatermarkWorkbench } from './components/WatermarkWorkbench';
import { GifMaker } from './components/GifMaker';
import { GifWorkbench } from './components/GifWorkbench';
import { PdfWorkbench } from './components/PdfWorkbench';
import { SvgWorkbench } from './components/SvgWorkbench';
import { ModuleIcon } from './components/ModuleIcon';
import { entryFor, OpenFeature, type ToolEntry, ToolPane } from './components/ToolPane';
import { VideoMerge } from './components/VideoMerge';
import { VideoWorkbench } from './components/VideoWorkbench';
import { angleLabel } from './lib/straighten';
import { UnreadableImageError } from './lib/decode-image';
import type { FaviconOptions } from './lib/favicon-kit';
import { formatBytes, formatSavings, uniqueNames } from './lib/format';
import { searchFeatures, type Feature } from './lib/features';
import { addressOf, placeAt } from './lib/address';
import { categoryOf, MODULES, MODULE_GROUPS, SITE_TITLE, type CategoryTitle, type ModuleId, type Place } from './lib/modules';
import { addRecent, clearRecent, readRecent } from './lib/recent-features';
import { formatName } from './lib/image-encoders';
import { PSD_ACCEPT, RAW_ACCEPT } from './lib/file-accept';
import { explainLargerImage, isAcceptedImageFile, planOutput } from './lib/image-file';
import { DEFAULT_IMAGE_SETTINGS, isExactWebp, missingFormats, settingsFor, supportsTarget } from './lib/image-settings';
import { describeTags } from './lib/metadata-labels';
import { onFilesOpened } from './lib/launch-files';
import { useOfflineReady } from './lib/offline';
import { isSvgFile, rasterizeSvg } from './lib/rasterize-svg';
import { describeTarget } from './lib/target-size';
import { currentWasmUrl } from './lib/wasm-url';
import type { SvgSettings } from './lib/svg-settings';
import type {
  CropSelection,
  FaviconBundle,
  ImageTask,
  OutputFormat,
  ProcessMode,
  ProcessOptions,
  SvgCleanReport,
  TaskWork,
  WorkerRequest,
  WorkerResponse,
} from './types';

const GIF_WORKER_TIMEOUT_MS = 30_000;
const IMAGE_MAX_BYTES = 100 * 1024 * 1024;
const AnnotateWorkbench = lazy(() => import('./components/AnnotateWorkbench'));
const GifEditWorkbench = lazy(() => import('./components/GifEditWorkbench'));
const MovingConvert = lazy(() => import('./components/MovingConvert'));
const PhotoVideo = lazy(() => import('./components/PhotoVideo'));
const AudioVideo = lazy(() => import('./components/AudioVideo'));
const AudioMix = lazy(() => import('./components/AudioMix'));
const VideoLayout = lazy(() => import('./components/VideoLayout'));
const VideoKey = lazy(() => import('./components/VideoKey'));
const VideoSteady = lazy(() => import('./components/VideoSteady'));
const VideoNoise = lazy(() => import('./components/VideoNoise'));
const VideoShots = lazy(() => import('./components/VideoShots'));
const CutoutWorkbench = lazy(() => import('./components/CutoutWorkbench'));
const IdPhotoWorkbench = lazy(() => import('./components/IdPhotoWorkbench'));
const RedactWorkbench = lazy(() => import('./components/RedactWorkbench'));
const ScanWorkbench = lazy(() => import('./components/ScanWorkbench'));
const IdCopyWorkbench = lazy(() => import('./components/IdCopyWorkbench'));
const AudioBatch = lazy(() => import('./components/AudioBatch'));
const MediaSplit = lazy(() => import('./components/MediaSplit'));
const VideoBatch = lazy(() => import('./components/VideoBatch'));
const SubtitleWorkbench = lazy(() => import('./components/SubtitleWorkbench'));
const VectorWorkbench = lazy(() => import('./components/VectorWorkbench'));
const ColorsWorkbench = lazy(() => import('./components/ColorsWorkbench'));
const QrWorkbench = lazy(() => import('./components/QrWorkbench'));
const BarcodeWorkbench = lazy(() => import('./components/BarcodeWorkbench'));
const CodeReader = lazy(() => import('./components/CodeReader'));
const InfoWorkbench = lazy(() => import('./components/InfoWorkbench'));
const FrameWorkbench = lazy(() => import('./components/FrameWorkbench'));
const StickerWorkbench = lazy(() => import('./components/StickerWorkbench'));
const PhotoNotesWorkbench = lazy(() => import('./components/PhotoNotesWorkbench'));
const LabelWorkbench = lazy(() => import('./components/LabelWorkbench'));
const PhotoDuplicates = lazy(() => import('./components/PhotoDuplicates'));
const RenameWorkbench = lazy(() => import('./components/RenameWorkbench'));
const SongTagsWorkbench = lazy(() => import('./components/SongTagsWorkbench'));
const RawWorkbench = lazy(() => import('./components/RawWorkbench'));
const SplitWorkbench = lazy(() => import('./components/SplitWorkbench'));
const RetouchWorkbench = lazy(() => import('./components/RetouchWorkbench'));

const IMAGE_ACCEPT =
  `image/jpeg,image/png,image/webp,image/avif,image/gif,image/bmp,image/svg+xml,image/x-icon,image/tiff,.avif,.svg,.ico,.tif,.tiff,${PSD_ACCEPT},${RAW_ACCEPT}`;

/** 這件事要在裁切視窗裡做。 */
const opensCrop = (feature?: Feature) => feature?.preset === 'crop' || feature?.preset === 'straighten';

/** 做出來會不會一樣；檔名含流水號時，位置變了就不一樣。 */
function isSameWork(work: TaskWork | null, { crop }: ImageTask, options: ProcessOptions, index: number): boolean {
  return !!work
    && (Object.keys(options) as Array<keyof ProcessOptions>).every((key) => work.options[key] === options[key])
    && (options.mode !== 'compress' || work.crop === crop)
    && (!options.fileNameTemplate.includes('{index}') || work.index === index);
}

/** 用同樣設定做過的圖片不必重做。 */
const isUpToDate = (task: ImageTask, options: ProcessOptions, index: number) => (
  task.status === 'done' && isSameWork(task.processedWith, task, options, index)
);

const hasCrop = (tasks: readonly ImageTask[], { cropRatio, rotate, flipH, flipV }: ProcessOptions) => (
  tasks.some(({ crop }) => crop) || cropRatio !== DEFAULT_IMAGE_SETTINGS.cropRatio || rotate !== 0 || flipH || flipV
);

/** 停手這麼久才開始，拖滑桿時不會一直重做。 */
const AUTO_START_MS = 400;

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

export function App() {
  const [initialPlace] = useState(() => placeAt(window.location));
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
  const [initialImageFeature] = useState(() => (initialPlace?.tool === 'image' && 'title' in initialPlace ? initialPlace : undefined));
  const [options, setOptions] = useState<ProcessOptions>(() => (
    initialImageFeature ? settingsFor(initialImageFeature, DEFAULT_IMAGE_SETTINGS, true) : DEFAULT_IMAGE_SETTINGS
  ));
  const imageFeature = useRef(initialImageFeature);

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
    if (place.tool !== 'image') return;
    const { feature, mode } = entry;
    const queued = tasksRef.current;
    if (!feature || feature === imageFeature.current) {
      if (mode) setOptions((previous) => ({ ...previous, mode: mode as ProcessMode }));
      return;
    }
    imageFeature.current = feature;
    setOptions((previous) => settingsFor(feature, previous, !!files || queued.length === 0));
    if (opensCrop(feature) && !files && queued.length === 1) setCropId(queued[0].id);
  }, []);

  useEffect(() => {
    // 舊網址（#pdf/export）換成功能自己的網址，之後複製或加書籤都是新的。
    const tidy = (place: Place | Feature | null) => {
      if (place && window.location.hash) window.history.replaceState(null, '', addressOf(place));
    };
    tidy(placeAt(window.location));
    // 上一頁、下一頁，以及工具裡 #video 這種連結，都會觸發 popstate。
    const follow = () => {
      const place = placeAt(window.location);
      show(place);
      tidy(place);
    };
    window.addEventListener('popstate', follow);
    return () => window.removeEventListener('popstate', follow);
  }, [show]);

  const activeLabel = MODULES.find(({ id }) => id === activeModule)?.label;
  const activeEntry = activeModule && entries[activeModule];
  useEffect(() => {
    // 工具的分頁標題由 Hero 決定，才會跟著選的功能。
    if (!activeModule) document.title = SITE_TITLE;
    document.documentElement.scrollTop = 0;
  }, [activeModule, activeEntry]);

  const open = useCallback((place: Parameters<typeof show>[0], files?: File[]) => {
    show(place, files);
    if (place && 'title' in place) setRecent((titles) => addRecent(titles, place.title));
    const address = new URL(addressOf(place), window.location.href).href;
    if (window.location.href !== address) window.history.pushState(null, '', address);
  }, [show]);

  const [handed, setHanded] = useState<File[]>();
  const continueWith = useCallback((...files: File[]) => {
    setHanded(files);
    open(null);
  }, [open]);

  useEffect(() => onFilesOpened((files) => continueWith(...files)), [continueWith]);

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
        setOptions((prev) => (prev.outputFormat !== 'same' && missingFormats(msg.unsupported).includes(prev.outputFormat) ? { ...prev, outputFormat: 'image/jpeg' } : prev));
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
      triedWith: null,
      error: null,
    }));

    // 只有一張時，要裁切或轉正的人不必再找按鈕。
    if (opensCrop(imageFeature.current) && created.length === 1 && tasksRef.current.length === 0) setCropId(created[0].id);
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

      const work: TaskWork = { options: opts, crop: task.crop, index };
      setTasks((prev) =>
        prev.map((item) => (item.id === task.id ? { ...item, status: 'processing', triedWith: work, error: null } : item)),
      );
      const requestId = `${task.id}:${++nextImageRequest.current}`;
      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      const operation = {
        requestId,
        done,
        processedWith: work,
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

  const processAll = useCallback(async (retry = true) => {
    const waiting = tasks.map((task, i) => ({ task, index: i + 1 }))
      .filter(({ task, index }) => !isUpToDate(task, options, index) && (retry || !isSameWork(task.triedWith, task, options, index)));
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

  // 設定改了，還沒做的就不用照舊的做完。
  useEffect(() => {
    batchCancelRef.current = true;
  }, [options]);

  /** 按下取消時的圖片與設定；沒有新的變化就不再自動開始。 */
  const [stoppedAt, setStoppedAt] = useState<{ options: ProcessOptions; tasks: readonly ImageTask[] } | null>(null);
  const isStopped = stoppedAt?.options === options
    && tasks.every(({ id, crop }) => stoppedAt.tasks.some((task) => task.id === id && task.crop === crop));
  const cancelBatch = () => {
    batchCancelRef.current = true;
    setStoppedAt({ options, tasks });
  };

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
  const untried = tasks.filter((task, i) => !isUpToDate(task, options, i + 1) && !isSameWork(task.triedWith, task, options, i + 1)).length;
  const autoStarts = wasmReady && activeModule === 'image' && cropId === null && untried > 0 && !isStopped
    && (!opensCrop(imageFeature.current) || hasCrop(tasks, options));
  useEffect(() => {
    if (!autoStarts || batchProgress) return;
    const timer = window.setTimeout(() => void processAll(false), AUTO_START_MS);
    return () => window.clearTimeout(timer);
  }, [autoStarts, batchProgress, processAll]);
  const working = batchProgress !== null || autoStarts;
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
    subtitle: <Suspense fallback={<p role="status">正在載入字幕工具…</p>}><SubtitleWorkbench /></Suspense>,
    vector: <Suspense fallback={<p role="status">正在載入圖片轉 SVG 工具…</p>}><VectorWorkbench /></Suspense>,
    raw: <Suspense fallback={<p role="status">正在載入相機 RAW 工具…</p>}><RawWorkbench /></Suspense>,
    colors: <Suspense fallback={<p role="status">正在載入查色碼工具…</p>}><ColorsWorkbench /></Suspense>,
    'qr-code': <Suspense fallback={<p role="status">正在載入 QR Code 工具…</p>}><QrWorkbench /></Suspense>,
    labels: <Suspense fallback={<p role="status">正在載入貼紙工具…</p>}><LabelWorkbench /></Suspense>,
    barcode: <Suspense fallback={<p role="status">正在載入條碼工具…</p>}><BarcodeWorkbench /></Suspense>,
    'code-reader': <Suspense fallback={<p role="status">正在載入讀取工具…</p>}><CodeReader /></Suspense>,
    gif: <GifWorkbench wasmReady={wasmReady} wasmUrl={WASM_URL} optimize={optimizeGif} />,
    'gif-edit': <Suspense fallback={<p role="status">正在載入 GIF 編輯…</p>}><GifEditWorkbench wasmReady={wasmReady} wasmUrl={WASM_URL} /></Suspense>,
    'video-split': <Suspense fallback={<p role="status">正在載入影片工具…</p>}><MediaSplit kind="video" /></Suspense>,
    'audio-batch': <Suspense fallback={<p role="status">正在載入批次轉換音訊…</p>}><AudioBatch /></Suspense>,
    'photo-notes': <Suspense fallback={<p role="status">正在載入照片日期與 DPI…</p>}><PhotoNotesWorkbench /></Suspense>,
    duplicates: <Suspense fallback={<p role="status">正在載入找出重複的照片…</p>}><PhotoDuplicates /></Suspense>,
    rename: <Suspense fallback={<p role="status">正在載入批次改檔名…</p>}><RenameWorkbench /></Suspense>,
    'audio-tags': <Suspense fallback={<p role="status">正在載入歌曲資訊…</p>}><SongTagsWorkbench /></Suspense>,
    'audio-split': <Suspense fallback={<p role="status">正在載入音訊工具…</p>}><MediaSplit kind="audio" /></Suspense>,
    'video-batch': <Suspense fallback={<p role="status">正在載入批次處理影片…</p>}><VideoBatch wasmReady={wasmReady} encodeWav={encodeWavViaWorker} /></Suspense>,
    'video-merge': <VideoMerge />,
    'video-layout': <Suspense fallback={<p role="status">正在載入影片並排…</p>}><VideoLayout /></Suspense>,
    'video-key': <Suspense fallback={<p role="status">正在載入影片綠幕去背…</p>}><VideoKey /></Suspense>,
    'video-noise': <Suspense fallback={<p role="status">正在載入影片去雜訊…</p>}><VideoNoise /></Suspense>,
    'video-shots': <Suspense fallback={<p role="status">正在載入影片自動截圖…</p>}><VideoShots /></Suspense>,
    'video-steady': <Suspense fallback={<p role="status">正在載入影片防手震…</p>}><VideoSteady /></Suspense>,
    'audio-merge': <AudioMerge />,
    'audio-mix': <Suspense fallback={<p role="status">正在載入錄音加配樂…</p>}><AudioMix /></Suspense>,
    'gif-maker': <GifMaker wasmReady={wasmReady} wasmUrl={WASM_URL} />,
    'gif-convert': <Suspense fallback={<p role="status">正在載入動圖轉檔…</p>}><MovingConvert wasmReady={wasmReady} wasmUrl={WASM_URL} /></Suspense>,
    'photo-video': <Suspense fallback={<p role="status">正在載入照片做成影片…</p>}><PhotoVideo /></Suspense>,
    'audio-video': <Suspense fallback={<p role="status">正在載入音訊轉影片…</p>}><AudioVideo /></Suspense>,
    video: <VideoWorkbench wasmReady={wasmReady} encodeWav={encodeWavViaWorker} unsupported={unsupported} />,
    audio: <AudioWorkbench wasmReady={wasmReady} encodeWav={encodeWavViaWorker} />,
    pdf: <PdfWorkbench wasmReady={wasmReady} buildZip={zipViaWorker} />,
    scan: <Suspense fallback={<p role="status">正在載入掃描工具…</p>}><ScanWorkbench wasmReady={wasmReady} buildZip={zipViaWorker} /></Suspense>,
    'id-copy': <Suspense fallback={<p role="status">正在載入證件影本…</p>}><IdCopyWorkbench /></Suspense>,
    cutout: <Suspense fallback={<p role="status">正在載入去背工具…</p>}><CutoutWorkbench /></Suspense>,
    retouch: <Suspense fallback={<p role="status">正在載入修圖工具…</p>}><RetouchWorkbench /></Suspense>,
    'id-photo': <Suspense fallback={<p role="status">正在載入證件照…</p>}><IdPhotoWorkbench /></Suspense>,
    redact: <Suspense fallback={<p role="status">正在載入圖片打碼…</p>}><RedactWorkbench /></Suspense>,
    annotate: <Suspense fallback={<p role="status">正在載入圖片標註…</p>}><AnnotateWorkbench /></Suspense>,
  };

  const imageQueue = (
    <section key="queue" className="panel queue" aria-label="圖片清單">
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
                  {outdated && !working && <span className="badge badge--warn">設定已改，下載的是先前的結果</span>}
                  {task.output?.target && (
                    <span className={`badge ${task.output.target.reached ? 'badge--info' : 'badge--warn'}`}>
                      {describeTarget(task.output.target)}
                    </span>
                  )}
                </div>

                {savings?.larger && !outdated && !isSvgFile(task.file) && (
                  <p className="field__hint">{explainLargerImage(
                    task.output!.blob.type, task.processedWith?.options.pngColors != null, task.processedWith?.options.targetBytes === null && isExactWebp(task.processedWith.options, unsupported),
                  )}</p>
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
                {task.status === 'done' && task.output && !(outdated && working) && (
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
                    {/* 只有一張時，操作列已經有下載。 */}
                    {tasks.length > 1 && (
                      <button type="button" className="btn btn--secondary" aria-label={`下載 ${task.output.fileName}`} onClick={() => downloadSingle(task)}>下載</button>
                    )}
                  </>
                )}
                {(task.status !== 'done' || outdated) && (
                  <button
                    type="button"
                    className={`btn ${outdated && !working ? 'btn--primary' : 'btn--secondary'}`}
                    disabled={!wasmReady || working || task.status === 'processing'}
                    onClick={() => void processTask(task, options, i + 1)}
                  >
                    {task.status === 'processing' ? '處理中…' : task.status === 'error' ? '重試' : working ? '等候處理' : outdated ? '重新處理' : '處理'}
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
  );
  const imageSettings = options.mode === 'compress' && (
    <ImageSettings key="settings" options={options} tasks={tasks} unsupported={unsupported} part={entries.image?.part}
      onChange={(change) => setOptions((prev) => ({ ...prev, ...change }))} />
  );

  const imageWorkbench = (
    <>
      <Hero tool="image" mode={options.mode} menu="換成其他圖片功能" busy={batchProgress !== null}>縮小檔案、轉換格式、裁切、旋轉與調色，並清除照片裡的拍攝地點與相機資訊。可以一次處理多張。</Hero>

      <FilePicker what="圖片" accept={IMAGE_ACCEPT} accepts={isAcceptedImageFile} multiple
        formats="JPEG、PNG、WebP、AVIF、GIF、BMP、SVG、ICO、TIFF、PSD、相機 RAW" limits="單檔最大 100 MB" maxBytes={IMAGE_MAX_BYTES}
        inputId="file-picker" current={tasks.length ? `已加入 ${tasks.length} 張圖片` : undefined}
        onFiles={(files) => void addFiles(files)} />

      {/* 轉正要一張一張看，所以圖片排在設定前面。 */}
      {tasks.length > 0 && (entries.image?.feature?.preset === 'straighten' ? [imageQueue, imageSettings] : [imageSettings, imageQueue])}

      {tasks.length > 0 && (
        <ActionBar error={zipError} progress={batchProgress && batchProgress.total > 1 ? Math.round((batchProgress.done / batchProgress.total) * 100) : null}
          status={working ? (
            <>
              <strong>處理中{batchProgress && batchProgress.total > 1 ? ` ${batchProgress.done}／${batchProgress.total} 張` : '…'}</strong>
              <span className="muted">原檔 {formatBytes(tasks.reduce((sum, { file }) => sum + file.size, 0))}</span>
            </>
          ) : finished.length === 0 ? countText : (
            <>
              <strong>{countText}</strong>
              <span className="muted">
                {formatBytes(summary.totalBefore)} → {formatBytes(summary.totalAfter)}
                {!finished.some(({ file }) => isSvgFile(file)) && `（${summary.savings.label}）`}
                {summary.strippedCount > 0 && ` · 已清除 ${summary.strippedCount} 張的隱私資訊`}
              </span>
            </>
          )}>
          {!working && waitingCount > 0 && (
            <button type="button" className="btn btn--primary" disabled={!wasmReady} onClick={() => void processAll()}>
              {failedCount === waitingCount ? '重試' : '開始處理'}（{waitingCount} 張）
            </button>
          )}
          {working && <button type="button" className="btn btn--secondary" onClick={cancelBatch}>取消</button>}
          {!working && finished.length > 0 && <ContinueButton onUse={(deliver) => {
            const names = uniqueNames(finished.map(({ output }) => output!.fileName));
            deliver(...finished.map(({ output }, index) => new File([output!.blob], names[index], { type: output!.blob.type })));
          }} />}
          {(working || finished.length > 0) && (
            <button type="button" className={`btn ${working || waitingCount === 0 ? 'btn--primary' : 'btn--secondary'}`} disabled={working || zipping}
              onClick={() => (finished.length === 1 ? downloadSingle(finished[0]) : void downloadBatchZip())}>
              {zipping ? '打包中…' : (working ? tasks : finished).length > 1 ? '下載全部（ZIP）' : `下載${finished.length ? ` ${formatName(finished[0].output!.blob.type)}` : '圖片'}`}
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
              media-craft · 檔案只在你的裝置上處理
            </p>
            <p>
              <a href={`${import.meta.env.BASE_URL}privacy/index.html`}>檔案與隱私</a>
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
