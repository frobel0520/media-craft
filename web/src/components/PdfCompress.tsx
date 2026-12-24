import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes, formatSavings } from '../lib/format';
import { PDF_COMPRESS_MAX_BYTES, type PdfCompressLevel, type PdfCompressRequest, type PdfCompressResponse } from '../lib/pdf-limits';
import type { PdfPreview } from '../lib/pdf-preview';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { ModeSwitch } from './ModeSwitch';
import { PdfCompareModal } from './PdfCompareModal';

const LEVELS: ReadonlyArray<{ id: PdfCompressLevel; title: string; desc: string }> = [
  { id: 'clear', title: '畫質優先', desc: '適合列印' },
  { id: 'balanced', title: '建議', desc: '看螢幕與一般列印都清楚' },
  { id: 'small', title: '檔案最小', desc: '適合寄信與上傳，圖片會比較模糊' },
];

type Source = { file: File; preview: PdfPreview };
type Result = { file: File; url: string; signed: boolean };

/** 縮小 PDF 裡的圖片，文字與版面不變。 */
export function PdfCompress() {
  const [source, setSource] = useState<Source | null>(null);
  const [level, setLevel] = useState<PdfCompressLevel>('balanced');
  const [result, setResult] = useState<Result | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  /** 0–100；沒有在壓縮時是 null。 */
  const [progress, setProgress] = useState<number | null>(null);
  const [comparing, setComparing] = useState(false);
  const worker = useRef<Worker | null>(null);
  const open = useRef<PdfPreview | null>(null);
  const busy = loading || progress !== null;
  const resultUrl = result?.url;

  function stop() {
    worker.current?.terminate();
    worker.current = null;
    setProgress(null);
  }

  useEffect(() => () => {
    worker.current?.terminate();
    open.current?.close();
  }, []);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  function reset() {
    setResult(null);
    setStatus('');
    setError('');
  }

  async function openFile(file: File) {
    setLoading(true);
    setError('');
    try {
      const { openPdfPreview } = await import('../lib/pdf-preview');
      const preview = await openPdfPreview(file, true);
      open.current?.close();
      open.current = preview;
      setSource({ file, preview });
      reset();
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取 PDF，請重試'));
    } finally {
      setLoading(false);
    }
  }

  function compress(file: File) {
    reset();
    setProgress(0);
    const fail = (message: string) => {
      stop();
      setError(message);
    };
    try {
      const running = new Worker(new URL('../workers/pdf.worker.ts', import.meta.url), { type: 'module' });
      worker.current = running;
      running.onmessage = ({ data }: MessageEvent<PdfCompressResponse>) => {
        if (data.ok === null) {
          setProgress(data.total ? Math.round((data.done / data.total) * 100) : 0);
          return;
        }
        if (!data.ok) {
          fail(data.error);
          return;
        }
        stop();
        if (data.buffer.byteLength >= file.size) {
          setStatus('這份 PDF 已經很精簡，壓縮後不會更小，請直接使用原檔');
          return;
        }
        const output = new File([data.buffer], file.name.replace(/(\.pdf)?$/i, '-compressed.pdf'), { type: 'application/pdf' });
        setResult({ file: output, url: URL.createObjectURL(output), signed: data.signed });
        setStatus(`${formatBytes(file.size)} → ${formatBytes(output.size)}（${formatSavings(file.size, output.size).label}）`);
      };
      running.onerror = running.onmessageerror = () => fail('無法壓縮這份 PDF，檔案可能太大或已損壞');
      running.postMessage({ type: 'compress', file, level } satisfies PdfCompressRequest);
    } catch {
      fail('無法壓縮 PDF，請重新整理頁面後再試');
    }
  }

  return (
    <>
      <FilePicker what="PDF" accept=".pdf,application/pdf" formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_COMPRESS_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void openFile(file)} />
      {source && (
        <section className="panel" aria-label="壓縮 PDF" aria-busy={busy}>
          <ModeSwitch label="壓縮程度" modes={LEVELS} value={level} disabled={busy} onChange={(next) => {
            setLevel(next);
            reset();
          }} />
          <p className="field__hint">只縮小裡面的圖片，文字、連結、書籤與表單都會保留。掃描檔和照片多的文件效果最明顯，只有文字的文件縮不了多少。</p>
          {result?.signed && <p className="alert alert--note">這份 PDF 有數位簽章，壓縮後簽章會失效。需要簽章時請使用原檔。</p>}
        </section>
      )}
      {source || loading ? (
        <ActionBar error={error} progress={progress}
          status={loading ? '正在讀取 PDF…' : progress !== null ? '正在壓縮…' : status || formatBytes(source!.file.size)}>
          {source && <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`} disabled={busy}
            onClick={() => compress(source.file)}>壓縮 PDF</button>}
          {progress !== null && <button type="button" className="btn btn--secondary" onClick={() => {
            stop();
            setStatus('已取消');
          }}>取消</button>}
          {result && <button type="button" className="btn btn--secondary" onClick={() => setComparing(true)}>比較</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(result.file)} />}
          {result && <a className="btn btn--primary" href={result.url} download={result.file.name}>下載 PDF</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
      {comparing && source && result && (
        <PdfCompareModal file={source.file} before={source.preview} output={result.file} onClose={() => setComparing(false)} />
      )}
    </>
  );
}
