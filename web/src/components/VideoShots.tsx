import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../lib/error-message';
import { formatBytes } from '../lib/format';
import { saveFile } from '../lib/save-file';
import { computeOutputDimensions, formatDuration, formatTimestamp, VIDEO_INPUT_ACCEPT } from '../lib/video-compress';
import type { ClipTrim } from '../lib/video-merge-plan';
import { codecProblem, type VideoInfo } from '../lib/video-problem';
import type { Shot } from '../lib/video-shots';
import {
  autoColumns, clock, defaultStep, PACES, planSheet, SHEET_COLUMNS, shotCount, SHOTS_MAX, shotTimes, type Pace, type ShotType,
} from '../lib/video-shots-plan';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ColorField } from './ColorField';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Fold } from './Fold';
import { Hero } from './Hero';
import { ImagePickList } from './ImagePickList';
import { ModeSwitch } from './ModeSwitch';
import { NumberField } from './NumberField';
import { TrimDialog } from './TrimDialog';

const WIDTHS = [0, 1920, 1280, 854, 640];
const SAVE_AS = [
  { id: 'each', title: '一張一個檔案', desc: '多張打包成 ZIP' },
  { id: 'sheet', title: '拼成一張總覽', desc: '縮小排在一起，附上時間' },
] as const;
type SaveAs = (typeof SAVE_AS)[number]['id'];

interface Clip {
  id: number;
  file: File;
  info: VideoInfo;
  trim: ClipTrim | null;
}

/** 影片每隔幾秒截一張，各自存檔或拼成一張總覽。 */
export default function VideoShots() {
  const [clip, setClip] = useState<Clip | null>(null);
  const [pace, setPace] = useState<Pace>('every');
  const [step, setStep] = useState(5);
  const [count, setCount] = useState(12);
  const [skipSame, setSkipSame] = useState(false);
  const [maxWidth, setMaxWidth] = useState(0);
  const [type, setType] = useState<ShotType>('image/jpeg');
  const [saveAs, setSaveAs] = useState<SaveAs>('each');
  const [columns, setColumns] = useState<number | null>(null);
  const [showTime, setShowTime] = useState(true);
  const [background, setBackground] = useState('#ffffff');
  const [shots, setShots] = useState<readonly Shot[]>([]);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [task, setTask] = useState<'read' | 'shoot' | 'save' | null>(null);
  const [done, setDone] = useState(0);
  const [drawn, setDrawn] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [trimming, setTrimming] = useState(false);
  const run = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const sheet = useRef<HTMLCanvasElement>(null);
  const busy = task !== null;

  useEffect(() => () => {
    run.current++;
    abort.current?.abort();
  }, []);

  function outdate(note = '') {
    setShots([]);
    setError('');
    setMessage(note);
  }
  /** 改了要重新截圖的設定。 */
  function pick<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      outdate();
    };
  }
  /** 做一件可以取消的事；`isCurrent` 是 false 時結果已經用不到了。 */
  async function work(name: NonNullable<typeof task>, fallback: string, action: (isCurrent: () => boolean) => Promise<void>) {
    const current = ++run.current;
    const isCurrent = () => run.current === current;
    setError('');
    setTask(name);
    setDone(0);
    try {
      await action(isCurrent);
    } catch (failure) {
      if (isCurrent()) setError(errorMessage(failure, fallback));
    } finally {
      if (isCurrent()) setTask(null);
    }
  }

  const open = (file: File) => work('read', '讀不到這個檔案', async (isCurrent) => {
    outdate();
    const info = await import('../lib/video-fast').then(({ inspectVideo }) => inspectVideo(file)).catch(() => null);
    if (!isCurrent()) return;
    if (!info) throw new Error(`${file.name}：這個瀏覽器讀不到這部影片，可能是不支援的格式（例如 AVI），或檔案已經損毀。`);
    if (info.codec === undefined) throw new Error(`${file.name}：這個檔案沒有影像。`);
    if (!info.decodable) throw new Error(`${file.name}：${codecProblem(info.codec, '不能截圖')}`);
    setClip({ id: run.current, file, info, trim: null });
    setStep(defaultStep(info.durationSec));
  });

  const range = clip && (clip.trim ?? { startSec: 0, endSec: clip.info.durationSec });
  const amount = pace === 'every' ? step : count;
  const wanted = range ? shotCount(range, pace, amount) : 0;
  const size = clip && computeOutputDimensions(clip.info.width, clip.info.height, maxWidth, 0);
  const baseName = clip?.file.name.replace(/\.[^.]+$/, '') || 'video';

  const shoot = () => work('shoot', '無法截圖，請重試，或改選較小的尺寸', async (isCurrent) => {
    if (!clip || !range || !size) return;
    outdate();
    const { signal } = (abort.current = new AbortController());
    const { takeShots } = await import('../lib/video-shots');
    if (!isCurrent()) return;
    const made = await takeShots({
      file: clip.file, baseName, times: shotTimes(range, pace, amount), size, type, skipSame, onProgress: (next) => { if (isCurrent()) setDone(next); },
    }, signal);
    if (!isCurrent()) return;
    setShots(made);
    setPicked(new Set(made.keys()));
  });

  function cancel() {
    run.current++;
    abort.current?.abort();
    setTask(null);
    setMessage('已取消');
  }

  const images = useMemo(() => shots.map(({ file, sec }) => ({ file, note: clock(sec) })), [shots]);
  const chosen = useMemo(() => shots.filter((_, index) => picked.has(index)), [shots, picked]);
  const plan = useMemo(() => (size && chosen.length ? planSheet(chosen.length, size, columns) : null), [size?.width, size?.height, chosen.length, columns]); // eslint-disable-line react-hooks/exhaustive-deps

  // 總覽直接畫在畫面上，看到的就是要下載的。
  useEffect(() => {
    setDrawn(false);
    if (saveAs !== 'sheet' || !plan || !sheet.current) return;
    const canvas = sheet.current;
    const drawing = new AbortController();
    void import('../lib/video-shots').then(({ drawSheet }) => drawSheet(canvas, chosen, plan, { background, showTime }, drawing.signal))
      .then(() => { if (!drawing.signal.aborted) setDrawn(true); })
      .catch(() => { if (!drawing.signal.aborted) setError('無法排出總覽圖，請少選幾張'); });
    return () => drawing.abort();
  }, [saveAs, plan, chosen, background, showTime]);

  async function sheetFile(): Promise<File> {
    const blob = await new Promise<Blob | null>((resolve) => sheet.current!.toBlob(resolve, type, 0.92));
    if (!blob) throw new Error('無法產生總覽圖，請少選幾張');
    return new File([blob], `${baseName}-overview.${type === 'image/png' ? 'png' : 'jpg'}`, { type: blob.type });
  }
  const download = () => work('save', '無法打包 ZIP，請逐張下載', async (isCurrent) => {
    if (saveAs === 'sheet' || chosen.length === 1) {
      saveFile(saveAs === 'sheet' ? await sheetFile() : chosen[0]!.file);
      return;
    }
    const zip = await zipBlobs(chosen.map(({ file }) => ({ name: file.name, blob: file })));
    if (isCurrent()) saveFile(new File([zip], `${baseName}-shots.zip`, { type: zip.type }));
  });

  const format = type === 'image/png' ? 'PNG' : 'JPEG';
  const tooMany = wanted > SHOTS_MAX;
  const bytes = chosen.reduce((sum, { file }) => sum + file.size, 0);
  const skipped = wanted - shots.length;
  const status = task === 'read' ? '正在讀取影片…'
    : task === 'shoot' ? `截圖中 ${done}／${wanted}`
      : task === 'save' ? '正在準備檔案…'
        : !shots.length ? message || (tooMany ? '' : `會截 ${wanted} 張`)
          : `截了 ${shots.length} 張${skipped > 0 ? `，跳過 ${skipped} 張` : ''}。${!chosen.length ? '請勾選要留下的'
            : saveAs === 'each' ? `已選 ${chosen.length} 張，合計 ${formatBytes(bytes)}` : drawn ? `總覽 ${plan!.width} × ${plan!.height}` : '正在排總覽…'}`;

  return (
    <>
      <Hero tool="video-shots">整部影片每隔幾秒截一張，存成圖片或拼成一張總覽。錄下來的簡報可以跳過重複的畫面。</Hero>
      <FilePicker what="影片" accept={VIDEO_INPUT_ACCEPT} formats="MP4、MOV、WebM、MKV、MTS 等瀏覽器能播放的影片" limits={`一次最多 ${SHOTS_MAX} 張`}
        disabled={busy} current={clip ? `${clip.file.name}（${formatDuration(clip.info.durationSec)}）` : undefined} onFiles={([file]) => void open(file!)} />
      <section className="panel slideshow" aria-label="截圖設定" aria-busy={busy} hidden={!clip}>
        {clip && size && <>
          <ModeSwitch label="怎麼截" modes={PACES} value={pace} disabled={busy} onChange={pick(setPace)} />
          <div className="controls-grid">
            {pace === 'every'
              ? <NumberField id="shots-step" label="間隔（秒）" value={step} min={0.1} max={3600} decimals={1} suggestions={[1, 2, 5, 10, 30, 60]} disabled={busy} onChange={pick(setStep)} />
              : <NumberField id="shots-count" label="張數" value={count} min={1} max={SHOTS_MAX} suggestions={[9, 12, 16, 20, 30]} disabled={busy} onChange={pick(setCount)} />}
          </div>
          <label className="checkbox-row">
            <input type="checkbox" checked={skipSame} disabled={busy} onChange={(event) => pick(setSkipSame)(event.currentTarget.checked)} />
            跳過和前一張幾乎一樣的畫面
          </label>
          <Fold title="只截其中一段" value={clip.trim ? `${formatTimestamp(clip.trim.startSec)} – ${formatTimestamp(clip.trim.endSec)}` : '整部'}>
            <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => setTrimming(true)}>選擇範圍</button>
          </Fold>
          <Fold title="尺寸與格式" value={`${size.width} × ${size.height} · ${format}`}>
            <div className="controls-grid">
              <div className="field">
                <label htmlFor="shots-width" className="field__label">最大寬度</label>
                <select id="shots-width" className="field__input" value={maxWidth} disabled={busy} onChange={(event) => pick(setMaxWidth)(Number(event.target.value))}>
                  {WIDTHS.filter((width) => width < clip.info.width).map((width) => <option key={width} value={width}>{width ? `${width} px` : '和影片一樣'}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="shots-type" className="field__label">圖片格式</label>
                <select id="shots-type" className="field__input" value={type} disabled={busy} onChange={(event) => pick(setType)(event.target.value as ShotType)}>
                  <option value="image/jpeg">JPEG（檔案小）</option>
                  <option value="image/png">PNG（無損）</option>
                </select>
              </div>
            </div>
          </Fold>
        </>}
      </section>
      {shots.length > 0 && size && (
        <section className="panel slideshow" aria-label="存檔方式">
          <ModeSwitch label="存成" modes={SAVE_AS} value={saveAs} disabled={busy} onChange={setSaveAs} />
          {saveAs === 'sheet' && plan && <>
            <figure className="slide-preview">
              <canvas ref={sheet} role="img" aria-label="總覽圖" />
            </figure>
            <Fold title="總覽的樣子" value={`一排 ${plan.columns} 張 · ${showTime ? '附時間' : '不附時間'}`}>
              <div className="controls-grid">
                <div className="field">
                  <label htmlFor="shots-columns" className="field__label">一排幾張</label>
                  <select id="shots-columns" className="field__input" value={columns ?? ''} disabled={busy} onChange={(event) => setColumns(Number(event.target.value) || null)}>
                    <option value="">自動（{autoColumns(chosen.length, size)} 張）</option>
                    {SHEET_COLUMNS.map((next) => <option key={next} value={next}>{next} 張</option>)}
                  </select>
                </div>
                <ColorField id="shots-background" label="底色" value={background} disabled={busy} onChange={setBackground} />
              </div>
              <label className="checkbox-row">
                <input type="checkbox" checked={showTime} disabled={busy} onChange={(event) => setShowTime(event.currentTarget.checked)} />
                每張附上影片的時間
              </label>
            </Fold>
          </>}
        </section>
      )}
      {shots.length > 0 && <ImagePickList label="截下來的畫面" images={images} unit="張" picked={picked} disabled={busy} onPick={setPicked} />}
      {clip || busy ? (
        <ActionBar error={error || (tooMany && !busy ? `這樣會截 ${wanted} 張，最多 ${SHOTS_MAX} 張。請把間隔拉長，或只截其中一段。` : '')}
          progress={task === 'shoot' ? Math.round((done / wanted) * 100) : null} status={status}>
          {clip && (
            <button type="button" className={`btn ${shots.length ? 'btn--secondary' : 'btn--primary'}`} disabled={busy || tooMany} onClick={() => void shoot()}>
              {shots.length ? '重新截圖' : '開始截圖'}
            </button>
          )}
          {(task === 'read' || task === 'shoot') && <button type="button" className="btn btn--secondary" onClick={cancel}>取消</button>}
          {shots.length > 0 && <>
            <ContinueButton disabled={busy || !chosen.length || (saveAs === 'sheet' && !drawn)}
              onUse={(deliver) => (saveAs === 'sheet' ? void sheetFile().then(deliver) : deliver(...chosen.map(({ file }) => file)))} />
            <button type="button" className="btn btn--primary" disabled={busy || !chosen.length || (saveAs === 'sheet' && !drawn)} onClick={() => void download()}>
              {saveAs === 'each' && chosen.length > 1 ? `下載 ZIP（${chosen.length} 張）` : `下載 ${format}`}
            </button>
          </>}
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error merge-errors">{error}</p>}
      {trimming && clip && (
        <TrimDialog file={clip.file} durationSec={clip.info.durationSec} trim={clip.trim} onClose={() => setTrimming(false)}
          onApply={(next) => {
            setTrimming(false);
            setClip({ ...clip, trim: next });
            outdate();
          }} />
      )}
    </>
  );
}
