import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { STREAM_ACCEPT } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { saveFile } from '../lib/save-file';
import { countProblem, STICKER_TEXT_MAX } from '../lib/sticker';
import { MOVING_PLATFORMS, type MovingImage } from '../lib/moving-platforms';
import { MOTIONS, MOVING_SECONDS, SPEEDS, type Motion, type Speed } from '../lib/sticker-motion';
import {
  drawMovingFrame, isMoving, movingStickerFiles, playbackOf, prepareMoving, type Clip, type MovingArt, type Playback,
} from '../lib/sticker-moving';
import type { StickerImage } from '../lib/sticker-platforms';
import { drawImage, type StickerStyle } from '../lib/sticker-render';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { NumberField } from './NumberField';
import { describeImage, PlatformField, usePlatform } from './PlatformField';
import { ListTools, SortableCards, sortByName } from './SortableCards';
import { StickerWarning } from './StillStickers';
import { ToolActive } from './ToolPane';
import { METHODS, useStickerQueue, type QueueEntry, type Wanted } from './useStickerQueue';

type Entry = QueueEntry<MovingArt> & {
  text: string;
  motion: Motion;
  clip: Clip;
};

const ACCEPT = `.jpg,.jpeg,.png,.webp,.gif,image/jpeg,image/png,image/webp,image/gif,.mp4,.m4v,.mov,.webm,.mkv,video/mp4,video/webm,video/quicktime,${STREAM_ACCEPT}`;
const MAX_BYTES = 200 * 1024 * 1024;
const settingsOf = ({ wanted, clip }: Entry) => `${wanted} ${Object.values(clip).join(' ')}`;

/** 把圖片、影片或 GIF 做成一組會動的貼圖。 */
export function MovingStickers() {
  const [style, setStyle] = useState<StickerStyle>({ outline: 4, textColor: '#222222' });
  const [speed, setSpeed] = useState<Speed>('normal');
  const [repeat, setRepeat] = useState(true);
  const [cover, setCover] = useState<number | null>(null);
  const [playing, setPlaying] = useState(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const [cutting, setCutting] = useState('');
  const [packing, setPacking] = useState<number | null>(null);
  const running = useRef<AbortController | null>(null);
  /** 影片與 GIF 的長度；重新取格時欄位才不會消失。 */
  const durations = useRef(new WeakMap<File, number>());
  const active = useContext(ToolActive);

  const queue = useStickerQueue<MovingArt, Entry>(async ({ file, clip }, wanted, engine, signal) => {
    setCutting('');
    const art = await prepareMoving(file, wanted, clip, engine, signal, (done, total) => setCutting(`（${done}／${total} 格）`));
    durations.current.set(file, art.duration);
    return art;
  }, settingsOf);
  const { entries, message, errors, setMessage, setErrors, working, ready, replace, edit } = queue;
  const busy = packing !== null;
  const [platform, choosePlatform] = usePlatform(MOVING_PLATFORMS, busy, ({ longest, side }) => {
    // 影片與 GIF 的長度上限或大小不同時，要重新取格；圖片直接沿用。
    replace(entries.map((entry) => {
      const { clip, file } = entry;
      if (!isMoving(file) || (clip.longest === longest && clip.side === side)) return entry;
      return { ...entry, art: null, problem: '', clip: { ...clip, longest, side, length: clip.length && Math.min(clip.length, longest) } };
    }));
  });

  useEffect(() => () => running.current?.abort(), []);

  function addFiles(files: File[]) {
    const { max, longest, side } = platform;
    if (entries.length + files.length > max) return setErrors([`一組最多 ${max} 張`]);
    queue.add(files, { text: '', motion: 'bounce', clip: { start: 0, length: null, longest, side } });
  }

  function changeAll(change: () => void) {
    change();
    setMessage('');
  }

  const finished = entries.length > 0 && ready === entries.length;
  const coverIndex = Math.max(0, entries.findIndex(({ id }) => id === cover));
  const coverEntry = entries[coverIndex];
  const problem = countProblem(entries.length, platform.count);
  const hasPictures = entries.some(({ file }) => !isMoving(file));

  async function download() {
    const { signal } = running.current = new AbortController();
    setPacking(0);
    setErrors([]);
    setMessage('');
    try {
      const stickers = entries.map(({ art, text, motion }) => ({ art: art!, text: text.trim(), motion }));
      const files = await movingStickerFiles(stickers, coverIndex, style, { speed, repeat }, platform, (done, total) => setPacking(Math.round((done / total) * 100)), signal);
      const zip = new File([await zipBlobs(files)], platform.zipName, { type: 'application/zip' });
      saveFile(zip);
      setMessage(`已打包 ${entries.length} 張會動的貼圖，${formatBytes(zip.size)}`);
    } catch (failure) {
      if (signal.aborted) setMessage('已取消');
      else setErrors([errorMessage(failure, '無法打包 ZIP，請重試')]);
    } finally {
      setPacking(null);
    }
  }

  const preview = (entry: Entry, image: MovingImage, text: string, label: string) => (
    <MovingPreview art={entry.art} motion={entry.motion} speed={speed} text={text} style={style} image={image} label={label} playing={playing && active && !busy} />
  );

  return (
    <>
      <PlatformField platforms={MOVING_PLATFORMS} value={platform.id} disabled={busy} onChange={choosePlatform}
        hint={`${describeImage(platform.image.size, FORMATS[platform.image.format], platform.image.maxBytes)}；影片與 GIF 最長 ${platform.longest} 秒`} />
      <FilePicker what="檔案" accept={ACCEPT} formats="JPEG、PNG、WebP、GIF 與影片" multiple maxBytes={MAX_BYTES} disabled={busy}
        limits={`最多 ${platform.max} 個；照片與影片第一次去背會先下載約 20 MB 的工具`}
        current={entries.length ? `已加入 ${entries.length} 個檔案` : undefined} onFiles={addFiles} />
      <section className="panel sticker" aria-label="會動的貼圖設定" aria-busy={working || busy} hidden={!entries.length}>
        {coverEntry && (
          <>
            <Fold title={platform.still ? '外框與主要圖片' : '外框與速度'} value={[
              hasPictures && SPEEDS[speed].label, style.outline ? `外框 ${style.outline}` : '沒有外框', platform.still && `第 ${entries.indexOf(coverEntry) + 1} 張`,
            ].filter(Boolean).join(' · ')}>
              <fieldset className="field-grid" disabled={busy}>
                {hasPictures && (
                  <label className="field">
                    <span className="field__label">動作速度</span>
                    <select className="field__input" value={speed} onChange={({ currentTarget: { value } }) => changeAll(() => setSpeed(value as Speed))}>
                      {(Object.keys(SPEEDS) as Speed[]).map((id) => <option key={id} value={id}>{SPEEDS[id].label}</option>)}
                    </select>
                    <span className="field__hint">只影響圖片，影片與 GIF 維持原本的速度</span>
                  </label>
                )}
                {!platform.loops && (
                  <label className="field">
                    <span className="field__label">播放次數</span>
                    <select className="field__input" value={repeat ? 'full' : 'once'} onChange={({ currentTarget: { value } }) => changeAll(() => setRepeat(value === 'full'))}>
                      <option value="full">重複到 {MOVING_SECONDS} 秒</option>
                      <option value="once">只播一次</option>
                    </select>
                  </label>
                )}
                <label className="field">
                  <span className="field__label">白色外框：{style.outline || '不加'}</span>
                  <input type="range" min={0} max={12} value={style.outline}
                    onChange={({ target }) => changeAll(() => setStyle({ ...style, outline: target.valueAsNumber }))} />
                </label>
                <ColorField id="moving-text-color" label="文字顏色" value={style.textColor} disabled={busy}
                  onChange={(textColor) => changeAll(() => setStyle({ ...style, textColor }))} />
                {platform.still && (
                  <>
                    <label className="field">
                      <span className="field__label">{platform.main && '主要圖片與'}{platform.still.label}用第幾張</span>
                      <select className="field__input" value={coverEntry.id} onChange={({ currentTarget: { value } }) => changeAll(() => setCover(Number(value)))}>
                        {entries.map(({ id, file }, index) => <option key={id} value={id}>第 {index + 1} 張（{file.name}）</option>)}
                      </select>
                    </label>
                    <div className="sticker-cover">
                      {platform.main && <figure>{preview(coverEntry, platform.main, '', '主要圖片')}<figcaption>主要圖片</figcaption></figure>}
                      <figure><StillPreview canvas={coverEntry.art?.frames[0]} style={style} image={platform.still} /><figcaption>{platform.still.label}</figcaption></figure>
                    </div>
                  </>
                )}
              </fieldset>
            </Fold>
            <ListTools count={`${entries.length} 張貼圖`} disabled={busy}
              onSort={entries.length > 1 ? () => replace(sortByName(entries), '已依檔名排序') : undefined} onClear={() => replace([])}>
              <button type="button" className="btn btn--secondary" onClick={() => setPlaying(!playing)}>{playing ? '暫停預覽' : '播放預覽'}</button>
            </ListTools>
            <SortableCards items={entries} label="貼圖順序" unit="張" disabled={busy} nameOf={({ file }) => file.name} onChange={replace}
              renderThumbnail={(entry) => preview(entry, platform.image, entry.text.trim(), '貼圖預覽')}
              renderDetails={({ id, file, art, text, wanted, motion, clip, problem: note }, position) => {
                const duration = durations.current.get(file) ?? 0;
                return (
                  <>
                    <p className="pdf-page__name" title={file.name}><span>{file.name}</span></p>
                    <div className="sticker-fields">
                      {!isMoving(file) && (
                        <select className="field__input" value={motion} disabled={busy} aria-label={`第 ${position} 張的動作`}
                          onChange={(event) => edit(id, { motion: event.currentTarget.value as Motion })}>
                          {MOTIONS.map(({ id: option, label }) => <option key={option} value={option}>{label}</option>)}
                        </select>
                      )}
                      <input className="field__input" value={text} maxLength={STICKER_TEXT_MAX} disabled={busy} placeholder="加文字（可不填）"
                        aria-label={`第 ${position} 張的文字`} onChange={(event) => edit(id, { text: event.currentTarget.value })} />
                      <select className="field__input" value={wanted} disabled={busy} aria-label={`第 ${position} 張怎麼去背`}
                        onChange={(event) => edit(id, { wanted: event.currentTarget.value as Wanted, art: null, problem: '' })}>
                        {METHODS.map((method) => <option key={method.id} value={method.id}>{method.label}</option>)}
                      </select>
                      {duration > 1 && (
                        <ClipFields id={id} clip={clip} duration={duration} disabled={busy} onChange={(next) => edit(id, { clip: next, art: null, problem: '' })} />
                      )}
                    </div>
                    {art && <StickerWarning note={note} opaque={art.opaque} size={platform.image.size} width={art.frames[0]!.width} height={art.frames[0]!.height} />}
                  </>
                );
              }} />
            <p className="field__hint sticker-note">
              {platform.upload}請只用自己畫的，或有權使用的素材。預覽的底色只是模擬聊天室，存檔是透明的。每張 20 格以內，太大時會自動減少顏色或降低畫質。本站與這些服務無關，尺寸依它們公布的規定。
            </p>
          </>
        )}
      </section>
      {entries.length > 0 ? (
        <ActionBar error={errors.length ? errors.join('\n') : undefined} progress={packing ?? (finished ? null : Math.round((ready / entries.length) * 100))}
          status={busy ? '正在製作動畫…' : finished ? [message, problem || (!message && `${entries.length} 張，可以打包`)].filter(Boolean).join('。')
            : `正在處理第 ${ready + 1}／${entries.length} 張${cutting}…`}>
          {busy
            ? <button type="button" className="btn btn--secondary" onClick={() => running.current?.abort()}>取消</button>
            : <button type="button" className="btn btn--primary" disabled={!finished} onClick={() => void download()}>下載 ZIP</button>}
        </ActionBar>
      ) : errors.length > 0 && <p role="alert" className="alert alert--error collage-errors">{errors.join('\n')}</p>}
    </>
  );
}

const MIN_CLIP = 0.5;
const tenth = (value: number) => Math.floor(value * 10) / 10;

/** 影片或 GIF 要用哪一段。 */
function ClipFields({ id, clip, duration, disabled, onChange }: {
  id: number; clip: Clip; duration: number; disabled: boolean; onChange: (clip: Clip) => void;
}) {
  const { start, length } = clip;
  const longest = (from: number) => Math.max(MIN_CLIP, tenth(Math.min(clip.longest, duration - from)));
  return (
    <div className="sticker-clip">
      <NumberField id={`clip-start-${id}`} label="開始（秒）" value={start} min={0} max={Math.max(0, tenth(duration - MIN_CLIP))} decimals={1} disabled={disabled}
        onChange={(next) => onChange({ ...clip, start: next, length: length && Math.min(length, longest(next)) })} />
      <NumberField id={`clip-length-${id}`} label="長度（秒）" value={length ?? longest(start)} min={MIN_CLIP} max={longest(start)} decimals={1} disabled={disabled}
        onChange={(next) => onChange({ ...clip, length: next })} />
    </div>
  );
}

/** 預覽最寬約 160 px，畫小一點比較快。 */
const PREVIEW_WIDTH = 160;
/** 檔案格式的說法。 */
const FORMATS = { apng: 'APNG', webp: 'WebP', webm: 'WebM' } as const;

interface MovingPreviewProps {
  art: MovingArt | null;
  motion: Motion;
  speed: Speed;
  text: string;
  style: StickerStyle;
  image: MovingImage;
  label: string;
  playing: boolean;
}

/** 重複播放的預覽。每一格第一次播到時才畫，之後重複使用。 */
function MovingPreview({ art, motion, speed, text, style, image, label, playing }: MovingPreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const index = useRef(0);
  const show = useMemo(() => {
    if (!art) return null;
    const playback: Playback = playbackOf(art, motion, speed);
    const drawn: HTMLCanvasElement[] = [];
    const scale = Math.min(1, PREVIEW_WIDTH / image.size.width);
    return {
      milliseconds: (playback.seconds * 1000) / playback.count,
      paint(target: HTMLCanvasElement) {
        const at = index.current %= playback.count;
        const picture = drawn[at] ??= drawMovingFrame(playback, at, style, text, image, scale);
        [target.width, target.height] = [picture.width, picture.height];
        target.getContext('2d')?.drawImage(picture, 0, 0);
      },
    };
  }, [art, motion, speed, text, style, image]);

  useEffect(() => {
    if (!show || !canvas.current) return;
    show.paint(canvas.current);
    if (!playing) return;
    const timer = setInterval(() => {
      index.current++;
      if (canvas.current) show.paint(canvas.current);
    }, show.milliseconds);
    return () => clearInterval(timer);
  }, [show, playing]);

  return <span className="sticker-thumb">{art ? <canvas ref={canvas} role="img" aria-label={label} /> : <span>等待處理…</span>}</span>;
}

function StillPreview({ canvas: art, style, image }: { canvas: HTMLCanvasElement | undefined; style: StickerStyle; image: StickerImage & { label: string } }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!canvas.current || !art) return;
    const picture = drawImage(art, '', style, image);
    [canvas.current.width, canvas.current.height] = [picture.width, picture.height];
    canvas.current.getContext('2d')?.drawImage(picture, 0, 0);
  }, [art, style, image]);
  return <span className="sticker-thumb">{art ? <canvas ref={canvas} role="img" aria-label={image.label} /> : <span>等待處理…</span>}</span>;
}
