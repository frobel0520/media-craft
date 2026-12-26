import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { fromHex, toHex, type Rgb } from '../lib/chroma-key';
import { decodeImage } from '../lib/decode-image';
import { errorMessage } from '../lib/error-message';
import { matchesAccept, sortFiles } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { detectFastFormats, formatDuration, formatTimestamp, VIDEO_INPUT_ACCEPT, type VideoOutputFormatId } from '../lib/video-compress';
import type { KeyBack } from '../lib/video-key';
import { KeyPainter } from '../lib/video-key-draw';
import { EDGE_MAX, KEY_SIZES, keySize, SCALE_MAX, SCALE_MIN, type KeyLook, type KeySize } from '../lib/video-key-plan';
import { layoutBitrates } from '../lib/video-layout-plan';
import { clipSeconds, MERGE_FORMATS, MERGE_MAX_OUTPUT_BYTES, MERGE_QUALITIES, type ClipTrim, type MergeQuality } from '../lib/video-merge-plan';
import { codecProblem, type VideoInfo } from '../lib/video-problem';
import type { VideoRunResult } from '../lib/video-runner';
import { ActionBar } from './ActionBar';
import { ClipPlayer, type PlayerClip } from './ClipPlayer';
import { ColorField } from './ColorField';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { ModeSwitch } from './ModeSwitch';
import { TrimDialog } from './TrimDialog';

interface Front {
  id: number;
  file: File;
  info: VideoInfo;
  trim: ClipTrim | null;
  /** 自動找到的布幕；null 是沒找到。 */
  screen: { color: Rgb; strength: number } | null;
}
type Scenery = { id: number; file: File; picture: ImageBitmap; info: null } | { id: number; file: File; picture: null; info: VideoInfo };
type Sound = 'front' | 'back' | 'both' | 'none';

const BACKS = [
  { id: 'file', title: '圖片或影片', desc: '影片太短會重複播放' },
  { id: 'color', title: '單一顏色', desc: '換成乾淨的底色' },
  { id: 'none', title: '透明', desc: '給剪輯軟體疊上去' },
] as const;
type BackMode = (typeof BACKS)[number]['id'];

const PICTURES = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp';
const PICTURE_MAX_BYTES = 50 * 1024 * 1024;
const ALPHA_FORMAT: VideoOutputFormatId = 'webm-vp9';
const NO_EDGES = { left: 0, right: 0, top: 0, bottom: 0 };
const EDGES = [['left', '左'], ['right', '右'], ['top', '上'], ['bottom', '下']] as const;
const START: KeyLook = { color: [0, 177, 64], strength: 25, softness: 85, spill: 100, edges: NO_EDGES, scale: 100, x: 0, y: 0 };
/** 點選顏色時取附近幾個像素的平均，免得剛好點到雜訊。 */
const PICK_SIZE = 5;

const limit = (value: number, most: number) => Math.min(most, Math.max(-most, value));
const signed = (value: number) => `${value > 0 ? '+' : ''}${Math.round(value * 100)}%`;

async function readInfo(file: File): Promise<{ info: VideoInfo; problem: '' } | { info: null; problem: string }> {
  const info = await import('../lib/video-fast').then(({ inspectVideo }) => inspectVideo(file)).catch(() => null);
  if (!info) return { info: null, problem: '這個瀏覽器讀不到這部影片，可能是不支援的格式（例如 AVI），或檔案已經損毀。' };
  if (info.codec === undefined) return { info: null, problem: '這個檔案沒有影像。' };
  return info.decodable ? { info, problem: '' } : { info: null, problem: codecProblem(info.codec, '不能去背') };
}

/** 去掉綠幕或藍幕，換成別的背景。 */
export default function VideoKey() {
  const [front, setFront] = useState<Front | null>(null);
  const [scenery, setScenery] = useState<Scenery | null>(null);
  const [mode, setMode] = useState<BackMode>('file');
  const [color, setColor] = useState('#ffffff');
  const [look, setLook] = useState<KeyLook>(START);
  const [picking, setPicking] = useState(false);
  const [sound, setSound] = useState<Sound>('front');
  const [backVolume, setBackVolume] = useState(30);
  const [sizeId, setSizeId] = useState<KeySize>('auto');
  const [quality, setQuality] = useState<MergeQuality>('high');
  const [formatId, setFormatId] = useState<VideoOutputFormatId>('mp4-h264');
  const [formats, setFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [reading, setReading] = useState<'front' | 'back' | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<VideoRunResult | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [backError, setBackError] = useState('');
  const [trimming, setTrimming] = useState(false);
  const nextId = useRef(0);
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const backInput = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const painter = useRef<KeyPainter | null>(null);
  const drag = useRef<{ pointer: number; x: number; y: number; from: KeyLook } | null>(null);
  const busy = reading !== null || progress !== null;
  const resultUrl = result?.url;
  const picture = scenery?.picture;

  useEffect(() => {
    void detectFastFormats().then((supported) => {
      setFormats(supported);
      const usable = MERGE_FORMATS.find(({ id }) => supported.has(id));
      if (usable) setFormatId((current) => (supported.has(current) ? current : usable.id));
    });
  }, []);
  useEffect(() => () => {
    run.current++;
    abort.current?.();
  }, []);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);
  useEffect(() => () => picture?.close(), [picture]);

  function outdate(note = '') {
    setResult(null);
    setError('');
    setMessage(note);
  }
  /** 改了會影響結果的設定。 */
  function pick<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      outdate();
    };
  }
  function change(patch: Partial<KeyLook>) {
    setLook((current) => ({ ...current, ...patch }));
    outdate();
  }

  async function openFront(file: File) {
    const current = ++run.current;
    outdate();
    setReading('front');
    const { info, problem } = await readInfo(file);
    const screen = info ? await import('../lib/video-key').then(({ findScreen }) => findScreen(file, info.durationSec)).catch(() => null) : null;
    if (run.current !== current) return;
    setReading(null);
    if (!info) return setError(`${file.name}：${problem}`);
    setFront({ id: ++nextId.current, file, info, trim: null, screen });
    setLook({ ...START, ...screen });
    setPicking(!screen);
    if (!info.audioDecodable) setSound('none');
    else if (sound === 'none') setSound('front');
  }

  async function openBack(files: File[]) {
    const { accepted: [file], notice } = sortFiles(files, {
      accepts: (candidate) => matchesAccept(candidate, `${PICTURES},${VIDEO_INPUT_ACCEPT}`), formats: 'JPEG、PNG、WebP 圖片或影片', multiple: false,
    });
    setBackError(notice);
    if (!file) return;
    const current = ++run.current;
    const isPicture = matchesAccept(file, PICTURES);
    if (isPicture && file.size > PICTURE_MAX_BYTES) return setBackError(`背景圖片最大 ${formatBytes(PICTURE_MAX_BYTES)}`);
    outdate();
    setReading('back');
    try {
      const id = ++nextId.current;
      const next = isPicture ? { id, file, picture: await decodeImage(file), info: null } : { id, file, picture: null, ...(await readInfo(file)) };
      if (run.current !== current) return next.picture?.close();
      if (!isPicture && !next.info) return setBackError(`${file.name}：${'problem' in next ? next.problem : ''}`);
      setScenery(next as Scenery);
      if (!next.info?.audioDecodable) setSound((heard) => (heard === 'both' ? 'front' : heard === 'back' ? 'none' : heard));
    } catch (failure) {
      if (run.current === current) setBackError(errorMessage(failure, '讀不到這個檔案'));
    } finally {
      if (run.current === current) setReading(null);
    }
  }

  const size = front && keySize(front.info, sizeId);
  const seconds = front ? clipSeconds(front) : 0;
  const isAlpha = mode === 'none';
  const backVideo = mode === 'file' && scenery?.info ? scenery : null;
  const backHeard = backVideo?.info.audioDecodable ?? false;
  const volume = sound === 'front' || sound === 'both' ? 1 : 0;
  const volumeOfBack = !backHeard ? 0 : sound === 'back' ? 1 : sound === 'both' ? backVolume / 100 : 0;
  const outputId = isAlpha ? ALPHA_FORMAT : formatId;
  const unsupported = formats !== null && !MERGE_FORMATS.some(({ id }) => formats.has(id));
  const problem = isAlpha && formats && !formats.has(ALPHA_FORMAT) ? '這個瀏覽器不能輸出透明的影片，請改用電腦版的 Chrome 或 Edge'
    : mode === 'file' && !scenery ? '請選取背景圖片或影片' : '';
  const rates = front && size && layoutBitrates(size, 30, [front, ...(backVideo ? [backVideo] : [])].map(({ file, info }) => ({ bytes: file.size, durationSec: info.durationSec })), quality);
  const estimated = rates ? ((rates.videoBitsPerSecond + rates.audioBitsPerSecond) * seconds) / 8 : 0;
  const tooLarge = estimated > MERGE_MAX_OUTPUT_BYTES;
  const clips: PlayerClip[] = front ? [
    { id: front.id, file: front.file, startSec: front.trim?.startSec ?? 0, seconds, volume },
    ...(backVideo ? [{ id: backVideo.id, file: backVideo.file, startSec: 0, seconds: backVideo.info.durationSec, volume: volumeOfBack, loops: true }] : []),
  ] : [];

  async function build() {
    if (!front || !size) return;
    const current = ++run.current;
    outdate();
    setPicking(false);
    setProgress(0);
    const back: KeyBack = isAlpha ? { kind: 'none' } : mode === 'color' ? { kind: 'color', color } : { kind: scenery!.info ? 'video' : 'picture', file: scenery!.file };
    try {
      const { keyVideo } = await import('../lib/video-key');
      if (run.current !== current) return;
      const made = await keyVideo({
        file: front.file, trim: front.trim, back, size, look, volume, backVolume: volumeOfBack, formatId: outputId, quality,
        onProgress: (percent) => { if (run.current === current) setProgress(percent); },
        registerAbort: (stop) => { abort.current = stop; },
      });
      if (run.current === current) setResult(made);
      else if (made) URL.revokeObjectURL(made.url);
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, '無法產生影片，請重試，或改選較小的尺寸或其他格式'));
    } finally {
      if (run.current === current) {
        abort.current = null;
        setProgress(null);
      }
    }
  }

  function cancel() {
    run.current++;
    abort.current?.();
    abort.current = null;
    setReading(null);
    setProgress(null);
    setMessage('已取消');
  }

  /** 點選畫面取色，或拖曳移動位置。 */
  function press(event: PointerEvent<HTMLCanvasElement>) {
    if (busy || event.button !== 0) return;
    const canvas = event.currentTarget;
    if (!picking) {
      canvas.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, from: look };
      return;
    }
    const frame = canvas.getBoundingClientRect();
    const [x, y] = [((event.clientX - frame.left) / frame.width) * canvas.width, ((event.clientY - frame.top) / frame.height) * canvas.height];
    const { data } = canvas.getContext('2d')!.getImageData(Math.round(x - PICK_SIZE / 2), Math.round(y - PICK_SIZE / 2), PICK_SIZE, PICK_SIZE);
    const seen = Array.from({ length: PICK_SIZE ** 2 }, (_, index) => data.subarray(index * 4, index * 4 + 4)).filter(([, , , alpha]) => alpha === 255);
    if (!seen.length) return;
    const mean = (part: number) => Math.round(seen.reduce((sum, each) => sum + each[part]!, 0) / seen.length);
    change({ color: [mean(0), mean(1), mean(2)] });
    setPicking(false);
  }
  function move(event: PointerEvent<HTMLCanvasElement>) {
    const held = drag.current;
    if (!held || held.pointer !== event.pointerId) return;
    const { width, height } = event.currentTarget.getBoundingClientRect();
    change({ x: limit(held.from.x + (event.clientX - held.x) / width, 1), y: limit(held.from.y + (event.clientY - held.y) / height, 1) });
  }
  const release = () => { drag.current = null; };

  const slider = (label: string, key: 'strength' | 'softness' | 'spill' | 'scale', min: number, max: number, hint?: string) => (
    <label className="field">
      <span className="field__label">{label}：{look[key]}%</span>
      <input type="range" min={min} max={max} value={look[key]} disabled={busy} onChange={({ target }) => change({ [key]: target.valueAsNumber })} />
      {hint && <span className="field__hint">{hint}</span>}
    </label>
  );
  const cropped = EDGES.filter(([edge]) => look.edges[edge] > 0).map(([edge, name]) => `${name} ${look.edges[edge]}%`);
  const isMoved = look.scale !== 100 || Math.round(look.x * 100) !== 0 || Math.round(look.y * 100) !== 0;
  const isGuessed = !front?.screen || (look.strength === front.screen.strength && toHex(look.color) === toHex(front.screen.color));
  const sounds = [
    { id: 'front', label: '綠幕影片的聲音', usable: front?.info.audioDecodable ?? false }, { id: 'back', label: '背景影片的聲音', usable: backHeard },
    { id: 'both', label: '兩個一起播', usable: backHeard && (front?.info.audioDecodable ?? false) }, { id: 'none', label: '不要聲音', usable: true },
  ] as const;
  const shownSound = sounds.find(({ id }) => id === sound)!;
  const heardLabel = shownSound.usable ? shownSound.label : '不要聲音';
  return (
    <>
      <Hero tool="video-key">把影片裡的綠幕或藍幕去掉，換成圖片、另一部影片或單一顏色，也能輸出透明的影片。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法製作影片，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="綠幕影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV、MTS 等瀏覽器能播放的影片" limits="背景要是綠色或藍色的布幕"
        disabled={busy || unsupported} current={front ? `${front.file.name}（${formatDuration(front.info.durationSec)}）` : undefined} onFiles={([file]) => void openFront(file!)} />
      <section ref={panel} className="panel slideshow" aria-label="去背設定" aria-busy={busy} hidden={!front}>
        {front && size && <>
          {result ? (
            <figure className="merge-result">
              <video className={isAlpha ? 'key-clear' : undefined} controls playsInline preload="metadata" src={result.url} aria-label="完成的影片" />
              <figcaption className="muted">{result.outputWidth} × {result.outputHeight} · {formatDuration(seconds)} · {formatBytes(result.byteLength)}</figcaption>
            </figure>
          ) : (
            <ClipPlayer clips={clips} size={size} seconds={seconds} disabled={busy}
              paint={(context, [person, moving], _, view) => {
                painter.current ??= new KeyPainter();
                const still = picture && { width: picture.width, height: picture.height, draw: (to: typeof context | OffscreenCanvasRenderingContext2D, x: number, y: number, width: number, height: number) => to.drawImage(picture, x, y, width, height) };
                if (picking) painter.current.paint(context, view, person ?? null, null, { ...START }, false);
                else painter.current.paint(context, view, person ?? null, mode === 'color' ? color : isAlpha ? null : still ?? moving ?? null, look);
              }}
              canvasProps={{ className: `key-canvas ${picking ? 'key-canvas--pick' : ''}`, onPointerDown: press, onPointerMove: move, onPointerUp: release, onPointerCancel: release }} />
          )}
          {picking && !result && (
            <p role="status" className="alert alert--note">{front.screen ? '點一下畫面裡的布幕，就會用那裡的顏色。' : '找不到綠色或藍色的布幕，請點一下畫面裡要去掉的顏色。'}</p>
          )}
          <ModeSwitch label="換成什麼背景" modes={BACKS} value={mode} disabled={busy} onChange={pick(setMode)} />
          {mode === 'file' && <>
            <input ref={backInput} type="file" hidden accept={`${PICTURES},${VIDEO_INPUT_ACCEPT}`} aria-label="背景檔案" onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void openBack(files);
            }} />
            <div className="music-file">
              <button type="button" className={`btn ${scenery ? 'btn--secondary' : 'btn--primary'}`} disabled={busy} onClick={() => backInput.current?.click()}>{scenery ? '更換' : '選取'}背景</button>
              <p className="field__hint">{scenery ? scenery.file.name : 'JPEG、PNG、WebP 或影片，會填滿畫面'}</p>
            </div>
            {backError && <p role="alert" className="alert alert--error">{backError}</p>}
          </>}
          {isAlpha && <p className="field__hint">輸出 WebM（VP9）。Safari 和部分剪輯軟體不支援透明的影片，那就選「單一顏色」。</p>}
          <fieldset className="field-grid" disabled={busy}>
            {mode === 'color' && <ColorField id="key-back" label="背景顏色" value={color} disabled={busy} onChange={pick(setColor)} />}
            {slider('去除強度', 'strength', 0, 100, '布幕沒去乾淨就調高，人變透明就調低。')}
            <div className="field">
              <ColorField id="key-screen" label="布幕顏色" value={toHex(look.color)} disabled={busy} onChange={(value) => change({ color: fromHex(value) })} />
              <div className="key-pick">
                <button type="button" className={`btn btn--secondary btn--compact ${picking ? 'btn--active' : ''}`} aria-pressed={picking} disabled={busy} onClick={() => {
                  setResult(null);
                  setPicking(!picking);
                  // 按鈕在下面，預覽可能已經捲出畫面。
                  if (!picking) requestAnimationFrame(() => panel.current?.querySelector('canvas')?.scrollIntoView?.({ block: 'center' }));
                }}>從畫面點選</button>
                {!isGuessed && <button type="button" className="btn btn--ghost btn--compact" disabled={busy} onClick={() => change(front.screen!)}>回到自動判斷</button>}
              </div>
            </div>
          </fieldset>
          <Fold title="大小與位置" value={isMoved ? `${look.scale}% · 左右 ${signed(look.x)} · 上下 ${signed(look.y)}` : '靠下置中，和畫面一樣高'}>
            <fieldset className="field-grid" disabled={busy}>
              {slider('大小', 'scale', SCALE_MIN, SCALE_MAX)}
              {([['x', '左右'], ['y', '上下']] as const).map(([axis, name]) => (
                <label key={axis} className="field">
                  <span className="field__label">{name}移動：{signed(look[axis])}</span>
                  <input type="range" min={-100} max={100} value={Math.round(look[axis] * 100)} onChange={({ target }) => change({ [axis]: target.valueAsNumber / 100 })} />
                </label>
              ))}
            </fieldset>
            <p className="field__hint">也可以直接在預覽畫面上拖曳。</p>
            {isMoved && <button type="button" className="btn btn--secondary btn--compact" disabled={busy} onClick={() => change({ scale: 100, x: 0, y: 0 })}>放回原位</button>}
          </Fold>
          <Fold title="邊緣與反光" value={[`柔和 ${look.softness}%`, `消除反光 ${look.spill}%`, cropped.length > 0 && `裁掉${cropped.join('、')}`].filter(Boolean).join(' · ')}>
            <fieldset className="field-grid" disabled={busy}>
              {slider('邊緣柔和', 'softness', 0, 100, '頭髮有洞就調低，邊緣太硬就調高。')}
              {slider('消除布幕反光', 'spill', 0, 100, '去掉照在人身上的綠光或藍光。')}
              {EDGES.map(([edge, name]) => (
                <label key={edge} className="field">
                  <span className="field__label">裁掉{name}邊：{look.edges[edge]}%</span>
                  <input type="range" min={0} max={EDGE_MAX} value={look.edges[edge]} onChange={({ target }) => change({ edges: { ...look.edges, [edge]: target.valueAsNumber } })} />
                </label>
              ))}
            </fieldset>
            <p className="field__hint">布幕沒有拍滿畫面時，把旁邊露出來的部分裁掉。</p>
          </Fold>
          <Fold title="聲音與長度" value={`${heardLabel} · ${formatDuration(seconds)}`}>
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">聲音</span>
                <select className="field__input" value={shownSound.usable ? sound : 'none'} onChange={(event) => pick(setSound)(event.currentTarget.value as Sound)}>
                  {sounds.map(({ id, label, usable }) => <option key={id} value={id} disabled={!usable}>{label}</option>)}
                </select>
              </label>
              {sound === 'both' && backHeard && (
                <label className="field">
                  <span className="field__label">背景影片的音量：{backVolume}%</span>
                  <input type="range" min={5} max={100} step={5} value={backVolume} onChange={({ target }) => pick(setBackVolume)(target.valueAsNumber)} />
                </label>
              )}
              <div className="field">
                <span className="field__label">使用的範圍</span>
                <button type="button" className="btn btn--secondary" onClick={() => setTrimming(true)}>剪頭尾</button>
                <span className="field__hint">{front.trim ? `${formatTimestamp(front.trim.startSec)} – ${formatTimestamp(front.trim.endSec)}` : '整部'}</span>
              </div>
            </fieldset>
          </Fold>
          <Fold title="輸出格式與畫質" value={`${MERGE_FORMATS.find(({ id }) => id === outputId)?.shortLabel} · ${MERGE_QUALITIES.find(({ id }) => id === quality)!.label.replace(/（.*/, '')} · ${size.width} × ${size.height}`}>
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">影片尺寸</span>
                <select className="field__input" value={sizeId} onChange={(event) => pick(setSizeId)(event.currentTarget.value as KeySize)}>
                  {KEY_SIZES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field__label">畫質</span>
                <select className="field__input" value={quality} onChange={(event) => pick(setQuality)(event.currentTarget.value as MergeQuality)}>
                  {MERGE_QUALITIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
                <span className="field__hint">預估約 {formatBytes(estimated)}</span>
              </label>
              {!isAlpha && (
                <label className="field">
                  <span className="field__label">輸出格式</span>
                  <select className="field__input" value={formatId} onChange={(event) => pick(setFormatId)(event.currentTarget.value as VideoOutputFormatId)}>
                    {MERGE_FORMATS.map(({ id, label }) => <option key={id} value={id} disabled={formats !== null && !formats.has(id)}>{label}</option>)}
                  </select>
                </label>
              )}
            </fieldset>
          </Fold>
        </>}
      </section>
      {front || reading ? (
        <ActionBar error={error || (tooLarge ? `預估 ${formatBytes(estimated)}，超過 ${formatBytes(MERGE_MAX_OUTPUT_BYTES)} 的上限。請降低畫質、選較小的尺寸，或剪短影片。` : '')} progress={progress}
          status={reading ? (reading === 'front' ? '正在讀取影片並找出布幕…' : '正在讀取背景…')
            : progress !== null ? `處理中 ${progress}%`
              : result ? `完成，${formatBytes(result.byteLength)}` : message || problem || `輸出 ${formatDuration(seconds)}，約 ${formatBytes(estimated)}`}>
          {front && (
            <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`}
              disabled={busy || problem !== '' || formats === null || unsupported || tooLarge} onClick={() => void build()}>產生影片</button>
          )}
          {busy && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {result && !isAlpha && <ContinueButton onUse={(deliver) => deliver(new File([result.blob], result.fileName, { type: result.blob.type }))} />}
          {result && <a className="btn btn--primary" href={result.url} download={result.fileName}>下載 {result.mimeType === 'video/mp4' ? 'MP4' : 'WebM'}</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error merge-errors">{error}</p>}
      {trimming && front && (
        <TrimDialog file={front.file} durationSec={front.info.durationSec} trim={front.trim} onClose={() => setTrimming(false)}
          onApply={(range) => {
            setTrimming(false);
            setFront({ ...front, trim: range });
            outdate();
          }} />
      )}
    </>
  );
}
