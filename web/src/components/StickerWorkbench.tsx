import { useEffect, useRef, useState } from 'react';
import { CutoutEngine } from '../lib/cutout-engine';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { RETOUCH_MAX_BYTES } from '../lib/retouch-canvas';
import { saveFile } from '../lib/save-file';
import { countProblem, STICKER, STICKER_MAX, STICKER_TEXT_MAX, type Method } from '../lib/sticker';
import { drawMain, drawSticker, drawTab, prepareArt, stickerFiles, type StickerArt, type StickerStyle } from '../lib/sticker-render';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { ListTools, SortableCards, sortByName } from './SortableCards';

type Wanted = Method | 'auto';
interface Entry {
  id: number;
  file: File;
  text: string;
  wanted: Wanted;
  /** 還沒處理好時是 null。 */
  art: StickerArt | null;
  /** 沒辦法照選的方式去背，改成保留背景。 */
  problem: string;
}

const METHODS: ReadonlyArray<{ id: Wanted; label: string }> = [
  { id: 'auto', label: '自動去背' },
  { id: 'photo', label: '照片，找出主體' },
  { id: 'plain', label: '手繪圖，去掉底色' },
  { id: 'keep', label: '不去背' },
];

interface StickerWorkbenchProps {
  wasmReady: boolean;
  buildZip: (files: Array<{ name: string; buffer: ArrayBuffer }>) => Promise<ArrayBuffer>;
}

/** 把照片或手繪圖做成一組 LINE 貼圖。 */
export default function StickerWorkbench({ wasmReady, buildZip }: StickerWorkbenchProps) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [style, setStyle] = useState<StickerStyle>({ outline: 4, textColor: '#222222' });
  const [cover, setCover] = useState<number | null>(null);
  const [zipping, setZipping] = useState(false);
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const nextId = useRef(0);
  const engine = useRef<CutoutEngine | null>(null);
  /** 正在處理的那一張。 */
  const [working, setWorking] = useState<number | null>(null);

  useEffect(() => () => engine.current?.stop(), []);

  // 一次處理一張；處理好或拿掉一張，就接著做下一張。
  const waiting = entries.find(({ art }) => !art);
  useEffect(() => {
    if (working !== null) return;
    if (!waiting) {
      // 全部做好就放掉模型占的記憶體。
      engine.current?.stop();
      engine.current = null;
      return;
    }
    const { id, file, wanted } = waiting;
    const cutter = engine.current ??= new CutoutEngine();
    setWorking(id);
    void (async () => {
      let update: Partial<Entry> | null = null;
      try {
        try {
          update = { art: await prepareArt(file, wanted, cutter), problem: '' };
        } catch (failure) {
          update = { art: await prepareArt(file, 'keep', cutter), problem: `${errorMessage(failure, '無法去背')}，先保留背景` };
        }
      } catch (failure) {
        setErrors((previous) => [...previous, `${file.name}：${errorMessage(failure, '無法讀取圖片')}`]);
      }
      setEntries((previous) => previous.flatMap((entry) => {
        // 處理到一半改了去背方式，這次的結果就不算，等下再做一次。
        if (entry.id !== id || entry.wanted !== wanted) return entry;
        return update ? { ...entry, ...update } : [];
      }));
      setWorking(null);
    })();
  }, [waiting, working]);

  function replaceEntries(next: Entry[], note = '') {
    setEntries(next);
    setMessage(note);
    setErrors([]);
  }

  function addFiles(files: File[]) {
    if (entries.length + files.length > STICKER_MAX) {
      setErrors([`一組最多 ${STICKER_MAX} 張`]);
      return;
    }
    replaceEntries([...entries, ...files.map((file): Entry => ({ id: ++nextId.current, file, text: '', wanted: 'auto', art: null, problem: '' }))]);
  }

  function changeStyle(patch: Partial<StickerStyle>) {
    setStyle((current) => ({ ...current, ...patch }));
    setMessage('');
  }

  const edit = (id: number, patch: Partial<Entry>) => replaceEntries(entries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));

  const ready = entries.filter(({ art }) => art).length;
  const finished = entries.length > 0 && ready === entries.length;
  const coverIndex = Math.max(0, entries.findIndex(({ id }) => id === cover));
  const coverArt = entries[coverIndex]?.art;
  const problem = countProblem(entries.length);

  async function download() {
    setZipping(true);
    setErrors([]);
    try {
      const files = await stickerFiles(entries.map(({ art, text }) => ({ art: art!.canvas, text: text.trim() })), coverIndex, style);
      const zip = new File([await buildZip(files)], 'line-stickers.zip', { type: 'application/zip' });
      saveFile(zip);
      setMessage(`已打包 ${entries.length} 張貼圖，${formatBytes(zip.size)}`);
    } catch (failure) {
      setErrors([errorMessage(failure, '無法打包 ZIP，請重試')]);
    } finally {
      setZipping(false);
    }
  }

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">LINE 貼圖製作</h1>
        <p className="hero__desc">
          加入照片或手繪圖，自動去背、縮放到規定的尺寸，打包成可以上傳到 LINE Creators Market 的 ZIP。檔案不會離開你的裝置。
        </p>
      </section>
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP" multiple
        limits={`最多 ${STICKER_MAX} 張，每張 20 MB；照片第一次去背會先下載約 20 MB 的工具`} maxBytes={RETOUCH_MAX_BYTES} disabled={zipping}
        current={entries.length ? `已加入 ${entries.length} 張圖片` : undefined} onFiles={addFiles} />
      <section className="panel sticker" aria-label="貼圖設定" aria-busy={working !== null || zipping} hidden={!entries.length}>
        {entries.length > 0 && (
          <>
            <fieldset className="field-grid" disabled={zipping}>
              <label className="field">
                <span className="field__label">白色外框：{style.outline ? `${style.outline} px` : '不加'}</span>
                <input type="range" min={0} max={12} value={style.outline}
                  onChange={(event) => changeStyle({ outline: event.target.valueAsNumber })} />
                <span className="field__hint">聊天室是深色時，深色的圖案也看得清楚</span>
              </label>
              <ColorField id="sticker-text-color" label="文字顏色" value={style.textColor} disabled={zipping}
                onChange={(textColor) => changeStyle({ textColor })} />
              <label className="field">
                <span className="field__label">主要圖片與標籤用第幾張</span>
                <select className="field__input" value={entries[coverIndex]!.id} onChange={(event) => setCover(Number(event.currentTarget.value))}>
                  {entries.map(({ id, file }, index) => <option key={id} value={id}>第 {index + 1} 張（{file.name}）</option>)}
                </select>
              </label>
              <div className="sticker-cover">
                <figure><Preview art={coverArt} draw={drawMain} style={style} label="主要圖片" /><figcaption>主要圖片</figcaption></figure>
                <figure><Preview art={coverArt} draw={drawTab} style={style} label="聊天室標籤" /><figcaption>聊天室標籤</figcaption></figure>
              </div>
            </fieldset>
            <ListTools count={`${entries.length} 張貼圖`} disabled={zipping}
              onSort={entries.length > 1 ? () => replaceEntries(sortByName(entries), '已依檔名排序') : undefined} onClear={() => replaceEntries([])} />
            <SortableCards items={entries} label="貼圖順序" unit="張" disabled={zipping} nameOf={({ file }) => file.name}
              onChange={replaceEntries}
              renderThumbnail={({ art, text }) => <Preview art={art} text={text} draw={drawSticker} style={style} label="貼圖預覽" />}
              renderDetails={({ id, file, art, text, wanted, problem: note }, position) => (
                <>
                  <p className="pdf-page__name" title={file.name}><span>{file.name}</span></p>
                  <div className="sticker-fields">
                    <input className="field__input" value={text} maxLength={STICKER_TEXT_MAX} disabled={zipping} placeholder="加文字（可不填）"
                      aria-label={`第 ${position} 張的文字`} onChange={(event) => edit(id, { text: event.currentTarget.value })} />
                    <select className="field__input" value={wanted} disabled={zipping} aria-label={`第 ${position} 張怎麼去背`}
                      onChange={(event) => edit(id, { wanted: event.currentTarget.value as Wanted, art: null, problem: '' })}>
                      {METHODS.map((method) => <option key={method.id} value={method.id}>{method.label}</option>)}
                    </select>
                  </div>
                  {art && <Warning note={note} art={art} />}
                </>
              )} />
            <p className="field__hint sticker-note">
              預覽的底色只是模擬聊天室，存檔是透明的。請只用自己畫的，或有權使用的圖片。規格依 LINE Creators Market 公布的靜態貼圖規定，本站與 LINE 無關。
            </p>
          </>
        )}
      </section>
      {entries.length > 0 ? (
        <ActionBar error={errors.length ? errors.join('\n') : undefined} progress={finished ? null : Math.round((ready / entries.length) * 100)}
          status={zipping ? '正在打包 ZIP…' : finished ? [message, problem || (!message && `${entries.length} 張，可以打包上傳`)].filter(Boolean).join('。') : `正在處理第 ${ready + 1}／${entries.length} 張…`}>
          <button type="button" className="btn btn--primary" disabled={!finished || zipping || !wasmReady} onClick={() => void download()}>下載 ZIP</button>
        </ActionBar>
      ) : errors.length > 0 && <p role="alert" className="alert alert--error collage-errors">{errors.join('\n')}</p>}
    </>
  );
}

function Warning({ note, art: { canvas, opaque } }: { note: string; art: StickerArt }) {
  const text = note || (opaque ? '背景不是透明的，上傳可能被退件'
    : canvas.width < STICKER.width / 2 && canvas.height < STICKER.height / 2 ? '圖案太小，放大後會模糊' : '');
  return text && <p className="sticker-warning">{text}</p>;
}

interface PreviewProps {
  art: StickerArt | null | undefined;
  text?: string;
  style: StickerStyle;
  label: string;
  draw: typeof drawSticker | typeof drawMain;
}

function Preview({ art, text, style, label, draw }: PreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const source = art?.canvas;
  useEffect(() => {
    if (!canvas.current || !source) return;
    const drawn = text === undefined ? (draw as typeof drawMain)(source, style) : (draw as typeof drawSticker)(source, text.trim(), style);
    canvas.current.width = drawn.width;
    canvas.current.height = drawn.height;
    canvas.current.getContext('2d')?.drawImage(drawn, 0, 0);
  }, [source, text, style, draw]);
  return (
    <span className="sticker-thumb">
      {source ? <canvas ref={canvas} role="img" aria-label={label} /> : <span>等待處理…</span>}
    </span>
  );
}
