import { useEffect, useMemo, useRef, useState } from 'react';
import { UnreadableImageError } from '../lib/decode-image';
import { errorMessage } from '../lib/error-message';
import { listNames } from '../lib/file-accept';
import { describeMoment } from '../lib/file-info';
import { readMoment } from '../lib/file-moment';
import { formatBytes, uniqueNames } from '../lib/format';
import { compareSharpness, findLinks, groupPhotos, suggestDropped, type AlbumPhoto, type LinkKind, type PhotoGroup, type PhotoLink } from '../lib/photo-groups';
import { seePhoto } from '../lib/photo-look';
import { PHOTO_LIMITS, PHOTO_MAX_BYTES } from '../lib/photo-limits';
import { saveFile } from '../lib/save-file';
import type { MediaWasmEngine } from '../lib/wasm-client';
import { currentWasmUrl } from '../lib/wasm-url';
import { ZIP_MAX_BYTES, zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Hero } from './Hero';
import { PhotoGroupModal } from './PhotoGroupModal';
import { ListTools } from './SortableCards';

const MAX_FILES = 2000;
const ACCEPT = '.jpg,.jpeg,.png,.webp,.avif,.bmp,image/jpeg,image/png,image/webp,image/avif,image/bmp';
const KINDS: Record<LinkKind, string> = { exact: '檔案完全相同', same: '同一張，大小或壓縮不同', similar: '很像' };

type ShownPhoto = AlbumPhoto & { url: string };
type Work = { label: string; percent: number };

/** 找出重複或很像的照片，選好要留哪幾張。 */
export default function PhotoDuplicates() {
  const [photos, setPhotos] = useState<ShownPhoto[]>([]);
  const [links, setLinks] = useState<PhotoLink[]>([]);
  const [dropped, setDropped] = useState<ReadonlySet<number>>(new Set());
  /** 很像的也只留一張。 */
  const [oneEach, setOneEach] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState<PhotoGroup | null>(null);
  const engine = useRef<Promise<MediaWasmEngine>>(undefined);
  const running = useRef<AbortController | null>(null);
  const nextId = useRef(0);
  const urls = useRef(new Set<string>());
  const busy = work !== null;

  useEffect(() => {
    const made = urls.current;
    return () => {
      running.current?.abort();
      made.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  const groups = useMemo(() => groupPhotos(photos, links), [photos, links]);
  const urlOf = useMemo(() => new Map(photos.map(({ id, url }) => [id, url])), [photos]);
  const kept = photos.filter(({ id }) => !dropped.has(id));
  const gone = photos.filter(({ id }) => dropped.has(id));
  const bytesOf = (of: readonly AlbumPhoto[]) => of.reduce((sum, { file }) => sum + file.size, 0);
  const similar = groups.filter(({ kind }) => kind === 'similar').length;
  const tooBig = bytesOf(kept) > ZIP_MAX_BYTES - 1024 * 1024;

  async function run<T>(label: string, task: (signal: AbortSignal, report: (percent: number, label?: string) => void) => Promise<T>): Promise<T | null> {
    const controller = running.current = new AbortController();
    setWork({ label, percent: 0 });
    setError('');
    setMessage('');
    try {
      return await task(controller.signal, (percent, now = label) => {
        if (!controller.signal.aborted) setWork({ label: now, percent: Math.round(percent) });
      });
    } catch (failure) {
      if (controller.signal.aborted) setMessage('已取消');
      else setError(errorMessage(failure, '無法完成，請重試'));
      return null;
    } finally {
      if (running.current === controller) setWork(null);
    }
  }

  async function addFiles(files: File[]) {
    if (photos.length + files.length > MAX_FILES) return setError(`一次最多 ${MAX_FILES.toLocaleString()} 張`);
    setNote('');
    const added: ShownPhoto[] = [];
    const failed: File[] = [];
    const found = await run('正在看照片…', async (signal, report) => {
      engine.current ??= import('../lib/wasm-client').then(({ MediaWasmEngine: Engine }) => Engine.load(currentWasmUrl()));
      const wasm = await engine.current;
      const waiting = files.map((file) => ({ file, id: ++nextId.current }));
      let done = 0;
      // 解碼在別的執行緒，兩張一起做比較快；再多就太占記憶體。
      await Promise.all([0, 1].map(async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          signal.throwIfAborted();
          const { file, id } = next;
          try {
            const { look, sharp, thumbnail } = await seePhoto(file);
            const url = URL.createObjectURL(thumbnail);
            urls.current.add(url);
            added.push({ id, file, look, sharp, url, moment: await readMoment(file, (bytes) => wasm.inspectImage(bytes)) });
          } catch (failure) {
            if (!(failure instanceof UnreadableImageError)) throw failure;
            failed.push(file);
          }
          report((90 * ++done) / files.length, `正在看照片，${done}／${files.length}`);
        }
      }));
      signal.throwIfAborted();
      added.sort((a, b) => a.id - b.id);
      return findLinks([...photos, ...added], photos.length, { signal, onProgress: (percent) => report(90 + percent / 10, '正在比對…') });
    });
    if (!found) return;
    const [nextPhotos, nextLinks] = [[...photos, ...added], [...links, ...found]];
    setPhotos(nextPhotos);
    setLinks(nextLinks);
    setDropped(suggestDropped(groupPhotos(nextPhotos, nextLinks), oneEach));
    if (failed.length) setNote(`${listNames(failed)}讀不到內容，沒有比對。`);
  }

  function toggle(ids: readonly number[], keep: boolean) {
    const next = new Set(dropped);
    for (const id of ids) {
      if (keep) next.delete(id);
      else next.add(id);
    }
    setDropped(next);
    setMessage('');
  }

  function clear() {
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current.clear();
    setPhotos([]);
    setLinks([]);
    setDropped(new Set());
    setNote('');
    setMessage('');
    setError('');
  }

  async function copyNames() {
    try {
      await navigator.clipboard.writeText(gone.map(({ file }) => file.name).join('\n'));
      setMessage(`已複製 ${gone.length} 個檔名`);
    } catch {
      setError('瀏覽器不允許複製，請改用「下載留下的照片」');
    }
  }

  async function download() {
    if (kept.length === 1) {
      saveFile(kept[0]!.file);
      return setMessage('已下載');
    }
    const names = uniqueNames(kept.map(({ file }) => file.name));
    const zip = await run('正在打包…', (signal, onProgress) => (
      zipBlobs(kept.map(({ file }, index) => ({ name: names[index]!, blob: file, modified: file.lastModified })), { onProgress, signal })));
    if (!zip) return;
    saveFile(new File([zip], 'photos.zip', { type: 'application/zip' }));
    setMessage(`已下載 ${kept.length} 張照片`);
  }

  return (
    <>
      <Hero tool="duplicates">放入一批照片，找出重複的、改過大小的和連拍很像的，再選要留哪幾張。</Hero>
      <FilePicker what="照片" asIs accept={ACCEPT} formats="JPEG、PNG、WebP、AVIF、BMP" limits={`一次最多 ${MAX_FILES.toLocaleString()} 張，每張${PHOTO_LIMITS}`} maxBytes={PHOTO_MAX_BYTES}
        multiple disabled={busy} current={photos.length ? `已加入 ${photos.length} 張照片（${formatBytes(bytesOf(photos))}）` : undefined} onFiles={(files) => void addFiles(files)} />
      {note && <p className="alert alert--note">{note}</p>}
      {photos.length > 0 && (
        <section className="panel" aria-label="結果">
          <ListTools count={groups.length ? `找到 ${groups.length} 組，共 ${groups.reduce((sum, { shots }) => sum + shots.flat().length, 0)} 張` : '沒有重複或很像的照片'} disabled={busy} onClear={clear} />
          {similar > 0 && (
            <label className="checkbox-row">
              <input type="checkbox" checked={oneEach} disabled={busy} onChange={(event) => {
                const next = event.currentTarget.checked;
                setOneEach(next);
                setDropped(suggestDropped(groups, next));
                setMessage('');
              }} />
              很像的 {similar} 組，每組只留最清楚的一張
            </label>
          )}
          {groups.length > 0 && <p className="field__hint">重複的已經先選好要留的，點照片可以改。網頁不能刪除你裝置上的照片：可以複製檔名自己刪，或下載留下的。</p>}
        </section>
      )}
      {groups.map((group, index) => {
        const members = group.shots.flat();
        const { clearest, blurry } = compareSharpness(group);
        const all = members.every(({ id }) => !dropped.has(id));
        return (
          <section key={members.map(({ id }) => id).join()} className="panel photo-group" aria-label={`第 ${index + 1} 組`}>
            <div className="list-tools">
              <strong>{KINDS[group.kind]}</strong>
              <span className="muted">{members.length} 張</span>
              <button type="button" className="btn btn--secondary" onClick={() => setOpen(group)}>放大比較</button>
              {!all && <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => toggle(members.map(({ id }) => id), true)}>都留下</button>}
            </div>
            <ul className="photo-group__list">
              {group.shots.flatMap((shot) => shot.map((photo) => {
                const { id, file, look, moment } = photo;
                const keep = !dropped.has(id);
                const tags = [group.kind !== 'exact' && shot.length > 1 && photo === shot[0] && '畫質最好', photo === clearest && '最清楚', blurry.includes(photo) && '比較糊'].filter(Boolean);
                return (
                  <li key={id}>
                    <button type="button" className="photo-group__photo" aria-pressed={keep} disabled={busy} aria-label={`留下 ${file.name}`} onClick={() => toggle([id], !keep)}>
                      <img src={urlOf.get(id)} alt="" loading="lazy" draggable={false} />
                      <span className="photo-group__state">{keep ? '留下' : '不留'}</span>
                    </button>
                    <strong>{file.name}</strong>
                    <span className="muted">{look.width} × {look.height}，{formatBytes(file.size)}</span>
                    {moment.from === 'taken' && <span className="muted">{describeMoment(moment.date)}</span>}
                    {tags.length > 0 && <span className="photo-group__tag">{tags.join('、')}</span>}
                  </li>
                );
              }))}
            </ul>
          </section>
        );
      })}
      {open && <PhotoGroupModal photos={open.shots.flat()} dropped={dropped} onToggle={(id, keep) => toggle([id], keep)} onClose={() => setOpen(null)} />}
      {photos.length > 0 || busy ? (
        <ActionBar error={error || (tooBig ? `留下的合計 ${formatBytes(bytesOf(kept))}，超過 ZIP 的上限 4 GB，請分次處理` : '')} progress={work && work.percent}
          status={work ? work.label : message || (gone.length ? `留下 ${kept.length} 張，不留 ${gone.length} 張（${formatBytes(bytesOf(gone))}）` : `${kept.length} 張都留下`)}>
          {work && <button type="button" className="btn btn--secondary" onClick={() => running.current?.abort()}>取消</button>}
          {!busy && gone.length > 0 && kept.length > 0 && <ContinueButton onUse={(deliver) => deliver(...kept.map(({ file }) => file))} />}
          {!busy && gone.length > 0 && <button type="button" className="btn btn--secondary" onClick={() => void copyNames()}>複製不留的檔名</button>}
          <button type="button" className="btn btn--primary" disabled={busy || tooBig || !gone.length || !kept.length} onClick={() => void download()}>下載留下的照片</button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
