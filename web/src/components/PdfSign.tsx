import { Fragment, useEffect, useRef, useState } from 'react';
import { moveBox, reshapeBox, type Box, type Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES, type PdfResponse, type PdfStampRequest } from '../lib/pdf-limits';
import type { PdfPreview } from '../lib/pdf-preview';
import { drawnSignature, readSignature, type Signature, type SignatureImage } from '../lib/signature';
import { ActionBar } from './ActionBar';
import { AdjustableBox, boxStyle, CORNERS } from './AdjustableBox';
import { FilePicker } from './FilePicker';
import { PdfPageStage } from './PdfPageStage';
import { SignaturePad } from './SignaturePad';

/** 放在頁面上的一個簽名；`box` 的單位是頁面圖片的像素，`sheet` 是那張圖片的大小。 */
interface Placed {
  id: number;
  page: number;
  signature: number;
  box: Box;
  sheet: Size;
}
type Source = { file: File; preview: PdfPreview };
type Busy = '' | 'load' | 'signature' | 'save';

const BUSY: Record<Exclude<Busy, ''>, string> = { load: '正在讀取 PDF…', signature: '正在讀取簽名圖…', save: '正在放上簽名…' };
const TIMEOUT_MS = 60_000;
/** 畫面上下被標題列與操作列蓋住的高度。 */
const TOP_BAR = 72;
const BOTTOM_BAR = 130;

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** 在 PDF 上放手寫簽名或簽名圖。 */
export function PdfSign() {
  const [source, setSource] = useState<Source | null>(null);
  const [page, setPage] = useState(0);
  const [signatures, setSignatures] = useState<Signature[]>([]);
  const [placed, setPlaced] = useState<Placed[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  /** 剛放上去的簽名，要捲到看得見的地方。 */
  const [fresh, setFresh] = useState<number | null>(null);
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState<Busy>('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const open = useRef<PdfPreview | null>(null);
  const saving = useRef<{ worker: Worker; timer: number } | null>(null);
  const urls = useRef<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);

  const chosen = placed.find(({ id }) => id === selected);
  const chosenSignature = signatures.find(({ id }) => id === chosen?.signature);

  function stop() {
    if (!saving.current) return;
    window.clearTimeout(saving.current.timer);
    saving.current.worker.terminate();
    saving.current = null;
  }

  useEffect(() => () => {
    stop();
    open.current?.close();
    for (const url of urls.current) URL.revokeObjectURL(url);
  }, []);

  useEffect(() => {
    const box = fresh === null ? null : stage.current?.querySelector('.redact-box--on');
    if (!box) return;
    const { top, bottom } = box.getBoundingClientRect();
    if (top < TOP_BAR || bottom > window.innerHeight - BOTTOM_BAR) box.scrollIntoView?.({ block: 'center' });
  }, [fresh]);

  function change(next: Placed[]) {
    setPlaced(next);
    setStatus('');
    setError('');
  }

  async function openFile(file: File) {
    setBusy('load');
    setError('');
    try {
      const { openPdfPreview } = await import('../lib/pdf-preview');
      const preview = await openPdfPreview(file, true);
      open.current?.close();
      open.current = preview;
      setSource({ file, preview });
      setPage(0);
      setSelected(null);
      change([]);
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取 PDF，請重試'));
    } finally {
      setBusy('');
    }
  }

  /** 放在畫面上看得到的那一段頁面中央，不必再捲去找。 */
  function place(signature: Signature) {
    const element = stage.current;
    const image = element?.querySelector('img');
    if (!element || !image) return;
    const sheet = { width: Number(image.getAttribute('width')), height: Number(image.getAttribute('height')) };
    const ratio = signature.image.width / signature.image.height;
    const width = Math.min(sheet.width * 0.3, sheet.height * 0.1 * ratio);
    const height = width / ratio;
    const { top, height: shown } = element.getBoundingClientRect();
    const from = Math.max(0, TOP_BAR - top);
    const to = Math.min(shown, window.innerHeight - BOTTOM_BAR - top);
    const middle = to - from > 60 ? (from + to) / 2 / shown : 0.5;
    const id = ++nextId.current;
    const taken = placed.filter((item) => item.page === page).map((item) => item.box);
    let box = moveBox({ x: 0, y: 0, width, height }, (sheet.width - width) / 2, sheet.height * middle - height / 2, sheet);
    // 不疊在別的簽名上：往下找空位，到底了就從最上面開始。
    for (let tries = 0; tries < 20 && taken.some((other) => overlaps(box, other)); tries++) {
      const lower = box.y + height * 1.1;
      box = { ...box, y: lower + height > sheet.height ? 0 : lower };
    }
    change([...placed, { id, page, signature: signature.id, box, sheet }]);
    setSelected(id);
    setFresh(id);
  }

  function add(name: string, image: SignatureImage, versions?: Signature['versions']) {
    const signature: Signature = { id: ++nextId.current, name, image, versions };
    setSignatures((before) => [...before, signature]);
    place(signature);
  }

  async function finishWriting(strokes: Parameters<typeof drawnSignature>[0], color: string) {
    setWriting(false);
    try {
      const image = await drawnSignature(strokes, color);
      urls.current.push(image.url);
      add('手寫簽名', image);
    } catch (failure) {
      setError(errorMessage(failure, '無法產生簽名，請重試'));
    }
  }

  async function chooseImage(file: File | undefined) {
    if (!file) return;
    setBusy('signature');
    setError('');
    try {
      const { original, ink } = await readSignature(file);
      urls.current.push(original.url);
      if (ink) urls.current.push(ink.url);
      add(file.name, ink ?? original, ink ? { ink, original } : undefined);
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取簽名圖，請換一張'));
    } finally {
      setBusy('');
    }
  }

  function setVersion(signature: Signature, image: SignatureImage) {
    setSignatures(signatures.map((item) => (item.id === signature.id ? { ...item, image } : item)));
    change(placed.map((item) => (item.signature === signature.id
      ? { ...item, box: reshapeBox(item.box, image.width / image.height, item.sheet) } : item)));
  }

  function remove(id: number) {
    change(placed.filter((item) => item.id !== id));
    setSelected(null);
  }

  async function download({ file }: Source) {
    setBusy('save');
    setStatus('');
    setError('');
    setSelected(null);
    const fail = (message: string) => {
      stop();
      setBusy('');
      setError(message);
    };
    try {
      const used = signatures.filter(({ id }) => placed.some(({ signature }) => signature === id));
      const images = await Promise.all(used.map(({ image }) => image.png.arrayBuffer()));
      const stamps = placed.map(({ page: at, signature, box, sheet }) => ({
        page: at,
        image: used.findIndex(({ id }) => id === signature),
        x: box.x / sheet.width, y: box.y / sheet.height, width: box.width / sheet.width, height: box.height / sheet.height,
      }));
      const worker = new Worker(new URL('../workers/pdf.worker.ts', import.meta.url), { type: 'module' });
      saving.current = { worker, timer: window.setTimeout(() => fail('處理太久已停止，請重試'), TIMEOUT_MS) };
      worker.onmessage = ({ data }: MessageEvent<PdfResponse>) => {
        if (!data.ok) {
          fail(data.error);
          return;
        }
        stop();
        setBusy('');
        const url = URL.createObjectURL(new Blob([data.buffer], { type: 'application/pdf' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = file.name.replace(/(\.pdf)?$/i, '-signed.pdf');
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 5000);
        setStatus(`已下載，共放上 ${stamps.length} 個簽名`);
      };
      worker.onerror = worker.onmessageerror = () => fail('無法放上簽名，檔案可能太大或已損壞');
      worker.postMessage({ type: 'stamp', file, images, stamps } satisfies PdfStampRequest);
    } catch {
      fail('無法放上簽名，請重新整理頁面後再試');
    }
  }

  const here = placed.filter((item) => item.page === page);
  return (
    <>
      <FilePicker what="PDF" accept=".pdf,application/pdf" formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={!!busy} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void openFile(file)} />
      {source && (
        <section className="panel pdf-sign" aria-label="簽名" aria-busy={!!busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，再放上簽名會讓原本的簽章失效。</p>}
          <div className="transform-toolbar">
            <button type="button" className="btn btn--secondary" disabled={!!busy} onClick={() => setWriting(true)}>手寫簽名</button>
            <button type="button" className="btn btn--secondary" disabled={!!busy} onClick={() => picker.current?.click()}>選取簽名圖</button>
            <input ref={picker} type="file" hidden accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" aria-label="簽名圖檔案" onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              void chooseImage(file);
            }} />
            {signatures.map((signature, index) => (
              <button key={signature.id} type="button" className="btn btn--secondary signature-chip" disabled={!!busy}
                aria-label={`再放一次：第 ${index + 1} 個簽名（${signature.name}）`} title="再放一次" onClick={() => place(signature)}>
                <img src={signature.image.url} alt="" />
              </button>
            ))}
          </div>
          {signatures.length > 0 ? (
            <>
              {/* 這一列固定顯示：點選簽名時才出現的話，頁面會在拖曳途中往下移。 */}
              <div className="transform-toolbar">
                <button type="button" className="btn btn--secondary" disabled={!!busy || !chosen} onClick={() => remove(chosen!.id)}>移除選取的簽名</button>
                {signatures.some(({ versions }) => versions) && (
                  <label className="checkbox-row">
                    <input type="checkbox" disabled={!!busy || !chosenSignature?.versions} checked={!!chosenSignature?.versions && chosenSignature.image === chosenSignature.versions.ink}
                      onChange={(event) => setVersion(chosenSignature!, chosenSignature!.versions![event.currentTarget.checked ? 'ink' : 'original'])} />
                    去掉白紙，只留筆跡
                  </label>
                )}
              </div>
              <p className="field__hint">拖曳移動，拉四個角調整大小；點上面的小圖可以再放一次。</p>
            </>
          ) : <p className="field__hint">簽在白紙上再拍照也可以，會自動去掉紙的部分。</p>}
          <PdfPageStage preview={source.preview} page={page} disabled={!!busy} stage={stage} onPage={(next) => {
            setPage(next);
            setSelected(null);
          }}>
            {(size) => here.map(({ id, box, signature }, index) => (
              <Fragment key={id}>
                <img className="signature-image" src={signatures.find((item) => item.id === signature)!.image.url} alt="" draggable={false} style={boxStyle(box, size)} />
                <AdjustableBox className={`redact-box signature-box ${selected === id ? 'redact-box--on' : ''}`} label={`第 ${index + 1} 個簽名，可用方向鍵移動，按 Delete 移除`}
                  box={box} image={size} ratio={box.width / box.height} handles={selected === id ? CORNERS : []}
                  onSelect={() => setSelected(id)} onDelete={() => remove(id)}
                  onChange={(next) => change(placed.map((item) => (item.id === id ? { ...item, box: next } : item)))} />
              </Fragment>
            ))}
          </PdfPageStage>
          <p className="field__hint">這是把簽名畫進文件，不是有憑證的數位簽章。對方指定要數位簽章時請勿使用。</p>
        </section>
      )}
      {source || busy ? (
        <ActionBar error={error} status={busy ? BUSY[busy] : status || (placed.length ? `已放上 ${placed.length} 個簽名` : '先放上簽名，再下載')}>
          {busy === 'save' && <button type="button" className="btn btn--secondary" onClick={() => {
            stop();
            setBusy('');
            setStatus('已取消');
          }}>取消</button>}
          {source && <button type="button" className="btn btn--primary" disabled={!!busy || !placed.length} onClick={() => void download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
      {writing && <SignaturePad onDone={(strokes, color) => void finishWriting(strokes, color)} onClose={() => setWriting(false)} />}
    </>
  );
}
