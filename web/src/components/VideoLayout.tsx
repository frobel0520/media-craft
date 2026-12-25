import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { detectFastFormats, formatDuration, formatTimestamp, VIDEO_INPUT_ACCEPT, type VideoOutputFormatId } from '../lib/video-compress';
import {
  CORNERS, GAP_MAX, INSET_MAX, INSET_MIN, INSET_SHAPES, LAYOUT_ENDINGS, LAYOUT_MAX_FILES, LAYOUT_SIZES, layoutBitrates, layoutProblem, LAYOUTS, layoutSeconds,
  planLayout, type Corner, type InsetShape, type LayoutEnding, type LayoutOptions, type LayoutSize,
} from '../lib/video-layout-plan';
import { clipSeconds, MERGE_FORMATS, MERGE_MAX_OUTPUT_BYTES, MERGE_QUALITIES, type MergeQuality } from '../lib/video-merge-plan';
import type { VideoRunResult } from '../lib/video-runner';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { LayoutPreview, type PreviewClip } from './LayoutPreview';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import { LazyThumbnail, ListTools, SortableCards } from './SortableCards';
import { CurrentEntry } from './ToolPane';
import { TrimDialog } from './TrimDialog';
import { clipKey, useVideoClips, type VideoClip } from './useVideoClips';

type Entry = VideoClip & { label: string; /** 百分比。 */ volume: number };
type Sound = 'all' | 'none' | number;
type Options = LayoutOptions & { background: string; quality: MergeQuality; formatId: VideoOutputFormatId };

const LABEL_MAX = 20;
const VOLUME_MAX = 150;

/** 好幾部影片放在同一個畫面同時播放。 */
export default function VideoLayout() {
  const [options, setOptions] = useState<Options>({
    layout: 'columns', size: 'auto', fit: 'contain', gap: 0, corner: 'bottom-right', shape: 'rounded', insetPercent: 30, background: '#000000', quality: 'high', formatId: 'mp4-h264',
  });
  /** 沒有選過時依排法決定。 */
  const [chosenEnding, setEnding] = useState<LayoutEnding | null>(null);
  const [chosenSound, setSound] = useState<Sound | null>(null);
  const [formats, setFormats] = useState<ReadonlySet<VideoOutputFormatId> | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<VideoRunResult | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [trimming, setTrimming] = useState<number | null>(null);
  const run = useRef(0);
  const abort = useRef<(() => void) | null>(null);
  const { clips, reading, add, replace, trim, thumbnail, stopReading } = useVideoClips<Entry>({
    max: LAYOUT_MAX_FILES, complete: (clip) => ({ ...clip, label: '', volume: 100 }), onChange: outdate, onError: setError,
  });
  const busy = reading !== null || progress !== null;
  const resultUrl = result?.url;

  useEffect(() => {
    void detectFastFormats().then((supported) => {
      setFormats(supported);
      const usable = MERGE_FORMATS.find(({ id }) => supported.has(id));
      if (usable) setOptions((current) => (supported.has(current.formatId) ? current : { ...current, formatId: usable.id }));
    });
  }, []);
  useEffect(() => () => {
    run.current++;
    abort.current?.();
  }, []);
  useEffect(() => () => {
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [resultUrl]);

  // 從首頁選了排法時直接切過去。
  const entry = useContext(CurrentEntry);
  const [handled, setHandled] = useState<typeof entry>();
  if (entry && entry !== handled && !busy) {
    setHandled(entry);
    const layout = LAYOUTS.find(({ id }) => id === entry.part)?.id;
    if (layout && layout !== options.layout) change({ layout });
  }

  function outdate(note = '') {
    setResult(null);
    setError('');
    setMessage(note);
  }

  function change(patch: Partial<Options>) {
    setOptions((current) => ({ ...current, ...patch }));
    outdate();
  }

  const { layout } = options;
  const isInset = layout === 'inset';
  const ending = chosenEnding ?? (isInset ? 'first' : 'longest');
  const sound = chosenSound !== null && (typeof chosenSound === 'string' || clips.some(({ id }) => id === chosenSound))
    ? chosenSound : isInset ? 'all' : clips[0]?.id ?? 'all';
  const unsupported = formats !== null && !MERGE_FORMATS.some(({ id }) => formats.has(id));
  const problem = layoutProblem(layout, clips.length);
  const plan = useMemo(() => (clips.length ? planLayout(clips.map(({ info }) => info), options) : null), [clips, options]);
  const seconds = clips.length ? layoutSeconds(clips.map(clipSeconds), ending) : 0;
  const volumeOf = ({ id, volume }: Entry) => (sound === 'all' ? volume / 100 : sound === id ? 1 : 0);
  const shown: PreviewClip[] = clips.map((clip) => ({
    id: clip.id, file: clip.file, startSec: clip.trim?.startSec ?? 0, seconds: clipSeconds(clip), label: clip.label.trim(), volume: volumeOf(clip),
  }));
  const rates = plan && layoutBitrates(plan, 30, clips.map(({ file, info }) => ({ bytes: file.size, durationSec: info.durationSec })), options.quality);
  const estimated = rates ? ((rates.videoBitsPerSecond + rates.audioBitsPerSecond) * seconds) / 8 : 0;
  const tooLarge = estimated > MERGE_MAX_OUTPUT_BYTES;
  /** 格子和影片的比例可能不同。 */
  const mayDiffer = options.size !== 'auto' || layout === 'grid';
  const hasBackground = (mayDiffer && options.fit === 'contain') || (!isInset && options.gap > 0) || (layout === 'grid' && clips.length === 3);

  async function build() {
    const current = ++run.current;
    outdate();
    setProgress(0);
    try {
      const { layoutVideos } = await import('../lib/video-layout');
      if (run.current !== current) return;
      const made = await layoutVideos({
        clips: clips.map((clip) => ({ file: clip.file, trim: clip.trim, label: clip.label.trim(), volume: volumeOf(clip) })),
        plan: plan!, background: options.background, ending, hidesEnded: isInset, formatId: options.formatId, quality: options.quality,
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
    stopReading();
    setProgress(null);
    setMessage('已取消');
  }

  const trimmingClip = clips.find(({ id }) => id === trimming);
  const heard = sound === 'all' ? '全部一起播' : sound === 'none' ? '不要聲音' : `只用第 ${clips.findIndex(({ id }) => id === sound) + 1} 部`;
  const summary = `${clips.length} 部影片，輸出 ${formatDuration(seconds)}`;
  const edit = (id: number, patch: Partial<Entry>) => replace(clips.map((clip) => (clip.id === id ? { ...clip, ...patch } : clip)));
  return (
    <>
      <Hero tool="video-layout" mode={layout === 'inset' ? layout : 'columns'}>兩到四部影片放在同一個畫面同時播放：左右或上下對照、排成格子，或把小畫面放在角落。</Hero>
      {unsupported && <p role="alert" className="alert alert--error">這個瀏覽器無法製作影片，請更新瀏覽器，或改用電腦版的 Chrome 或 Edge。</p>}
      <ModeSwitch label="排法" modes={LAYOUTS} value={layout} disabled={busy} onChange={(next) => change({ layout: next })} />
      <FilePicker what="影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV、MTS 等瀏覽器能播放的影片" multiple
        limits={`最多 ${LAYOUT_MAX_FILES} 部`} disabled={busy || unsupported}
        current={clips.length ? `已加入 ${clips.length} 部影片` : undefined} onFiles={(files) => void add(files)} />
      <section className="panel slideshow" aria-label="影片設定" aria-busy={busy} hidden={!clips.length}>
        {plan && <>
          {result ? (
            <figure className="merge-result">
              <video controls playsInline preload="metadata" src={result.url} aria-label="完成的影片" />
              <figcaption className="muted">{result.outputWidth} × {result.outputHeight} · {formatDuration(seconds)} · {formatBytes(result.byteLength)}</figcaption>
            </figure>
          ) : <LayoutPreview clips={shown} plan={plan} background={options.background} seconds={seconds} hidesEnded={isInset} disabled={busy} />}
          {isInset && (
            <fieldset className="field-grid field-grid--pair" disabled={busy}>
              <Choice label="小畫面的位置" value={options.corner} items={CORNERS} onChange={(corner) => change({ corner: corner as Corner })} />
              <Choice label="小畫面的形狀" value={options.shape} items={INSET_SHAPES} onChange={(shape) => change({ shape: shape as InsetShape })} />
              <label className="field field--wide">
                <span className="field__label">小畫面的大小：{options.insetPercent}%</span>
                <input type="range" min={INSET_MIN} max={INSET_MAX} value={options.insetPercent} onChange={({ target }) => change({ insetPercent: target.valueAsNumber })} />
              </label>
            </fieldset>
          )}
          {mayDiffer && (
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">比例不同的影片</span>
                <select className="field__input" value={options.fit} onChange={(event) => change({ fit: event.currentTarget.value as Options['fit'] })}>
                  <option value="contain">完整放入，周圍留邊</option>
                  <option value="cover">填滿，裁掉超出的部分</option>
                </select>
              </label>
            </fieldset>
          )}
          <Fold title="聲音與長度" value={`${heard} · ${LAYOUT_ENDINGS.find(({ id }) => id === ending)!.label}`}>
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">聲音</span>
                <select className="field__input" value={String(sound)} onChange={({ currentTarget: { value } }) => {
                  setSound(value === 'all' || value === 'none' ? value : Number(value));
                  outdate();
                }}>
                  <option value="all">全部一起播</option>
                  {clips.map(({ id, info }, index) => <option key={id} value={id} disabled={!info.audioDecodable}>只用第 {index + 1} 部{info.audioDecodable ? '' : '（沒有聲音）'}</option>)}
                  <option value="none">不要聲音</option>
                </select>
              </label>
              <Choice label="播到" value={ending} items={LAYOUT_ENDINGS} onChange={(next) => {
                setEnding(next as LayoutEnding);
                outdate();
              }} hint={ending === 'shortest' ? undefined : isInset ? '小畫面播完會收起來' : '先播完的停在最後一格'} />
            </fieldset>
          </Fold>
          {(!isInset || hasBackground) && (
            <Fold title={isInset ? '底色' : '間距與底色'} value={[!isInset && `${options.gap} px`, hasBackground && options.background].filter(Boolean).join(' · ')}>
              <fieldset className="field-grid" disabled={busy}>
                {!isInset && <NumberField id="layout-gap" label="間距（px）" value={options.gap} min={0} max={GAP_MAX} disabled={busy} onChange={(gap) => change({ gap })} />}
                {hasBackground && <ColorField id="layout-color" label="底色" value={options.background} disabled={busy} onChange={(background) => change({ background })} />}
              </fieldset>
            </Fold>
          )}
          <Fold title="輸出格式與畫質" value={`${MERGE_FORMATS.find(({ id }) => id === options.formatId)?.shortLabel} · ${MERGE_QUALITIES.find(({ id }) => id === options.quality)!.label.replace(/（.*/, '')} · ${plan.width} × ${plan.height}`}>
            <fieldset className="field-grid" disabled={busy}>
              <label className="field">
                <span className="field__label">影片尺寸</span>
                <select className="field__input" value={options.size} onChange={(event) => change({ size: event.currentTarget.value as LayoutSize })}>
                  {LAYOUT_SIZES.map(({ id, label }) => {
                    const auto = id === 'auto' && planLayout(clips.map(({ info }) => info), { ...options, size: 'auto' });
                    return <option key={id} value={id}>{auto ? `${label}（${auto.width} × ${auto.height}）` : label}</option>;
                  })}
                </select>
              </label>
              <Choice label="畫質" value={options.quality} items={MERGE_QUALITIES} hint={`預估約 ${formatBytes(estimated)}`} onChange={(quality) => change({ quality: quality as MergeQuality })} />
              <label className="field">
                <span className="field__label">輸出格式</span>
                <select className="field__input" value={options.formatId} onChange={(event) => change({ formatId: event.currentTarget.value as VideoOutputFormatId })}>
                  {MERGE_FORMATS.map(({ id, label }) => <option key={id} value={id} disabled={formats !== null && !formats.has(id)}>{label}</option>)}
                </select>
              </label>
            </fieldset>
          </Fold>
          <ListTools count={summary} disabled={busy} onClear={() => replace([])} />
          <SortableCards items={clips} label="影片順序" unit="部" disabled={busy} nameOf={({ file }) => file.name} onChange={replace}
            renderThumbnail={(clip) => <LazyThumbnail key={clipKey(clip)} name={clip.file.name} load={(isWanted) => thumbnail(clip, isWanted)} />}
            renderActions={(clip, position) => (
              <button type="button" className="btn btn--secondary" disabled={busy} aria-label={`剪第 ${position} 部的頭尾`} onClick={() => setTrimming(clip.id)}>剪頭尾</button>
            )}
            renderDetails={(clip, position) => (
              <>
                <p className="pdf-page__name" title={clip.file.name}>
                  <span>{clip.file.name}</span>
                  <span>{formatDuration(clipSeconds(clip))}</span>
                </p>
                {clip.trim && <p className="merge-meta"><span>{formatTimestamp(clip.trim.startSec)} – {formatTimestamp(clip.trim.endSec)}</span></p>}
                <div className="sticker-fields">
                  <input className="field__input" value={clip.label} maxLength={LABEL_MAX} disabled={busy} placeholder="加文字，例如：前"
                    aria-label={`第 ${position} 部的文字`} onChange={(event) => edit(clip.id, { label: event.currentTarget.value })} />
                  {sound === 'all' && clip.info.audioDecodable && (
                    <label className="layout-volume">
                      <span>音量 {clip.volume}%</span>
                      <input type="range" min={0} max={VOLUME_MAX} step={5} value={clip.volume} disabled={busy} aria-label={`第 ${position} 部的音量`}
                        onChange={({ target }) => edit(clip.id, { volume: target.valueAsNumber })} />
                    </label>
                  )}
                </div>
              </>
            )} />
        </>}
      </section>
      {clips.length > 0 || reading ? (
        <ActionBar error={error || (tooLarge ? `預估 ${formatBytes(estimated)}，超過 ${formatBytes(MERGE_MAX_OUTPUT_BYTES)} 的上限。請降低畫質、選較小的尺寸，或剪短影片。` : '')} progress={progress}
          status={reading ? `正在讀取 ${reading.done + 1}／${reading.total} 部…`
            : progress !== null ? `處理中 ${progress}%`
              : result ? `完成，${formatBytes(result.byteLength)}` : message || problem || summary}>
          {clips.length > 0 && (
            <button type="button" className={`btn ${result ? 'btn--secondary' : 'btn--primary'}`}
              disabled={busy || problem !== '' || formats === null || unsupported || tooLarge} onClick={() => void build()}>產生影片</button>
          )}
          {busy && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {result && <ContinueButton onUse={(deliver) => deliver(new File([result.blob], result.fileName, { type: result.blob.type }))} />}
          {result && <a className="btn btn--primary" href={result.url} download={result.fileName}>下載 {result.mimeType === 'video/mp4' ? 'MP4' : 'WebM'}</a>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error merge-errors">{error}</p>}
      {trimmingClip && (
        <TrimDialog file={trimmingClip.file} durationSec={trimmingClip.info.durationSec} trim={trimmingClip.trim} onClose={() => setTrimming(null)}
          onApply={(range) => {
            setTrimming(null);
            trim(trimmingClip.id, range);
          }} />
      )}
    </>
  );
}

function Choice({ label, value, items, hint, onChange }: {
  label: string; value: string; items: ReadonlyArray<{ id: string; label: string }>; hint?: string; onChange: (id: string) => void;
}) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      <select className="field__input" value={value} onChange={(event) => onChange(event.currentTarget.value)}>
        {items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      {hint && <span className="field__hint">{hint}</span>}
    </label>
  );
}
