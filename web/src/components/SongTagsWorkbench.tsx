import { useEffect, useRef, useState } from 'react';
import { AUDIO_INPUT_ACCEPT } from '../lib/audio-format';
import { errorMessage } from '../lib/error-message';
import { uniqueNames } from '../lib/format';
import { guessEncoding, looksGarbled, OLD_ENCODINGS, rereadText, type OldEncoding } from '../lib/old-encoding';
import { saveFile } from '../lib/save-file';
import {
  fieldProblem, guessFromName, readSong, SONG_FIELDS, tidyField, writeSong, type Cover, type Song, type SongField, type SongTexts, type TagChange,
} from '../lib/song-tags';
import { zipBlobs } from '../lib/zip-blob';
import { ActionBar } from './ActionBar';
import { ContinueButton } from './ContinueButton';
import { FilePicker } from './FilePicker';
import { Modal } from './Modal';
import { CoverField, CoverImage, FIELD_LABELS, SongTextFields } from './SongFields';
import { ListTools, sortByName } from './SortableCards';

const MAX_FILES = 100;
const SHARED: readonly SongField[] = ['artist', 'album', 'albumArtist', 'year', 'genre'];
const GARBLED: readonly SongField[] = ['title', 'artist', 'album', 'albumArtist', 'genre'];

interface Entry {
  id: number;
  file: File;
  song: Song;
  texts: SongTexts;
  /** 沒有值時是沒有換過；null 是移除。 */
  cover?: Cover | null;
}

const shownCover = ({ song, cover }: Entry) => (cover === undefined ? song.cover : cover);

/** 只留下真的改過的欄位。 */
function changeOf({ song, texts, cover }: Entry): TagChange | null {
  const changed = SONG_FIELDS.filter((field) => tidyField(field, texts[field]) !== song.texts[field]);
  if (changed.length === 0 && (cover === undefined || (cover === null && !song.cover))) return null;
  return { texts: Object.fromEntries(changed.map((field) => [field, tidyField(field, texts[field])])), ...(cover !== undefined && { cover }) };
}

/** 每首都一樣才有值。 */
const sharedTexts = (entries: readonly Entry[]): Partial<SongTexts> =>
  Object.fromEntries(SHARED.filter((field) => entries.every(({ texts }) => texts[field] === entries[0]!.texts[field])).map((field) => [field, entries[0]!.texts[field]]));

function sharedCover(entries: readonly Entry[]) {
  const first = shownCover(entries[0]!);
  const same = first && entries.every((entry) => {
    const cover = shownCover(entry);
    return cover === first || (cover?.data.length === first.data.length && cover.data.every((byte, at) => byte === first.data[at]));
  });
  return same ? first : null;
}

/** 修改歌名、演出者與封面；聲音不重新壓縮。 */
export default function SongTagsWorkbench() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [encoding, setEncoding] = useState<OldEncoding | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const nextId = useRef(0);
  const run = useRef(0);
  useEffect(() => () => { run.current++; }, []);

  const single = entries.length === 1 ? entries[0]! : null;
  const changes = new Map(entries.map((entry) => [entry.id, changeOf(entry)]));
  const changed = entries.filter(({ id }) => changes.get(id));
  // 只檢查改過的欄位；檔案原本就有的寫法不擋。
  const problem = changed.flatMap(({ id, file }) => Object.entries(changes.get(id)!.texts).map(([field, value]) => fieldProblem(field as SongField, value)).filter(Boolean)
    .map((text) => (single ? text : `${file.name}：${text}`)))[0] ?? '';
  const garbled = entries.filter(({ texts }) => GARBLED.some((field) => looksGarbled(texts[field])));
  const garbledTexts = garbled.flatMap(({ texts }) => GARBLED.map((field) => texts[field]).filter(looksGarbled));
  const chosen = encoding ?? guessEncoding(garbledTexts);
  const sample = garbledTexts.find((text) => rereadText(text, chosen) !== null);

  /** 改了內容，先前的訊息就不適用了。 */
  function edit(next: Entry[], note = '') {
    setEntries(next);
    setMessage(note);
    setError('');
  }
  const patch = (id: number, texts: Partial<SongTexts>) => edit(entries.map((entry) => (entry.id === id ? { ...entry, texts: { ...entry.texts, ...texts } } : entry)));
  const setCover = (cover: Cover | null, id?: number) => edit(entries.map((entry) => (id === undefined || entry.id === id ? { ...entry, cover } : entry)));

  async function addFiles(files: File[]) {
    if (entries.length + files.length > MAX_FILES) return setError(`最多 ${MAX_FILES} 首`);
    const current = ++run.current;
    const added: Entry[] = [];
    const problems: string[] = [];
    setMessage('');
    setError('');
    for (const [index, file] of files.entries()) {
      setBusy(files.length > 1 ? `正在讀取第 ${index + 1} 首，共 ${files.length} 首…` : '正在讀取…');
      try {
        const song = await readSong(file);
        added.push({ id: ++nextId.current, file, song, texts: song.texts });
      } catch (failure) {
        problems.push(`${file.name}：${errorMessage(failure, '無法讀取，檔案可能損壞')}`);
      }
      if (run.current !== current) return;
    }
    setBusy(null);
    if (added.length > 0) setEntries([...entries, ...sortByName(added)]);
    setError(problems.join('\n'));
  }

  async function produce(): Promise<File[] | null> {
    const current = ++run.current;
    const files: File[] = [];
    setMessage('');
    setError('');
    for (const [index, entry] of changed.entries()) {
      setBusy(changed.length > 1 ? `正在處理第 ${index + 1} 首，共 ${changed.length} 首…` : '正在處理…');
      try {
        const blob = await writeSong(entry.file, entry.song, changes.get(entry.id)!);
        files.push(new File([blob], entry.file.name, { type: blob.type }));
      } catch (failure) {
        if (run.current !== current) return null;
        setBusy(null);
        setError(`${entry.file.name}：${errorMessage(failure, '無法修改這個檔案')}`);
        return null;
      }
      if (run.current !== current) return null;
    }
    setBusy(null);
    return files;
  }

  async function download() {
    const files = await produce();
    if (!files) return;
    if (files.length === 1) saveFile(files[0]!);
    else {
      const names = uniqueNames(files.map(({ name }) => name));
      const zip = await zipBlobs(files.map((blob, index) => ({ name: names[index]!, blob })));
      saveFile(new File([zip], 'songs.zip', { type: 'application/zip' }));
    }
    setMessage(files.length === 1 ? '已下載' : `已下載 ${files.length} 首`);
  }

  const fillFromNames = () => edit(entries.map((entry) => ({ ...entry, texts: { ...entry.texts, ...guessFromName(entry.file.name) } })), '已依檔名填寫，請檢查');
  const numberSongs = () => edit(entries.map((entry, index) => ({ ...entry, texts: { ...entry.texts, track: `${index + 1}/${entries.length}` } })), `已編成 1 到 ${entries.length}`);
  const repair = () => edit(entries.map((entry) => ({
    ...entry,
    texts: { ...entry.texts, ...Object.fromEntries(GARBLED.map((field) => [field, rereadText(entry.texts[field], chosen) ?? entry.texts[field]])) },
  })), '已修正，請檢查');

  const open = entries.find(({ id }) => id === editing);
  /** 一首歌的封面與全部欄位。 */
  const details = (entry: Entry) => (
    <>
      <CoverField key={entry.id} cover={shownCover(entry)} hint="JPEG、PNG 或 WebP，會縮到 1000 像素以內" disabled={busy !== null} onError={setError}
        onChange={(cover) => setCover(cover, entry.id)} />
      <SongTextFields fields={SONG_FIELDS} values={entry.texts} disabled={busy !== null} onChange={(field, value) => patch(entry.id, { [field]: value })} />
    </>
  );

  return (
    <>
      <section className="hero">
        <h1 className="hero__title">歌曲資訊與封面</h1>
        <p className="hero__desc">修改歌名、演出者、專輯與封面，修正變成亂碼的中文歌名，可以一次改很多首。聲音不重新壓縮，檔案不會離開你的裝置。</p>
      </section>
      <FilePicker what="歌曲" accept={AUDIO_INPUT_ACCEPT} formats="MP3、M4A、FLAC、OGG、WAV" limits={`最多 ${MAX_FILES} 首`} multiple disabled={busy !== null}
        current={entries.length ? `已加入 ${entries.length} 首` : undefined} onFiles={(files) => void addFiles(files)} />
      {garbledTexts.length > 0 && (
        <section className="panel song-repair" aria-label="修正亂碼">
          <p>
            {single ? '這首歌' : `有 ${garbled.length} 首`}的資訊看起來是亂碼，可能是用舊的編碼存的。
            {sample ? <>修正後「{sample}」會變成「<strong>{rereadText(sample, chosen)}</strong>」。</> : '這種編碼讀不通，請換一種。'}
          </p>
          <div className="field-grid">
            <label className="field">
              <span className="field__label">原本的編碼</span>
              <select className="field__input" value={chosen} disabled={busy !== null} onChange={(event) => setEncoding(event.currentTarget.value as OldEncoding)}>
                {OLD_ENCODINGS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <button type="button" className="btn btn--secondary" disabled={busy !== null || !sample} onClick={repair}>修正亂碼</button>
          </div>
        </section>
      )}
      {single && (
        <section className="panel" aria-label="歌曲資訊">
          <ListTools count={`${single.file.name}（${single.song.kind}）`} disabled={busy !== null} onClear={() => edit([])}>
            <button type="button" className="btn btn--secondary" disabled={busy !== null} onClick={fillFromNames}>依檔名填寫</button>
          </ListTools>
          {details(single)}
        </section>
      )}
      {entries.length > 1 && (
        <>
          <section className="panel" aria-label="全部一起改">
            <h2 className="song-heading">全部一起改</h2>
            <CoverField cover={sharedCover(entries)} hint="選了就套用到每一首" disabled={busy !== null} onError={setError} onChange={(cover) => setCover(cover)} />
            <SongTextFields fields={SHARED} values={sharedTexts(entries)} disabled={busy !== null}
              onChange={(field, value) => edit(entries.map((entry) => ({ ...entry, texts: { ...entry.texts, [field]: value } })))} />
          </section>
          <section className="panel" aria-label="每一首">
            <ListTools count={`${entries.length} 首`} disabled={busy !== null} onSort={() => edit(sortByName(entries), '已依檔名排序')} onClear={() => edit([])}>
              <button type="button" className="btn btn--secondary" disabled={busy !== null} onClick={fillFromNames}>依檔名填寫</button>
              <button type="button" className="btn btn--secondary" disabled={busy !== null} onClick={numberSongs}>依順序編號</button>
            </ListTools>
            <ol className="song-list">
              {entries.map((entry) => (
                <li key={entry.id} className="song-row">
                  <CoverImage cover={shownCover(entry)} name="" />
                  <span className="song-row__name" title={entry.file.name}>{entry.file.name}{changes.get(entry.id) && <strong>已修改</strong>}</span>
                  {(['track', 'title', 'artist'] as const).map((field) => (
                    <input key={field} className={`field__input song-row__${field}`} type="text" autoComplete="off" value={entry.texts[field]} placeholder={FIELD_LABELS[field]}
                      aria-label={`${entry.file.name} 的${FIELD_LABELS[field]}`} aria-invalid={fieldProblem(field, tidyField(field, entry.texts[field])) ? true : undefined}
                      disabled={busy !== null} onChange={(event) => patch(entry.id, { [field]: event.currentTarget.value })} />
                  ))}
                  <div className="song-row__buttons">
                    <button type="button" className="btn btn--secondary" aria-label={`編輯 ${entry.file.name} 的全部資訊`} disabled={busy !== null} onClick={() => setEditing(entry.id)}>更多</button>
                    <button type="button" className="btn btn--ghost" aria-label={`移除 ${entry.file.name}`} disabled={busy !== null}
                      onClick={() => edit(entries.filter(({ id }) => id !== entry.id), `已移除 ${entry.file.name}`)}>移除</button>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
      {open && (
        <Modal title="歌曲資訊" subtitle={open.file.name} closeLabel="關閉歌曲資訊" onClose={() => setEditing(null)}>
          {details(open)}
          {error && <p role="alert" className="alert alert--error">{error}</p>}
          <footer className="modal__foot">
            <button type="button" className="btn btn--ghost" disabled={!changes.get(open.id)}
              onClick={() => edit(entries.map((entry) => (entry.id === open.id ? { ...entry, texts: entry.song.texts, cover: undefined } : entry)))}>還原</button>
            <button type="button" className="btn btn--primary" onClick={() => setEditing(null)}>完成</button>
          </footer>
        </Modal>
      )}
      {entries.length > 0 || busy ? (
        <ActionBar error={error || problem} status={busy ?? (
          <>
            <strong>{changed.length === 0 ? '還沒有修改' : single ? '已修改' : `已修改 ${changed.length} 首`}</strong>
            <span className="muted">{message || (changed.length > 0 ? '沒有改到的資訊與聲音維持原樣' : '')}</span>
          </>
        )}>
          {single?.song.cover && single.cover === undefined && (
            <button type="button" className="btn btn--secondary" disabled={busy !== null} onClick={() => {
              const { mimeType, data } = single.song.cover!;
              const extension = mimeType === 'image/png' ? 'png' : 'jpg';
              saveFile(new File([data], `${single.file.name.replace(/\.[^.]+$/, '')}-cover.${extension}`, { type: mimeType }));
            }}>下載封面</button>
          )}
          {changed.length > 0 && (
            <ContinueButton disabled={busy !== null || problem !== ''} onUse={(deliver) => void produce().then((files) => { if (files) deliver(...files); })} />
          )}
          <button type="button" className="btn btn--primary" disabled={busy !== null || problem !== '' || changed.length === 0} onClick={() => void download()}>
            {single ? `下載 ${single.song.kind}` : changed.length > 1 ? `下載 ${changed.length} 首（ZIP）` : '下載'}
          </button>
        </ActionBar>
      ) : error && <p role="alert" className="alert alert--error">{error}</p>}
    </>
  );
}
