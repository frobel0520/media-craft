import { useContext, useEffect, useRef, useState } from 'react';
import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { RETOUCH_MAX_BYTES } from '../lib/retouch-canvas';
import { saveFile } from '../lib/save-file';
import { countProblem, STICKER_TEXT_MAX } from '../lib/sticker';
import { PLATFORMS, type StickerImage } from '../lib/sticker-platforms';
import { drawImage, prepareArt, stickerFiles, type StickerArt, type StickerStyle } from '../lib/sticker-render';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { ListTools, SortableCards, sortByName } from './SortableCards';
import { CurrentEntry } from './ToolPane';
import { METHODS, useStickerQueue, type QueueEntry, type Wanted } from './useStickerQueue';

type Entry = QueueEntry<StickerArt> & { text: string };

export interface StickersProps {
  wasmReady: boolean;
  buildZip: (files: Array<{ name: string; buffer: ArrayBuffer }>) => Promise<ArrayBuffer>;
}

/** 把照片或手繪圖做成一組靜態貼圖。 */
export function StillStickers({ wasmReady, buildZip }: StickersProps) {
  const queue = useStickerQueue<StickerArt, Entry>(({ file }, wanted, engine) => prepareArt(file, wanted, engine), ({ wanted }) => wanted);
  const { entries, message, errors, setMessage, setErrors, working, ready, replace: replaceEntries, edit } = queue;
  const [style, setStyle] = useState<StickerStyle>({ outline: 4, textColor: '#222222' });
  const [cover, setCover] = useState<number | null>(null);
  const [zipping, setZipping] = useState(false);
  const [platformId, setPlatformId] = useState('line');
  const platform = PLATFORMS.find(({ id }) => id === platformId)!;
  // 從首頁選了某個平台的貼圖時，直接切過去。
  const entry = useContext(CurrentEntry);
  const [handled, setHandled] = useState<typeof entry>();
  if (entry && entry !== handled && !zipping) {
    setHandled(entry);
    if (PLATFORMS.some(({ id }) => id === entry.part)) setPlatformId(entry.part!);
  }

  function addFiles(files: File[]) {
    if (entries.length + files.length > platform.max) {
      setErrors([`一組最多 ${platform.max} 張`]);
      return;
    }
    queue.add(files, { text: '' });
  }

  function changeStyle(patch: Partial<StickerStyle>) {
    setStyle((current) => ({ ...current, ...patch }));
    setMessage('');
  }

  const finished = entries.length > 0 && ready === entries.length;
  const coverIndex = Math.max(0, entries.findIndex(({ id }) => id === cover));
  const coverArt = entries[coverIndex]?.art;
  const problem = countProblem(entries.length, platform.count);

  async function download() {
    setZipping(true);
    setErrors([]);
    try {
      const files = await stickerFiles(entries.map(({ art, text }) => ({ art: art!.canvas, text: text.trim() })), coverIndex, style, platform);
      const zip = new File([await buildZip(files)], platform.zipName, { type: 'application/zip' });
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
      <section className="panel" aria-label="貼圖規格">
        <label className="field">
          <span className="field__label">用在哪裡</span>
          <select className="field__input" value={platformId} disabled={zipping} onChange={(event) => {
            setPlatformId(event.currentTarget.value);
            setMessage('');
          }}>
            {PLATFORMS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select>
          <span className="field__hint">{describe(platform.image)}</span>
        </label>
      </section>
      <FilePicker what="圖片" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" formats="JPEG、PNG、WebP" multiple
        limits={`最多 ${platform.max} 張，每張 20 MB；照片第一次去背會先下載約 20 MB 的工具`} maxBytes={RETOUCH_MAX_BYTES} disabled={zipping}
        current={entries.length ? `已加入 ${entries.length} 張圖片` : undefined} onFiles={addFiles} />
      <section className="panel sticker" aria-label="貼圖設定" aria-busy={working || zipping} hidden={!entries.length}>
        {entries.length > 0 && (
          <>
            <fieldset className="field-grid" disabled={zipping}>
              <label className="field">
                <span className="field__label">白色外框：{style.outline || '不加'}</span>
                <input type="range" min={0} max={12} value={style.outline}
                  onChange={(event) => changeStyle({ outline: event.target.valueAsNumber })} />
                <span className="field__hint">聊天室是深色時，深色的圖案也看得清楚</span>
              </label>
              <ColorField id="sticker-text-color" label="文字顏色" value={style.textColor} disabled={zipping}
                onChange={(textColor) => changeStyle({ textColor })} />
              {platform.extras.length > 0 && (
                <>
                  <label className="field">
                    <span className="field__label">{platform.extras.map(({ label }) => label).join('與')}用第幾張</span>
                    <select className="field__input" value={entries[coverIndex]!.id} onChange={(event) => setCover(Number(event.currentTarget.value))}>
                      {entries.map(({ id, file }, index) => <option key={id} value={id}>第 {index + 1} 張（{file.name}）</option>)}
                    </select>
                  </label>
                  <div className="sticker-cover">
                    {platform.extras.map((extra) => (
                      <figure key={extra.name}><Preview art={coverArt} image={extra} style={style} label={extra.label} /><figcaption>{extra.label}</figcaption></figure>
                    ))}
                  </div>
                </>
              )}
            </fieldset>
            <ListTools count={`${entries.length} 張貼圖`} disabled={zipping}
              onSort={entries.length > 1 ? () => replaceEntries(sortByName(entries), '已依檔名排序') : undefined} onClear={() => replaceEntries([])} />
            <SortableCards items={entries} label="貼圖順序" unit="張" disabled={zipping} nameOf={({ file }) => file.name}
              onChange={replaceEntries}
              renderThumbnail={({ art, text }) => <Preview art={art} text={text} image={platform.image} style={style} label="貼圖預覽" />}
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
                  {art && <StickerWarning note={note} opaque={art.opaque} size={platform.image.size} width={art.canvas.width} height={art.canvas.height} />}
                </>
              )} />
            <p className="field__hint sticker-note">
              {platform.upload}請只用自己畫的，或有權使用的圖片。預覽的底色只是模擬聊天室，存檔是透明的。本站與這些服務無關，尺寸依它們公布的規定。
            </p>
          </>
        )}
      </section>
      {entries.length > 0 ? (
        <ActionBar error={errors.length ? errors.join('\n') : undefined} progress={finished ? null : Math.round((ready / entries.length) * 100)}
          status={zipping ? '正在打包 ZIP…' : finished ? [message, problem || (!message && `${entries.length} 張，可以打包`)].filter(Boolean).join('。') : `正在處理第 ${ready + 1}／${entries.length} 張…`}>
          <button type="button" className="btn btn--primary" disabled={!finished || zipping || !wasmReady} onClick={() => void download()}>下載 ZIP</button>
        </ActionBar>
      ) : errors.length > 0 && <p role="alert" className="alert alert--error collage-errors">{errors.join('\n')}</p>}
    </>
  );
}

/** 例如「370 × 320 PNG，每張 1 MB 以內」。 */
const describe = ({ size, type, maxBytes }: StickerImage) => (
  `${size.width} × ${size.height} ${type === 'image/webp' ? 'WebP' : 'PNG'}，每張 ${formatBytes(maxBytes).replace(/\.0+ /, ' ')} 以內，自動符合`);

/** 去背或畫質的提醒；沒有問題時不顯示。 */
export function StickerWarning({ note, opaque, size, width, height }: { note: string; opaque: boolean; size: Size; width: number; height: number }) {
  const text = note || (opaque ? '背景不是透明的，上傳可能被退件'
    : width < size.width / 2 && height < size.height / 2 ? '圖案太小，放大後會模糊' : '');
  return text && <p className="sticker-warning">{text}</p>;
}

interface PreviewProps {
  art: StickerArt | null | undefined;
  text?: string;
  style: StickerStyle;
  label: string;
  image: StickerImage;
}

function Preview({ art, text = '', style, label, image }: PreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const source = art?.canvas;
  useEffect(() => {
    if (!canvas.current || !source) return;
    const drawn = drawImage(source, text.trim(), style, image);
    canvas.current.width = drawn.width;
    canvas.current.height = drawn.height;
    canvas.current.getContext('2d')?.drawImage(drawn, 0, 0);
  }, [source, text, style, image]);
  return (
    <span className="sticker-thumb">
      {source ? <canvas ref={canvas} role="img" aria-label={label} /> : <span>等待處理…</span>}
    </span>
  );
}
