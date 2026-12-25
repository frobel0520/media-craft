import { useEffect, useRef, useState } from 'react';
import type { MovingSettings } from '../lib/moving-convert';
import type { MovingInfo, MovingKind } from '../lib/moving-image';
import { startMovingJob } from '../lib/moving-job';
import { ColorField } from './ColorField';
import { FilePicker } from './FilePicker';
import { Hero } from './Hero';
import { MediaBatchQueue } from './MediaBatchQueue';
import { ModeSwitch } from './ModeSwitch';
import { LazyThumbnail } from './SortableCards';
import { useEntry, usePresets } from './ToolPane';
import { BATCH_MAX_FILES, useMediaBatch, type BatchEntry } from './useMediaBatch';

/** 動圖很短，長度自己寫在說明裡，清單不必加總。 */
type Info = MovingInfo & { durationSec: 0 };

const MAX_FILE_BYTES = 32 * 1024 * 1024;
/** GIF 一格最多這麼多像素。 */
const GIF_MAX_PIXELS = 10_000_000;

const TARGETS: ReadonlyArray<{ id: MovingKind; title: string; desc: string }> = [
  { id: 'gif', title: 'GIF', desc: '到處都能播，每格最多 256 色' },
  { id: 'webp', title: 'WebP', desc: '檔案通常最小，新的瀏覽器都能播' },
  { id: 'png', title: 'APNG', desc: '顏色和半透明都不變，檔案較大' },
];
const nameOf = (kind: MovingKind) => TARGETS.find(({ id }) => id === kind)!.title;
const PLAYS = [{ value: null, label: '和原檔一樣' }, { value: 0, label: '一直重播' }, { value: 1, label: '只播一次' }] as const;

function describe({ kind, width, height, frames, durationMs }: Info): string {
  const size = `${width} × ${height}`;
  if (frames === 1) return `${kind === 'png' ? 'PNG' : nameOf(kind)} · ${size} · 不會動`;
  return `${nameOf(kind)} · ${size} · ${frames} 張影格 · ${Number((durationMs / 1000).toFixed(1)) || 0.1} 秒`;
}

/** 瀏覽器能不能自己存 WebP；Safari 不行，只能用內建的不失真壓縮。 */
async function canShrinkWebp(): Promise<boolean> {
  try {
    const canvas = new OffscreenCanvas(1, 1);
    canvas.getContext('2d');
    return (await canvas.convertToBlob({ type: 'image/webp' })).type === 'image/webp';
  } catch {
    return false;
  }
}

/** GIF、會動的 WebP 與 APNG 互相轉換，可以一次很多張。 */
export default function MovingConvert({ wasmReady, wasmUrl }: { wasmReady: boolean; wasmUrl: string }) {
  /** `target` 是 null 時看第一張：GIF 轉 WebP，其他轉 GIF。 */
  const [settings, setSettings] = useState<Omit<MovingSettings, 'target'> & { target: MovingKind | null }>({ target: null, quality: 'exact', plays: null, background: null });
  const [color, setColor] = useState('#ffffff');
  const [canShrink, setCanShrink] = useState(true);
  useEffect(() => { void canShrinkWebp().then(setCanShrink); }, []);
  const [firstKind, setFirstKind] = useState<MovingKind>('gif');
  const target = settings.target ?? (firstKind === 'gif' ? 'webp' : 'gif');
  const quality = canShrink ? settings.quality : 'exact';
  const { plays, background } = settings;
  const urls = useRef(new Map<Blob, string>());
  useEffect(() => () => {
    for (const url of urls.current.values()) URL.revokeObjectURL(url);
    urls.current.clear();
  }, []);

  const batch = useMediaBatch<Info>({
    settingsKey: JSON.stringify([target, target === 'webp' && quality, plays, target === 'gif' && background]), unit: '張', what: '動圖', zipName: 'media-craft-animations.zip',
    inspect: async (file) => {
      const { info } = await startMovingJob(wasmUrl, await file.arrayBuffer()).result;
      return { ...info, durationSec: 0 };
    },
    unreadable: '無法讀取，檔案可能損壞',
    problemOf: (_, { kind, width, height }) => {
      if (kind === target) return `已經是 ${nameOf(kind)}，不必轉換`;
      return target === 'gif' && width * height > GIF_MAX_PIXELS ? '畫面太大，GIF 放不下，請改選 WebP 或 APNG' : '';
    },
    process: async (file, _, job) => {
      const { result, cancel } = startMovingJob(wasmUrl, await file.arrayBuffer(), { target, quality, plays, background }, job.onProgress);
      job.registerAbort(cancel);
      const { buffer } = await result;
      const mimeType = `image/${target}`;
      const blob = new Blob([buffer!], { type: mimeType });
      return { blob, fileName: `${file.name.replace(/\.[^.]+$/, '') || 'image'}.${target}`, byteLength: blob.size, mimeType };
    },
  });
  const { busy, entries } = batch;
  useEffect(() => {
    const used = new Set<Blob | undefined>(entries.flatMap(({ file, result }) => [file, result?.blob]));
    for (const [blob, url] of urls.current) {
      if (used.has(blob)) continue;
      URL.revokeObjectURL(url);
      urls.current.delete(blob);
    }
  }, [entries]);
  const first = entries[0]?.info.kind;
  useEffect(() => { if (first) setFirstKind(first); }, [first]);

  function change(patch: Partial<typeof settings>) {
    setSettings((current) => ({ ...current, ...patch }));
    batch.clearMessages();
  }
  const preset = (kind: MovingKind) => (on: boolean) => change({ target: on ? kind : null });
  useEntry(busy, usePresets({ gif: preset('gif'), webp: preset('webp'), apng: preset('png') }, entries.length > 0));

  /** 完成後顯示的是做好的檔案，會動、透明的地方對不對一看就知道。 */
  function thumbnail({ file, result }: BatchEntry<Info>) {
    const shown = result?.blob ?? file;
    const url = urls.current.get(shown) ?? URL.createObjectURL(shown);
    urls.current.set(shown, url);
    return <LazyThumbnail key={url} name={file.name} load={async () => url} />;
  }
  const seeThrough = target === 'gif' && entries.some(({ info }) => info.transparent);

  return (
    <>
      <Hero tool="gif-convert">GIF、會動的 WebP 與 APNG 互相轉換，速度、重播次數和透明都會保留。可以一次轉很多張，檔案不會離開你的裝置。</Hero>
      <ModeSwitch label="轉成" modes={TARGETS} value={target} disabled={busy} onChange={(next) => change({ target: next })} />
      <FilePicker what="動圖" accept=".gif,.webp,.png,.apng,image/gif,image/webp,image/png,image/apng" formats="GIF、WebP、APNG" multiple
        limits={`每張最大 32 MB，最多 ${BATCH_MAX_FILES} 張`} maxBytes={MAX_FILE_BYTES} disabled={busy} loading={!wasmReady}
        current={entries.length ? `已加入 ${entries.length} 張動圖` : undefined} onFiles={(files) => void batch.addFiles(files)} />
      {entries.length > 0 && (
        <section className="panel controls" aria-label="套用到每一張的設定">
          <fieldset className="controls-grid batch-fields" disabled={busy}>
            {target === 'webp' && (
              <label className="field">
                <span className="field__label">畫質</span>
                <select className="field__input" value={quality} onChange={(event) => change({ quality: event.currentTarget.value as MovingSettings['quality'] })}>
                  <option value="exact">不失真（建議）</option>
                  <option value="small" disabled={!canShrink}>檔案較小（畫質略降）</option>
                </select>
                {!canShrink && <span className="field__hint">這個瀏覽器只能存成不失真的 WebP</span>}
              </label>
            )}
            <label className="field">
              <span className="field__label">重播</span>
              <select className="field__input" value={String(plays)} onChange={(event) => change({ plays: PLAYS.find(({ value }) => String(value) === event.currentTarget.value)!.value })}>
                {PLAYS.map(({ value, label }) => <option key={label} value={String(value)}>{label}</option>)}
              </select>
            </label>
            {seeThrough && (
              <label className="field">
                <span className="field__label">透明的地方</span>
                <select className="field__input" value={background === null ? 'keep' : 'fill'} onChange={(event) => change({ background: event.currentTarget.value === 'fill' ? color : null })}>
                  <option value="keep">保留透明</option>
                  <option value="fill">填上底色</option>
                </select>
                {background === null && <span className="field__hint">GIF 沒有半透明，柔和的邊緣會變得比較明顯</span>}
              </label>
            )}
            {seeThrough && background !== null && (
              <ColorField id="gif-convert-color" label="底色" value={color} onChange={(value) => {
                setColor(value);
                change({ background: value });
              }} />
            )}
          </fieldset>
        </section>
      )}
      <MediaBatchQueue<Info> batch={batch} notReady={!wasmReady} comparesSize thumbnail={thumbnail}
        describe={describe} />
    </>
  );
}
