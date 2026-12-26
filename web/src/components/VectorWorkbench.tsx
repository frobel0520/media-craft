import { useEffect, useRef, useState } from 'react';
import { PHOTO_ACCEPT, PHOTO_FORMATS } from '../lib/file-accept';
import { formatBytes } from '../lib/format';
import { PHOTO_LIMITS, PHOTO_MAX_BYTES } from '../lib/photo-limits';
import { saveFile } from '../lib/save-file';
import { VECTOR_DEFAULTS, vectorOptions, type VectorKind, type VectorSettings } from '../lib/vectorize';
import { currentWasmUrl } from '../lib/wasm-url';
import type { VectorRequest, VectorResponse } from '../workers/vector.worker';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { VectorPreview } from './VectorPreview';

const KINDS: ReadonlyArray<{ id: VectorKind; label: string }> = [
  { id: 'logo', label: '商標、圖示與插圖' }, { id: 'mono', label: '黑白線稿與簽名' }, { id: 'photo', label: '照片' },
];
const COLORS = [4, 8, 16, 30];
const BACKDROPS: ReadonlyArray<{ id: VectorSettings['backdrop']; label: string }> = [
  { id: 'keep', label: '保留' }, { id: 'outside', label: '外圍變透明' }, { id: 'all', label: '同色的全部變透明' },
];
/** 超過這個大小，很多軟體打開會很慢。 */
const HEAVY = 1024 * 1024;
const BROKEN = '記憶體不足，請重新整理頁面，或換小一點的圖片';

type Source = { file: File; url: string };
type Result = { file: File; url: string; colors: number };

/** 把圖片描成 SVG 向量圖。 */
export default function VectorWorkbench() {
  const [source, setSource] = useState<Source | null>(null);
  const [kind, setKind] = useState<VectorKind | null>(null);
  /** 每一種類型各自記住調整過的設定。 */
  const [all, setAll] = useState(VECTOR_DEFAULTS);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const worker = useRef<Worker | null>(null);
  /** 正在描的時候又改了設定，描完再用最後的設定描一次。 */
  const working = useRef(false);
  const waiting = useRef<VectorRequest | null>(null);
  const urls = useRef<{ source?: string; result?: string }>({});
  const settings = all[kind ?? 'logo'];

  function release(which: 'source' | 'result') {
    if (urls.current[which]) URL.revokeObjectURL(urls.current[which]);
    delete urls.current[which];
  }
  function stop() {
    worker.current?.terminate();
    worker.current = null;
    working.current = false;
    waiting.current = null;
  }
  useEffect(() => () => {
    stop();
    release('source');
    release('result');
  }, []);

  /** 沒有做出來時，不能留著上一次設定的結果讓人下載。 */
  function fail(message: string) {
    release('result');
    setResult(null);
    setBusy(false);
    setError(message);
  }

  function trace(nextKind: VectorKind, next: VectorSettings) {
    const request: VectorRequest = { trace: vectorOptions(nextKind, next) };
    setBusy(true);
    setError('');
    if (working.current) {
      waiting.current = request;
      return;
    }
    working.current = true;
    worker.current?.postMessage(request);
  }

  function open(file: File) {
    stop();
    release('source');
    release('result');
    const url = urls.current.source = URL.createObjectURL(file);
    setSource({ file, url });
    setKind(null);
    setResult(null);
    setError('');
    setBusy(true);
    const reader = worker.current = new Worker(new URL('../workers/vector.worker.ts', import.meta.url), { type: 'module' });
    reader.onmessage = ({ data }: MessageEvent<VectorResponse>) => {
      working.current = false;
      if ('opened' in data) {
        const first = data.opened.kind;
        setKind(first);
        trace(first, all[first]);
        return;
      }
      if (waiting.current) {
        working.current = true;
        reader.postMessage(waiting.current);
        waiting.current = null;
        return;
      }
      if ('error' in data) {
        fail(data.error);
        return;
      }
      const { svg, colors } = data.vector;
      if (!colors.length) {
        fail('這樣設定後，畫面上什麼都不剩了。請留著底色，或換一種圖片類型');
        return;
      }
      setBusy(false);
      const made = new File([svg], `${file.name.replace(/\.[^.]+$/, '') || 'image'}.svg`, { type: 'image/svg+xml' });
      release('result');
      urls.current.result = URL.createObjectURL(made);
      setResult({ file: made, url: urls.current.result, colors: colors.length });
    };
    reader.onerror = () => {
      stop();
      setKind(null);
      fail(BROKEN);
    };
    const request: VectorRequest = { open: file, wasmUrl: currentWasmUrl() };
    reader.postMessage(request);
  }

  function change(part: Partial<VectorSettings>) {
    if (!kind) return;
    const next = { ...settings, ...part };
    setAll({ ...all, [kind]: next });
    trace(kind, next);
  }
  function changeKind(next: VectorKind) {
    setKind(next);
    trace(next, all[next]);
  }

  const { colors, threshold, detail, smooth, backdrop } = settings;
  const plain = VECTOR_DEFAULTS[kind ?? 'logo'];
  const status = !kind ? '正在開啟圖片…' : busy ? '正在描圖…' : result ? `${result.colors} 種顏色 · ${formatBytes(result.file.size)}` : '';
  return (
    <>
      <Hero tool="vector">把商標、圖示或線稿描成 SVG 向量圖，放到多大都不會模糊。</Hero>
      <FilePicker what="圖片" accept={PHOTO_ACCEPT} formats={PHOTO_FORMATS} limits={PHOTO_LIMITS} maxBytes={PHOTO_MAX_BYTES}
        current={source?.file.name} onFiles={([file]) => open(file!)} />
      {source && kind && (
        <section className="panel image-color vector-panel" aria-label="轉成 SVG" aria-busy={busy}>
          <div className="image-color__fields">
            <label className="field">
              <span className="field__label">圖片類型</span>
              <select className="field__input" value={kind} onChange={(event) => changeKind(event.currentTarget.value as VectorKind)}>
                {KINDS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            {kind === 'mono' ? (
              <>
                <label className="checkbox-row">
                  <input type="checkbox" checked={threshold === null} onChange={(event) => change({ threshold: event.currentTarget.checked ? null : 128 })} />
                  <span>自動分出黑與白</span>
                </label>
                {threshold !== null && (
                  <label className="field">
                    <span className="field__label">多深才算黑：{Math.round(threshold / 2.55)}%</span>
                    <input type="range" min={5} max={250} step={5} value={threshold} onChange={(event) => change({ threshold: event.currentTarget.valueAsNumber })} />
                    <span className="field__hint">線條斷掉就往右調，髒點太多就往左調。</span>
                  </label>
                )}
                <label className="checkbox-row">
                  <input type="checkbox" checked={backdrop === 'all'} onChange={(event) => change({ backdrop: event.currentTarget.checked ? 'all' : 'keep' })} />
                  <span>白色變成透明</span>
                </label>
              </>
            ) : (
              <>
                <label className="field">
                  <span className="field__label">顏色數量</span>
                  <select className="field__input" value={colors} onChange={(event) => change({ colors: Number(event.currentTarget.value) })}>
                    {COLORS.map((count) => <option key={count} value={count}>最多 {count} 種</option>)}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">底色</span>
                  <select className="field__input" value={backdrop} onChange={(event) => change({ backdrop: event.currentTarget.value as VectorSettings['backdrop'] })}>
                    {BACKDROPS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </label>
              </>
            )}
            <Fold title="其他調整" value={detail !== plain.detail || smooth !== plain.smooth ? '已改' : '細節、平滑'}>
              <label className="field">
                <span className="field__label">細節：{detail}</span>
                <input type="range" min={0} max={100} step={5} value={detail} onChange={(event) => change({ detail: event.currentTarget.valueAsNumber })} />
                <span className="field__hint">調低會去掉小斑點，檔案也比較小。</span>
              </label>
              <label className="field">
                <span className="field__label">線條平滑：{smooth}</span>
                <input type="range" min={0} max={100} step={5} value={smooth} onChange={(event) => change({ smooth: event.currentTarget.valueAsNumber })} />
              </label>
            </Fold>
          </div>
          <div className="image-color__preview"><VectorPreview original={source.url} vector={result?.url ?? null} /></div>
        </section>
      )}
      {kind === 'photo' && <p className="alert alert--note">照片會變成一塊一塊的顏色，像剪紙或海報。要保留細節，請留著原本的照片。</p>}
      {result && result.file.size > HEAVY && <p className="alert alert--note">這個 SVG 比較大，有些軟體會開得很慢。把顏色數量或「其他調整」裡的「細節」調低，就會變小。</p>}
      {source && (
        <ActionBar error={error} status={error ? '' : status}>
          {result && <ContinueButton disabled={busy} onUse={(deliver) => deliver(result.file)} />}
          {kind && <button type="button" className="btn btn--primary" disabled={busy || !result} onClick={() => saveFile(result!.file)}>下載 SVG</button>}
        </ActionBar>
      )}
    </>
  );
}
