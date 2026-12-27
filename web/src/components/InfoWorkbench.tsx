import { useEffect, useRef, useState } from 'react';
import { AUDIO_INPUT_ACCEPT } from '../lib/audio-format';
import { isRaw, RAW_ACCEPT, RAW_MAX_BYTES } from '../lib/file-accept';
import { basicRows, describeImage, describeRaw, infoCsv, infoText, type FileInfo } from '../lib/file-info';
import { saveFile } from '../lib/save-file';
import { VIDEO_INPUT_ACCEPT } from '../lib/video-compress';
import type { MediaWasmEngine } from '../lib/wasm-client';
import { currentWasmUrl } from '../lib/wasm-url';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Hero } from './Hero';
import { ListTools } from './SortableCards';

const INFO_ACCEPT = `.jpg,.jpeg,.png,.webp,.avif,.heic,.heif,.gif,.bmp,.ico,.svg,.tif,.tiff,.psd,.psb,image/*,${RAW_ACCEPT},${VIDEO_INPUT_ACCEPT},${AUDIO_INPUT_ACCEPT},.opus`;
const MAX_FILES = 100;
/** 圖片要整個讀進記憶體；更大的只讀開頭，拍攝資訊通常就在那裡。 */
const MAX_IMAGE_BYTES = 100 * 1024 * 1024;
const HEAD_BYTES = 1024 * 1024;

const CLEANUPS = {
  strip: <>傳給別人之前，可以先<a href="#image/lossless-strip">清除照片隱私資訊</a>。</>,
  'convert-image': <>用<a href="#image/compress">圖片壓縮與轉檔</a>另存一份，就不會帶著這些資訊。</>,
  'convert-raw': <>用<a href="#raw">相機 RAW 轉 JPG</a> 取出照片，可以不留下這些資訊。</>,
  'convert-video': <>用<a href="#video/edit">影片工具</a>另存一份，就不會帶著這些資訊。</>,
};

type Entry = { id: number; file: File; info?: FileInfo; error?: string };

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

async function readInfo(file: File, engine: MediaWasmEngine): Promise<FileInfo> {
  if (isRaw(file)) {
    if (file.size > RAW_MAX_BYTES) throw new Error('Too large to read');
    const { readRawInfo } = await import('../lib/camera-raw');
    const { record, ...found } = readRawInfo(await bytesOf(file));
    return describeRaw(file.name, engine.inspectImage(record), found);
  }
  const head = await bytesOf(file.slice(0, HEAD_BYTES));
  if (engine.inspectImage(head).format === 'unknown') return (await import('../lib/file-info-media')).describeMedia(file);
  const bytes = file.size > HEAD_BYTES && file.size <= MAX_IMAGE_BYTES ? await bytesOf(file) : head;
  const report = engine.inspectImage(bytes);
  let gif;
  let pages;
  if (report.format === 'gif') {
    try {
      gif = engine.inspectGif(bytes);
    } catch {
      // 動畫資料壞掉或太大時，尺寸還是讀得到。
    }
  }
  if (report.format === 'tiff') {
    const tiff = engine.openTiff(bytes);
    pages = tiff.pages.length;
    tiff.close();
  }
  return describeImage(report, { gif, pages });
}

/** 列出照片、影片與聲音檔裡記錄的規格與拍攝資訊。 */
export default function InfoWorkbench() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const engine = useRef<Promise<MediaWasmEngine>>(undefined);
  const nextId = useRef(0);
  const unread = entries.find(({ info, error: failed }) => !info && !failed);
  const readCount = entries.filter(({ info, error: failed }) => info || failed).length;

  useEffect(() => {
    if (!unread) return;
    let cancelled = false;
    const { id, file } = unread;
    void (async () => {
      let result: Partial<Entry>;
      try {
        engine.current ??= import('../lib/wasm-client').then(({ MediaWasmEngine: Engine }) => Engine.load(currentWasmUrl()));
        result = { info: await readInfo(file, await engine.current) };
      } catch (reason) {
        if (reason instanceof WebAssembly.RuntimeError) engine.current = undefined;
        result = { error: '看不懂這種格式，只列出基本資訊' };
      }
      if (!cancelled) setEntries((previous) => previous.map((entry) => (entry.id === id ? { ...entry, ...result } : entry)));
    })();
    return () => { cancelled = true; };
  }, [unread]);

  function addFiles(files: File[]) {
    if (entries.length + files.length > MAX_FILES) return setError(`一次最多 ${MAX_FILES} 個檔案`);
    setError('');
    setNote('');
    setEntries([...entries, ...files.map((file) => ({ id: ++nextId.current, file }))]);
  }

  const rowsOf = ({ file, info }: Entry) => [...basicRows(file), ...(info?.rows ?? [])];

  async function copy(chosen: readonly Entry[]) {
    try {
      await navigator.clipboard.writeText(chosen.map((entry) => infoText(entry.file.name, rowsOf(entry))).join('\n\n'));
      setNote(chosen.length > 1 ? `已複製 ${chosen.length} 個檔案的資訊` : `已複製 ${chosen[0]!.file.name} 的資訊`);
    } catch {
      setNote('瀏覽器不允許複製，請直接選取文字');
    }
  }

  function download() {
    const csv = infoCsv(entries.map((entry) => ({ name: entry.file.name, rows: rowsOf(entry) })));
    // 開頭加上標記，Excel 才會用正確的編碼打開中文。
    saveFile(new File(['\ufeff', csv], 'file-info.csv', { type: 'text/csv' }));
  }

  return (
    <>
      <Hero tool="info">列出照片的拍攝時間、地點與相機，以及影片和聲音的長度、每秒格數、編碼與位元率。</Hero>
      <FilePicker what="檔案" asIs accept={INFO_ACCEPT} formats="照片（含 HEIC、TIFF、PSD、相機 RAW）、GIF、SVG、影片與聲音檔" multiple limits={`一次最多 ${MAX_FILES} 個`}
        current={entries.length ? `已加入 ${entries.length} 個檔案` : undefined} onFiles={addFiles} />
      {entries.length > 0 ? (
        <>
          <section className="panel" aria-label="檔案資訊">
            <ListTools count={`${entries.length} 個檔案`} disabled={false} onClear={() => { setEntries([]); setNote(''); }} />
            <ul className="info-list">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <h2 className="info-list__name">{entry.file.name}</h2>
                  <dl className="info-list__rows">
                    {rowsOf(entry).map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
                  </dl>
                  {!entry.info && !entry.error && <p className="field__hint" role="status">讀取中…</p>}
                  {entry.error && <p className="alert alert--note">{entry.error}</p>}
                  {entry.info?.privacy && (
                    <p className="alert alert--note">
                      這個檔案藏有{entry.info.privacy}。
                      {entry.info.cleanup && CLEANUPS[entry.info.cleanup]}
                    </p>
                  )}
                  <div className="pdf-file-actions">
                    <button type="button" className="btn btn--secondary" aria-label={`複製 ${entry.file.name} 的資訊`} onClick={() => void copy([entry])}>複製</button>
                    <button type="button" className="btn btn--ghost" aria-label={`移除 ${entry.file.name}`}
                      onClick={() => setEntries(entries.filter(({ id }) => id !== entry.id))}>移除</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <ActionBar error={error} status={unread ? `讀取中 ${readCount + 1}／${entries.length}` : note || `${entries.length} 個檔案`}>
            {entries.length > 1 && <button type="button" className="btn btn--secondary" disabled={!!unread} onClick={() => void copy(entries)}>全部複製</button>}
            <ContinueButton onUse={(deliver) => deliver(...entries.map(({ file }) => file))} />
            <button type="button" className="btn btn--primary" disabled={!!unread} onClick={download}>下載 CSV</button>
          </ActionBar>
        </>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
