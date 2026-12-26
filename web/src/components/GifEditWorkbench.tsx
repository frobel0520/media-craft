import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { GIF_SPEEDS, GIF_VIDEO_FORMATS, type FrameRange, type GifEdit } from '../lib/gif-edit';
import type { GifImage, GifImageType } from '../lib/gif-frames';
import { startGifJob, type GifJob } from '../lib/gif-job';
import { gifLayers } from '../lib/gif-layers';
import { gifFrames, loadGifPlayer, type GifPlayer } from '../lib/gif-player';
import { describeGif, type GifInfo } from '../lib/gif-target';
import { PLAY_ORDERS, PLAY_TIMES, timesLabel, type PlayOrder } from '../lib/play-order';
import { saveFile } from '../lib/save-file';
import { detectFastFormats, type VideoOutputFormatId } from '../lib/video-compress';
import { describeTurn, isTurned, UPRIGHT, type TurnedCrop } from '../lib/turn';
import { exactCrop, turnedSize, type VideoCrop } from '../lib/video-crop';
import { fromTurned } from '../lib/video-redact';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { GIF_TIMELINE } from './ClipRangeFields';
import { ContinueButton } from './ContinueButton';
import { ColorField } from './ColorField';
import { CropBox, CropChoices, CropShade } from './CropFields';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { FoldStack } from './FoldStack';
import { GifImageList } from './GifImageList';
import { GifCanvas, GifSeek } from './GifPlayerView';
import { GifTrimFields } from './GifTrimFields';
import { Hero } from './Hero';
import { ModeSwitch } from './ModeSwitch';
import { CurrentEntry, ToolActive, useEntryMode } from './ToolPane';
import { SubtitleFields, SubtitlePreview, useSubtitles } from './SubtitleFields';
import { TurnFields } from './TurnFields';
import { useVideoMark, VideoMarkFields, VideoMarkPreview } from './VideoMarkFields';
import { useVideoRedactions, VideoRedactFields, VideoRedactPreview } from './VideoRedactFields';

type Mode = 'gif' | 'video' | 'frames';

interface Source {
  file: File;
  url: string;
  info: GifInfo;
}

interface Result {
  url: string;
  file: File;
  /** 影片才有。 */
  format?: string;
  summary: string;
}

const MAX_FILE_BYTES = 32 * 1024 * 1024;
/** GIF 的文字通常是一句話，放在下方中間、大一點才看得清楚。 */
const MARK_DEFAULTS = { textScale: 10, position: 'bottom' } as const;

const MODES: ReadonlyArray<{ id: Mode; title: string; desc: string }> = [
  { id: 'gif', title: '存成 GIF', desc: '裁切、旋轉、剪短、變速、加文字或打碼' },
  { id: 'video', title: '轉成影片', desc: 'MP4 或 WebM，也能同時裁切與變速' },
  { id: 'frames', title: '拆成圖片', desc: '每一格存成 PNG 或 JPEG' },
];

/** 還沒改任何東西時，下方說明先做什麼；鍵是功能要展開的那一組。 */
const FIRST_STEPS: Readonly<Record<string, string>> = {
  crop: '先選要留下的比例', turn: '先選要轉的方向', trim: '先選要留下哪幾格', mark: '先輸入文字或選圖片', subtitles: '先加一句字幕', redact: '先加入要遮住的方框', speed: '先選播放速度或順序',
};

/** 收起來時顯示的播放方式。 */
function describePlay(speed: number, order: PlayOrder): string {
  const changed = [speed !== 1 && `${speed}x`, order !== 'forward' && PLAY_ORDERS.find(({ id }) => id === order)!.label];
  return changed.filter(Boolean).join(' · ') || '和原本一樣';
}

const inspect = (wasmUrl: string, buffer: ArrayBuffer) => startGifJob({ type: 'inspect', wasmUrl, buffer });

/** GIF 裁切、旋轉、剪頭尾、變速、倒著播、加文字、上字幕、打碼，或轉成影片與圖片。 */
export default function GifEditWorkbench({ wasmReady, wasmUrl }: { wasmReady: boolean; wasmUrl: string }) {
  const [mode, setMode] = useState<Mode>('gif');
  const [source, setSource] = useState<Source | null>(null);
  const [crop, setCrop] = useState<VideoCrop | null>(null);
  const [turn, setTurn] = useState(UPRIGHT);
  const [trim, setTrim] = useState<FrameRange | null>(null);
  const [speed, setSpeed] = useState(1);
  const [order, setOrder] = useState<PlayOrder>('forward');
  const [formatId, setFormatId] = useState<VideoOutputFormatId>('mp4-h264');
  const [times, setTimes] = useState(1);
  const [imageType, setImageType] = useState<GifImageType>('image/png');
  /** 影片與 JPEG 不能透明。 */
  const [background, setBackground] = useState('#ffffff');
  /** 還在偵測時是 null。 */
  const [formats, setFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [made, setMade] = useState<Result | null>(null);
  const [madeImages, setMadeImages] = useState<GifImage[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [zipping, setZipping] = useState(false);
  const [error, setError] = useState('');
  /** 逐格播放的預覽；剪頭尾、打碼、加文字或上字幕時才需要，第一次展開時才讀取。 */
  const [player, setPlayer] = useState<GifPlayer | null>(null);
  const [reading, setReading] = useState(0);
  const [playerError, setPlayerError] = useState('');
  const playerRef = useRef<GifPlayer | null>(null);
  const stopReading = useRef<AbortController | null>(null);
  const videoMark = useVideoMark(playerRef, GIF_TIMELINE, MARK_DEFAULTS);
  const videoRedact = useVideoRedactions(playerRef, GIF_TIMELINE);
  const videoSubtitles = useSubtitles(GIF_TIMELINE, { scale: MARK_DEFAULTS.textScale });
  const [redactOpen, setRedactOpen] = useState(false);
  const { mark } = videoMark;
  const { items: redactions } = videoRedact;
  const { subtitles } = videoSubtitles;
  /** 蓋在畫面上的內容；改過之後，先前的結果就不算數。 */
  const covers = useMemo(() => ({ redactions, mark, subtitles }), [redactions, mark, subtitles]);
  const [madeWith, setMadeWith] = useState(covers);
  useEffect(() => { if (player) player.range = trim; }, [player, trim]);
  const active = useContext(ToolActive);
  useEffect(() => { if (!active) player?.pause(); }, [active, player]);
  const entry = useContext(CurrentEntry);
  const part = entry?.mode === mode ? entry.part : undefined;
  /** 取消或換檔後，先前的工作就不能再更新畫面。 */
  const run = useRef(0);
  const stop = useRef<(() => void) | null>(null);

  useEffect(() => {
    void detectFastFormats().then((supported) => {
      setFormats(supported);
      const usable = GIF_VIDEO_FORMATS.find(({ id }) => supported.has(id));
      if (usable) setFormatId((current) => (supported.has(current) ? current : usable.id));
    });
  }, []);
  useEffect(() => () => {
    run.current++;
    stop.current?.();
    stopReading.current?.abort();
    playerRef.current?.close();
  }, []);
  const [sourceUrl, resultUrl] = [source?.url, made?.url];
  useEffect(() => () => { if (sourceUrl) URL.revokeObjectURL(sourceUrl); }, [sourceUrl]);
  useEffect(() => () => { if (resultUrl) URL.revokeObjectURL(resultUrl); }, [resultUrl]);

  /** 停下目前的工作並清掉結果；回傳新工作的編號。 */
  function restart(): number {
    stop.current?.();
    stop.current = null;
    setMade(null);
    setMadeImages([]);
    setError('');
    setBusy(false);
    setProgress(null);
    return ++run.current;
  }

  useEntryMode(MODES, busy, changeMode);
  function changeMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    restart();
  }

  function closePlayer() {
    stopReading.current?.abort();
    stopReading.current = null;
    playerRef.current?.close();
    playerRef.current = null;
    setPlayer(null);
    setPlayerError('');
  }

  /** 讀取每一格，之後的預覽可以暫停與選擇某一格。 */
  async function openPlayer() {
    if (!source || stopReading.current) return;
    const abort = new AbortController();
    stopReading.current = abort;
    setReading(0);
    setPlayerError('');
    try {
      const loaded = await loadGifPlayer({ wasmUrl, buffer: await source.file.arrayBuffer(), onProgress: (percent) => { if (!abort.signal.aborted) setReading(percent); } }, abort.signal);
      if (abort.signal.aborted) return loaded.close();
      playerRef.current = loaded;
      setPlayer(loaded);
      if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) loaded.play();
    } catch (failure) {
      if (abort.signal.aborted) return;
      stopReading.current = null;
      setPlayerError(errorMessage(failure, '無法讀取這個 GIF 的每一格，請收合後再展開一次'));
    }
  }

  async function open(file: File) {
    const current = restart();
    closePlayer();
    videoMark.setRange(null);
    videoRedact.reset();
    setSource(null);
    setCrop(null);
    setTurn(UPRIGHT);
    setTrim(null);
    setBusy(true);
    try {
      const job = inspect(wasmUrl, await file.arrayBuffer());
      if (run.current !== current) return job.cancel();
      stop.current = job.cancel;
      const inspected = await job.result;
      if (run.current === current && inspected.type === 'inspected') setSource({ file, url: URL.createObjectURL(file), info: inspected.info });
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, '無法讀取這個 GIF'));
    } finally {
      if (run.current === current) setBusy(false);
    }
  }

  const baseName = source?.file.name.replace(/\.gif$/i, '') ?? '';
  /** 轉好方向之後的畫面。 */
  const frame = turnedSize(source?.info ?? { width: 0, height: 0 }, turn.rotation);
  const area = exactCrop(crop, frame);
  const kept = area ?? { x: 0, y: 0, ...frame };
  const covered = redactions.length > 0 || mark !== null || subtitles !== null;
  /** 文字與字幕在換檔後會留著，要重新讀取每一格才放得上去。 */
  const waitsForFrames = source !== null && covered && !player;
  useEffect(() => { if (waitsForFrames) void openPlayer(); }, [waitsForFrames]);
  const unchanged = mode === 'gif' && !area && !isTurned(turn) && !trim && order === 'forward' && speed === 1 && !covered;
  const [result, images] = madeWith === covers ? [made, madeImages] : [null, []];
  const noVideo = mode === 'video' && formats !== null && !GIF_VIDEO_FORMATS.some(({ id }) => formats.has(id));

  async function build() {
    if (!source) return;
    const current = restart();
    setBusy(true);
    setMadeWith(covers);
    playerRef.current?.pause();
    try {
      const edit: GifEdit = {
        area: area && fromTurned(area, source.info, turn), turn, frames: trim, order, speed,
        layers: player ? gifLayers({ ...covers, source: source.info, turn, kept, frames: player.frames }) : [],
      };
      const buffer = await source.file.arrayBuffer();
      if (run.current !== current) return;
      if (mode === 'frames') {
        const abort = new AbortController();
        stop.current = () => abort.abort();
        const { gifToImages } = await import('../lib/gif-frames');
        const pictures = await gifToImages({
          wasmUrl, buffer, baseName, edit, type: imageType, background, onProgress: (percent) => { if (run.current === current) setProgress(percent); },
        }, abort.signal);
        if (run.current !== current) return;
        setMadeImages(pictures);
        setPicked(new Set(pictures.keys()));
        return;
      }
      let next: Result;
      if (mode === 'gif') {
        const job: GifJob = startGifJob({ type: 'edit', wasmUrl, buffer, edit });
        stop.current = job.cancel;
        const edited = await job.result;
        if (edited.type !== 'edited') throw new Error('無法處理這個 GIF');
        const blob = new Blob([edited.buffer], { type: 'image/gif' });
        next = { url: URL.createObjectURL(blob), file: new File([blob], `${baseName}-edited.gif`, { type: blob.type }), summary: describeGif(edited.info) };
      } else {
        const abort = new AbortController();
        stop.current = () => abort.abort();
        // 影片元件較大，用到時才載入。
        const { gifToVideo } = await import('../lib/gif-video');
        const { blob, width, height, durationMs } = await gifToVideo({
          wasmUrl, buffer, edit, formatId, times, background, onProgress: (percent) => { if (run.current === current) setProgress(percent); },
        }, abort.signal);
        const format = GIF_VIDEO_FORMATS.find(({ id }) => id === formatId)!;
        next = {
          url: URL.createObjectURL(blob), file: new File([blob], `${baseName}.${format.extension}`, { type: blob.type }), format: format.shortLabel,
          summary: `${width} × ${height} · ${(durationMs / 1000).toFixed(1)} 秒`,
        };
      }
      if (run.current === current) setMade(next);
      else URL.revokeObjectURL(next.url);
    } catch (failure) {
      if (run.current === current) setError(errorMessage(failure, mode === 'video' ? '無法轉成影片，請重試，或改用其他格式' : '無法處理這個 GIF，請重試'));
    } finally {
      if (run.current === current) {
        stop.current = null;
        setBusy(false);
        setProgress(null);
      }
    }
  }

  const keptTime = player && trim ? [{ startSec: player.frames[trim.first]!.startSec, endSec: player.frames[trim.end - 1]!.endSec }] : null;
  /** 和影片的預覽一樣，先轉方向再放滿畫面。 */
  const turnedStyle = source ? {
    width: `${(source.info.width / frame.width) * 100}%`,
    height: `${(source.info.height / frame.height) * 100}%`,
    transform: `translate(-50%, -50%) rotate(${turn.rotation}deg) scale(${turn.flipH ? -1 : 1}, ${turn.flipV ? -1 : 1})`,
  } : undefined;
  const timeline = { player: playerRef, durationSec: player?.frames.at(-1)!.endSec ?? 0, kept: keptTime, disabled: busy };
  const waiting = playerError ? <p role="alert" className="alert alert--error">{playerError}</p>
    : <p role="status" className="field__hint">正在讀取每一格 {reading}%</p>;

  const chosen = images.filter((_, index) => picked.has(index)).map(({ file }) => file);
  const chosenBytes = chosen.reduce((sum, { size }) => sum + size, 0);

  async function downloadImages() {
    if (chosen.length === 1) return saveFile(chosen[0]!);
    setZipping(true);
    setError('');
    try {
      const zip = await zipBlobs(chosen.map((file) => ({ name: file.name, blob: file })));
      saveFile(new File([zip], `${baseName}-images.zip`, { type: zip.type }));
    } catch {
      setError('無法打包 ZIP，請逐張下載');
    } finally {
      setZipping(false);
    }
  }

  /** 換了設定，先前的結果就不能再當成新的。 */
  const changing = <T,>(change: (value: T) => void) => (value: T) => {
    change(value);
    restart();
  };
  const changeCrop = changing(setCrop);

  return (
    <>
      <Hero tool="gif-edit" mode={mode}>裁切、旋轉、剪短、變速、加文字、上字幕與打碼，或把 GIF 轉成 MP4、拆成一張張圖片。</Hero>
      <ModeSwitch label="輸出成" modes={MODES} value={mode} disabled={busy} onChange={changeMode} />
      {noVideo && <p role="alert" className="alert alert--error">這個瀏覽器無法輸出影片，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <FilePicker what="GIF" accept="image/gif,.gif" formats="GIF" limits="最大 32 MB" maxBytes={MAX_FILE_BYTES}
        disabled={busy} loading={!wasmReady} current={source?.file.name} onFiles={([file]) => void open(file!)} />

      {source && (
        <section className="panel gif-edit" aria-label="GIF 設定" aria-busy={busy}>
          <div className={`gif-compare ${player && !result ? 'gif-compare--pinned' : ''}`}>
            <figure>
              <div className="gif-stage" style={{
                aspectRatio: `${frame.width} / ${frame.height}`,
                width: `min(100%, ${Math.max(frame.width, 280)}px, calc(var(--gif-height) * ${frame.width / frame.height}))`,
              }}>
                {player ? <GifCanvas player={player} covered={redactions.length > 0} style={turnedStyle} /> : <img src={source.url} alt="原始 GIF" draggable={false} style={turnedStyle} />}
                {player && redactions.length > 0 && (
                  <VideoRedactPreview videoRedact={videoRedact} color={null} source={source.info} transform={{ ...turn, crop: null }} player={playerRef} editing={redactOpen && !busy} />
                )}
                {crop && <CropShade frame={frame} crop={crop} />}
                {player && mark && <VideoMarkPreview mark={mark} area={kept} frame={frame} player={playerRef} />}
                {player && subtitles && <SubtitlePreview subtitles={subtitles} area={kept} frame={frame} player={playerRef} />}
                {crop && !busy && <CropBox frame={frame} crop={crop} onChange={changeCrop} />}
              </div>
              {player && <GifSeek player={player} />}
              <figcaption>
                <strong>原始 {formatBytes(source.file.size)}</strong>
                <span>{describeGif(source.info)}</span>
              </figcaption>
            </figure>
            {result && (
              <figure>
                {result.format ? <video src={result.url} controls loop playsInline aria-label="完成的影片" /> : <img src={result.url} alt="完成的 GIF" />}
                <figcaption>
                  <strong>完成 {formatBytes(result.file.size)}</strong>
                  <span>{result.summary}</span>
                </figcaption>
              </figure>
            )}
          </div>

          {mode !== 'gif' && (
            <fieldset className="field-grid gif-edit__output" disabled={busy}>
              {mode === 'frames' ? (
                <label className="field">
                  <span className="field__label">圖片格式</span>
                  <select className="field__input" value={imageType} onChange={(event) => changing(setImageType)(event.currentTarget.value as GifImageType)}>
                    <option value="image/png">PNG（和 GIF 一模一樣）</option>
                    <option value="image/jpeg">JPEG（不能透明）</option>
                  </select>
                </label>
              ) : <>
                <label className="field">
                  <span className="field__label">重複播放</span>
                  <select className="field__input" value={times} onChange={(event) => changing(setTimes)(Number(event.currentTarget.value))}>
                    {PLAY_TIMES.map((count) => <option key={count} value={count}>{timesLabel(count)}</option>)}
                  </select>
                  <span className="field__hint">影片不會像 GIF 自己重播</span>
                </label>
                <label className="field">
                  <span className="field__label">影片格式</span>
                  <select className="field__input" value={formatId} onChange={(event) => changing(setFormatId)(event.currentTarget.value as VideoOutputFormatId)}>
                    {GIF_VIDEO_FORMATS.map(({ id, label }) => <option key={id} value={id} disabled={formats !== null && !formats.has(id)}>{label}</option>)}
                  </select>
                </label>
              </>}
              {source.info.transparent && (mode === 'video' || imageType === 'image/jpeg')
                && <ColorField id="gif-video-background" label="透明處的顏色" value={background} onChange={changing(setBackground)} />}
            </fieldset>
          )}

          <FoldStack part={part} others={{ crop: '裁切', turn: '旋轉', trim: '剪短', mark: '文字' }}>
            {[
              <Fold key="crop" title="裁切畫面" value={area ? `留下 ${area.width} × ${area.height}` : '不裁切'} changed={area !== null}>
                <CropChoices frame={frame} crop={crop} disabled={busy} onChange={changeCrop} />
                {crop && <p className="field__hint">拖曳原始 GIF 上的方框，選擇要留下的部分。</p>}
              </Fold>,
              <Fold key="turn" title="旋轉與翻轉" changed={isTurned(turn)} value={describeTurn(turn)}>
                <TurnFields value={{ turn, crop }} source={source.info} disabled={busy} onChange={changing((next: TurnedCrop) => {
                  setTurn(next.turn);
                  setCrop(next.crop);
                })} />
              </Fold>,
              <Fold key="trim" title="剪頭尾" changed={trim !== null} value={trim ? `留下第 ${trim.first + 1}–${trim.end} 格` : '全部保留'} onToggle={(opened) => { if (opened) void openPlayer(); }}>
                {player ? <GifTrimFields player={player} range={trim} disabled={busy} onChange={changing(setTrim)} /> : waiting}
              </Fold>,
              <Fold key="redact" title="打碼" changed={redactions.length > 0} value={videoRedact.summary} onToggle={(opened) => {
                setRedactOpen(opened);
                if (opened) void openPlayer();
              }}>
                {player ? <VideoRedactFields videoRedact={videoRedact} source={source.info} {...timeline}
                  readFrames={(from, to) => gifFrames(player.frames, source.info, from, to)} /> : waiting}
              </Fold>,
              <Fold key="mark" title="文字或商標" changed={mark !== null} value={videoMark.summary} onToggle={(opened) => { if (opened) void openPlayer(); }}>
                {player ? <VideoMarkFields videoMark={videoMark} {...timeline} /> : waiting}
              </Fold>,
              <Fold key="subtitles" title="字幕" changed={subtitles !== null} value={videoSubtitles.summary} onToggle={(opened) => { if (opened) void openPlayer(); }}>
                {player ? <SubtitleFields videoSubtitles={videoSubtitles} baseName={baseName} {...timeline} /> : waiting}
              </Fold>,
              mode !== 'frames' && (
                <Fold key="speed" title="播放速度與順序" value={describePlay(speed, order)} changed={speed !== 1 || order !== 'forward'}>
                  <fieldset className="field-grid" disabled={busy}>
                    <label className="field">
                      <span className="field__label">播放速度</span>
                      <select className="field__input" value={speed} onChange={(event) => changing(setSpeed)(Number(event.currentTarget.value))}>
                        {GIF_SPEEDS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span className="field__label">播放順序</span>
                      <select className="field__input" value={order} onChange={(event) => changing(setOrder)(event.currentTarget.value as PlayOrder)}>
                        {PLAY_ORDERS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                      </select>
                    </label>
                  </fieldset>
                </Fold>
              ),
            ]}
          </FoldStack>
        </section>
      )}

      {images.length > 0 && <GifImageList images={images} picked={picked} disabled={zipping} onPick={setPicked} />}

      {source ? (
        <ActionBar error={error} progress={progress} status={
          busy ? (progress === null ? '處理中…' : `處理中 ${progress}%`) : result ? `完成，${formatBytes(source.file.size)} → ${formatBytes(result.file.size)}`
            : zipping ? '正在打包 ZIP…' : images.length > 0 ? `完成 ${images.length} 張。${chosen.length ? `已選 ${chosen.length} 張，合計 ${formatBytes(chosenBytes)}` : '請勾選要下載的圖片'}`
            : videoMark.missing || (waitsForFrames ? playerError || `正在讀取每一格 ${reading}%` : '') || (unchanged ? FIRST_STEPS[part ?? ''] ?? '先選要怎麼改，例如裁切、剪頭尾或變速' : describeGif(source.info))
        }>
          <button type="button" className={`btn ${result || images.length > 0 ? 'btn--secondary' : 'btn--primary'}`}
            disabled={busy || zipping || unchanged || videoRedact.following !== null || waitsForFrames || !!videoMark.missing || !videoMark.ready || noVideo || (mode === 'video' && formats === null)} onClick={() => void build()}>
            {{ gif: '產生 GIF', video: '轉成影片', frames: '拆成圖片' }[mode]}
          </button>
          {busy && <button type="button" className="btn btn--secondary" onClick={restart}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(result.file)} />}
          {chosen.length > 0 && <ContinueButton disabled={zipping} onUse={(deliver) => deliver(...chosen)} />}
          {images.length > 0 && (
            <button type="button" className="btn btn--primary" disabled={zipping || chosen.length === 0} onClick={() => void downloadImages()}>
              {chosen.length < 2 ? '下載圖片' : `下載 ${chosen.length} 張（ZIP）`}
            </button>
          )}
          {result && <a className="btn btn--primary" href={result.url} download={result.file.name}>下載 {result.format ?? 'GIF'}</a>}
        </ActionBar>
      ) : busy ? <p role="status">正在讀取…</p> : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
