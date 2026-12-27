import { useContext, useEffect, useRef, useState } from 'react';
import { canDrag, isAi, isPsd, isRaw, isTiff, listNames, matchesAccept, mayNeedMp4, pickerAccept, sortFiles } from '../lib/file-accept';
import { CurrentEntry, ToolActive } from './ToolPane';

interface FilePickerProps {
  /** 畫面上的稱呼，例如「圖片」。 */
  what: string;
  accept: string;
  /** 給使用者看的格式說明，例如「JPEG、PNG、WebP」。 */
  formats: string;
  /** 大小、數量等其他限制。 */
  limits?: string;
  multiple?: boolean;
  /** 正在處理，暫時不能換檔案。 */
  disabled?: boolean;
  /** 工具還沒載入好：先收下拖進來的檔案，載入好就自動加入。 */
  loading?: boolean;
  /** 單一檔案的大小上限。 */
  maxBytes?: number;
  /** 判斷規則比 accept 寬時才需要傳。 */
  accepts?: (file: File) => boolean;
  /** 要的是原本的檔案，不必先換成瀏覽器打得開的格式。 */
  asIs?: boolean;
  /** 還沒有檔案時只用一列顯示這句話，把空間留給其他內容。 */
  prompt?: string;
  /** 已加入的檔案說明；有值時縮成一列，把空間留給結果。 */
  current?: string;
  inputId?: string;
  onFiles: (files: File[]) => void;
}

/** 所有工具共用的選檔區：按鈕、整頁拖放、貼上，並說明沒有加入的檔案。 */
export function FilePicker({
  what, accept, formats, limits, multiple = false, disabled: busy = false, loading = false, maxBytes, accepts, asIs = false, prompt, current, inputId, onFiles,
}: FilePickerProps) {
  const active = useContext(ToolActive);
  const entry = useContext(CurrentEntry);
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const waiting = useRef<File[]>([]);
  const [held, setHeld] = useState('');
  /** 看看要不要先換成 MP4 或一般圖片；要等一下時才說明進度，不然只會閃一下。 */
  const [unwrapping, setUnwrapping] = useState<false | 'checking' | { doing: string; percent: number }>(false);
  const [unwrapped, setUnwrapped] = useState('');
  const disabled = busy || loading || unwrapping !== false;

  function receive(files: File[]) {
    if (files.length === 0) return;
    if (disabled) {
      if (!loading) return setHeld('正在處理目前的檔案，完成後再加入。');
      waiting.current = files;
      return setHeld('工具正在載入，好了就會自動加入。');
    }
    const sorted = sortFiles(files, {
      accepts: accepts ?? ((file) => matchesAccept(file, accept)),
      formats,
      multiple,
      maxBytes,
    });
    setNotice(sorted.notice);
    setUnwrapped('');
    if (sorted.accepted.length === 0) return;
    if (asIs || !sorted.accepted.some((file) => mayNeedMp4(file) || isAi(file) || isTiff(file) || isPsd(file) || isRaw(file))) onFiles(sorted.accepted);
    else void unwrap(sorted.accepted, sorted.notice);
  }

  async function unwrap(files: File[], note: string) {
    setUnwrapping('checking');
    let ready = files;
    const notes: string[] = [];
    const failed: string[] = [];
    try {
      if (ready.some(isAi)) {
        const { openAis } = await import('../lib/ai-files');
        const opened = await openAis(ready);
        ready = opened.files;
        failed.push(...opened.problems);
      }
      if (ready.some(isTiff)) {
        const { openTiffs } = await import('../lib/tiff-files');
        let percent = 0;
        const slow = setInterval(() => setUnwrapping({ doing: '正在讀取 TIFF…', percent }), 400);
        const opened = await openTiffs(ready, multiple, (now) => { percent = now; }).finally(() => clearInterval(slow));
        ready = opened.files;
        notes.push(...opened.notes);
        failed.push(...opened.problems);
      }
      if (ready.some(isPsd)) {
        const { openPsds } = await import('../lib/psd-files');
        let percent = 0;
        const slow = setInterval(() => setUnwrapping({ doing: '正在讀取 PSD…', percent }), 400);
        const opened = await openPsds(ready, (now) => { percent = now; }).finally(() => clearInterval(slow));
        ready = opened.files;
        notes.push(...opened.notes);
        failed.push(...opened.problems);
      }
      if (ready.some(isRaw)) {
        const { openRaws } = await import('../lib/raw-files');
        let percent = 0;
        const slow = setInterval(() => setUnwrapping({ doing: '正在取出 RAW 裡的照片…', percent }), 400);
        const opened = await openRaws(ready, (now) => { percent = now; }).finally(() => clearInterval(slow));
        ready = opened.files;
        notes.push(...opened.notes);
        failed.push(...opened.problems);
      }
      if (ready.some(mayNeedMp4)) {
        const { unwrapStreams } = await import('../lib/transport-stream');
        const { files: videos, changed, mute, problems } = await unwrapStreams(ready, (percent) => setUnwrapping({ doing: '正在換成 MP4，畫質不變…', percent }));
        const named = (names: string[]) => listNames(names.map((name) => ({ name })));
        ready = videos;
        if (changed.length) notes.push(`已把${named(changed)}換成 MP4，畫質不變。`);
        if (mute.length) notes.push(`${named(mute)}的聲音是這個瀏覽器讀不到的格式，處理後可能沒有聲音。`);
        failed.push(...problems);
      }
      setUnwrapped(notes.join(''));
      if (failed.length) setNotice([note, ...failed].join(''));
      if (ready.length) onFilesLatest.current(ready);
    } finally {
      setUnwrapping(false);
    }
  }

  const onFilesLatest = useRef(onFiles);
  onFilesLatest.current = onFiles;
  const receiveLatest = useRef(receive);
  receiveLatest.current = receive;

  useEffect(() => {
    if (disabled) return;
    setHeld('');
    receiveLatest.current(waiting.current.splice(0));
  }, [disabled]);

  // 在首頁選好的檔案，等工具準備好就加入，而且只加入一次。
  useEffect(() => {
    const files = entry?.files;
    if (!active || disabled || !entry || !files) return;
    entry.files = undefined;
    receiveLatest.current(files);
  }, [active, disabled, entry]);

  // 監聽整個頁面：檔案掉在框外時，瀏覽器原本會離開網站去開那個檔案，未下載的成果就沒了。
  useEffect(() => {
    if (!active) return;
    let fromPage = false;
    const hasFiles = (event: DragEvent) => !fromPage && Boolean(event.dataTransfer?.types.includes('Files'));
    const onDragStart = () => { fromPage = true; };
    const onDragEnd = () => { fromPage = false; };
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      setDragging(false);
      if (!hasFiles(event)) return;
      event.preventDefault();
      receiveLatest.current(Array.from(event.dataTransfer!.files));
    };
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('input, textarea, select')) return;
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      receiveLatest.current(files);
    };
    window.addEventListener('dragstart', onDragStart);
    window.addEventListener('dragend', onDragEnd);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('paste', onPaste);
    return () => {
      setDragging(false);
      window.removeEventListener('dragstart', onDragStart);
      window.removeEventListener('dragend', onDragEnd);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('paste', onPaste);
    };
  }, [active]);

  // 英文名稱（PDF、GIF）和中文之間留空格。
  const latin = /^[A-Za-z]/.test(what);
  const noun = latin ? ` ${what}` : what;
  const choose = canDrag() ? `把${noun}${/[A-Za-z]$/.test(what) ? ' ' : ''}拖到這裡，或點這裡選取` : `點這裡選取${noun}`;
  const action = current ? (multiple ? '再加入' : '更換') : '選取';

  return (
    <>
      <section
        className={`dropzone ${current ?? prompt ? 'dropzone--compact' : ''} ${dragging && !disabled ? 'dropzone--active' : ''}`}
        aria-label={`選取${noun}`}
        onClick={(event) => {
          // 說明寫「點這裡」，所以整塊都能點；鍵盤操作用裡面的按鈕。
          if (!disabled && !(event.target as HTMLElement).closest('button, input')) input.current?.click();
        }}
      >
        <input
          ref={input}
          id={inputId}
          type="file"
          hidden
          accept={pickerAccept(accept)}
          multiple={multiple}
          disabled={disabled}
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            receive(files);
          }}
        />
        <p className="dropzone__title">{current ?? prompt ?? `${choose}${multiple ? '（可多選）' : ''}`}</p>
        {!current && !prompt && (
          <p className="dropzone__hint">
            支援 {formats}{limits ? `，${limits}` : ''}。檔案只在你的裝置上處理，不會上傳。
          </p>
        )}
        <button type="button" className={`btn ${current ?? prompt ? 'btn--secondary' : 'btn--primary'}`} disabled={disabled}
          onClick={() => input.current?.click()}>
          {action}{noun}
        </button>
      </section>
      {typeof unwrapping === 'object' ? <p className="alert alert--note dropzone-notice" role="status">{unwrapping.doing}{unwrapping.percent > 0 && <span aria-hidden="true"> {unwrapping.percent}%</span>}</p>
        : unwrapped && <p className="alert alert--note dropzone-notice" role="status">{unwrapped}</p>}
      {held && <p className="alert alert--note dropzone-notice" role="status">{held}</p>}
      {notice && <p className="alert alert--error dropzone-notice" role="alert">{notice}</p>}
      {dragging && !disabled && <div className="drop-overlay" aria-hidden="true">放開就會加入{noun}</div>}
    </>
  );
}
