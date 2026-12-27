import { useEffect, useMemo, useState } from 'react';
import type { Size } from '../lib/crop-box';
import { errorMessage } from '../lib/error-message';
import { formatTimestamp } from '../lib/video-compress';
import type { ClipTrim } from '../lib/video-merge-plan';
import { DetailCompare } from './DetailCompare';

/** 停手這麼久才開始算。 */
const PAUSE_MS = 250;
/** 平均每個顏色改變不到這麼多，就是本來就很乾淨。 */
const FAINT = 0.8;

interface VideoNoisePreviewProps {
  file: File;
  /** 會處理哪一段。 */
  range: ClipTrim;
  /** 輸出的大小。 */
  size: Size;
  strength: number;
  disabled: boolean;
}

const painter = (image: ImageData | null) => image && ((context: CanvasRenderingContext2D, area: { x: number; y: number }) => context.putImageData(image, -area.x, -area.y));

function changeOf(before: ImageData, after: ImageData): number {
  let total = 0;
  // 隔幾個點看一次就夠準。
  for (let at = 0; at < before.data.length; at += 28) total += Math.abs(before.data[at + 1]! - after.data[at + 1]!);
  return total / (before.data.length / 28);
}

/** 挑一個時間，比較去雜訊前後的那一格。 */
export function VideoNoisePreview({ file, range, size, strength, disabled }: VideoNoisePreviewProps) {
  const { startSec, endSec } = range;
  const { width, height } = size;
  // 開頭常是全黑，所以先看稍後一點的畫面。
  const [wanted, setWanted] = useState(startSec + Math.min(1, (endSec - startSec) / 10));
  const at = Math.min(Math.max(wanted, startSec), endSec);
  const [frames, setFrames] = useState<readonly ImageData[] | null>(null);
  const [cleaned, setCleaned] = useState<{ image: ImageData; from: readonly ImageData[]; strength: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (disabled) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const { framesNear } = await import('../lib/video-noise');
        const near = await framesNear(file, at, { width, height }, controller.signal);
        if (!controller.signal.aborted) {
          setError('');
          setFrames(near);
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(errorMessage(failure, '讀不到這一刻的畫面，請換一個時間'));
      }
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [file, at, width, height, disabled]);

  useEffect(() => {
    if (!frames || disabled) return;
    const controller = new AbortController();
    void import('../lib/video-noise').then(({ cleanLast }) => cleanLast(frames, strength, controller.signal)).then((image) => {
      if (image && !controller.signal.aborted) setCleaned({ image, from: frames, strength });
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setError(errorMessage(failure, '無法預覽，仍然可以產生影片'));
    });
    return () => controller.abort();
  }, [frames, strength, disabled]);

  const shown = frames?.at(-1) ?? null;
  // 換了時間還沒算好時，兩邊都先留著舊的，才不會拿不同時間的畫面來比。第一次還沒算好時，兩邊都是原本的。
  const [original, result] = cleaned ? [cleaned.from.at(-1)!, cleaned.image] : [shown, shown];
  const before = useMemo(() => painter(original), [original]);
  const after = useMemo(() => painter(result), [result]);
  const waiting = !disabled && !error && (!cleaned || cleaned.from !== frames || cleaned.strength !== strength);
  const isClean = useMemo(() => !!original && !!result && changeOf(original, result) < FAINT, [original, result]);

  return (
    <div className="slide-preview" aria-busy={waiting}>
      <DetailCompare full={original} before={before} after={after} beforeLabel="原本" afterLabel="去雜訊後" afterName="去雜訊後的畫面" />
      <label className="video-seek">
        <span className="field__label">看哪一刻</span>
        <input type="range" min={startSec} max={endSec} step={0.05} value={at} disabled={disabled} aria-valuetext={formatTimestamp(at)}
          onChange={(event) => setWanted(Number(event.currentTarget.value))} />
        <span className="muted">{formatTimestamp(at)}</span>
      </label>
      <p className="field__hint" role="status">
        {error || (waiting ? '正在處理這一刻的畫面…' : isClean ? '這部影片的雜訊很少，處理前後差不多。' : '產生的影片就是右邊的樣子。')}
      </p>
    </div>
  );
}
