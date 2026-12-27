import { Fragment, useEffect, useRef, useState } from 'react';
import { moveBox, reshapeBox, type Box, type Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { PDF_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PDF_STAMP_MAX_BYTES } from '../lib/pdf-limits';
import type { Deliver } from '../lib/save-file';
import { drawnSignature, readSignature, type Signature, type SignatureImage } from '../lib/signature';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { AdjustableBox, boxStyle, CORNERS } from './AdjustableBox';
import { FilePicker } from './FilePicker';
import { PdfPageStage } from './PdfPageStage';
import { SignaturePad } from './SignaturePad';
import { usePdfEditor, type PdfSource } from './usePdfEditor';

/** 放在頁面上的一個簽名；`box` 的單位是頁面圖片的像素，`sheet` 是那張圖片的大小。 */
interface Placed {
  id: number;
  page: number;
  signature: number;
  box: Box;
  sheet: Size;
}

/** 畫面上下被標題列與操作列蓋住的高度。 */
const TOP_BAR = 72;
const BOTTOM_BAR = 130;

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** 在 PDF 上放手寫簽名或簽名圖。 */
export function PdfSign() {
  const editor = usePdfEditor();
  const { source, page, loading, saving, status, error, setError } = editor;
  const [signatures, setSignatures] = useState<Signature[]>([]);
  const [placed, setPlaced] = useState<Placed[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  /** 剛放上去的簽名，要捲到看得見的地方。 */
  const [fresh, setFresh] = useState<number | null>(null);
  const [writing, setWriting] = useState(false);
  /** 正在讀取簽名圖。 */
  const [reading, setReading] = useState(false);
  const urls = useRef<string[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const nextId = useRef(0);

  const busy = loading || saving || reading;
  const chosen = placed.find(({ id }) => id === selected);
  const chosenSignature = signatures.find(({ id }) => id === chosen?.signature);

  useEffect(() => () => {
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
    editor.touch();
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
    setReading(true);
    setError('');
    try {
      const { original, ink } = await readSignature(file);
      urls.current.push(original.url);
      if (ink) urls.current.push(ink.url);
      add(file.name, ink ?? original, ink ? { ink, original } : undefined);
    } catch (failure) {
      setError(errorMessage(failure, '無法讀取簽名圖，請換一張'));
    } finally {
      setReading(false);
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

  function download(from: PdfSource, deliver?: Deliver) {
    setSelected(null);
    const used = signatures.filter(({ id }) => placed.some(({ signature }) => signature === id));
    const stamps = placed.map(({ page: at, signature, box, sheet }) => ({
      page: at,
      image: used.findIndex(({ id }) => id === signature),
      x: box.x / sheet.width, y: box.y / sheet.height, width: box.width / sheet.width, height: box.height / sheet.height,
    }));
    void editor.download(from, { suffix: 'signed', failed: '無法放上簽名', done: `已下載，共放上 ${stamps.length} 個簽名`, deliver }, async () => ({
      type: 'stamp', file: from.file, images: await Promise.all(used.map(({ image }) => image.png.arrayBuffer())), stamps,
    }));
  }

  const here = placed.filter((item) => item.page === page);
  return (
    <>
      <FilePicker what="PDF" accept={PDF_ACCEPT} formats="PDF" limits="最大 100 MB；不支援加密檔案" maxBytes={PDF_STAMP_MAX_BYTES}
        disabled={busy} current={source ? `${source.file.name}（${source.preview.pageCount} 頁，${formatBytes(source.file.size)}）` : undefined}
        onFiles={([file]) => void editor.openFile(file, () => {
          setSelected(null);
          setPlaced([]);
        })} />
      {source && (
        <section className="panel pdf-editor" aria-label="簽名" aria-busy={busy}>
          {source.preview.signed && <p className="alert alert--note">這份 PDF 已有數位簽章，再放上簽名會讓原本的簽章失效。</p>}
          <div className="transform-toolbar">
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setWriting(true)}>手寫簽名</button>
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => picker.current?.click()}>選取簽名圖</button>
            <input ref={picker} type="file" hidden accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" aria-label="簽名圖檔案" onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              void chooseImage(file);
            }} />
            {signatures.map((signature, index) => (
              <button key={signature.id} type="button" className="btn btn--secondary signature-chip" disabled={busy}
                aria-label={`再放一次：第 ${index + 1} 個簽名（${signature.name}）`} title="再放一次" onClick={() => place(signature)}>
                <img src={signature.image.url} alt="" />
              </button>
            ))}
          </div>
          {signatures.length > 0 ? (
            <>
              {/* 這一列固定顯示：點選簽名時才出現的話，頁面會在拖曳途中往下移。 */}
              <div className="transform-toolbar">
                <button type="button" className="btn btn--secondary" disabled={busy || !chosen} onClick={() => remove(chosen!.id)}>移除選取的簽名</button>
                {signatures.some(({ versions }) => versions) && (
                  <label className="checkbox-row">
                    <input type="checkbox" disabled={busy || !chosenSignature?.versions} checked={!!chosenSignature?.versions && chosenSignature.image === chosenSignature.versions.ink}
                      onChange={(event) => setVersion(chosenSignature!, chosenSignature!.versions![event.currentTarget.checked ? 'ink' : 'original'])} />
                    去掉白紙，只留筆跡
                  </label>
                )}
              </div>
              <p className="field__hint">拖曳移動，拉四個角調整大小；點上面的小圖可以再放一次。</p>
            </>
          ) : <p className="field__hint">簽在白紙上再拍照也可以，會自動去掉紙的部分。</p>}
          <PdfPageStage preview={source.preview} page={page} disabled={busy} stage={stage} onPage={(next) => {
            editor.setPage(next);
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
        <ActionBar error={error} status={loading ? '正在讀取 PDF…' : reading ? '正在讀取簽名圖…' : saving ? '正在放上簽名…'
          : status || (placed.length ? `已放上 ${placed.length} 個簽名` : '先放上簽名，再下載')}>
          {saving && <button type="button" className="btn btn--secondary" onClick={editor.cancel}>取消</button>}
          {source && placed.length > 0 && <ContinueButton disabled={busy} onUse={(deliver) => download(source, deliver)} />}
          {source && <button type="button" className="btn btn--primary" disabled={busy || !placed.length} onClick={() => download(source)}>下載 PDF</button>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
      {writing && <SignaturePad onDone={(strokes, color) => void finishWriting(strokes, color)} onClose={() => setWriting(false)} />}
    </>
  );
}
