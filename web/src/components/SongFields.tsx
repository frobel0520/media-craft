import { useEffect, useId, useRef, useState } from 'react';
import { COVER_ACCEPT, makeCover } from '../lib/cover-image';
import { errorMessage } from '../lib/error-message';
import { fieldProblem, tidyField, type Cover, type SongField, type SongTexts } from '../lib/song-tags';
import { ModuleIcon } from './ModuleIcon';

export const FIELD_LABELS: Record<SongField, string> = {
  title: '歌名', artist: '演出者', album: '專輯', albumArtist: '專輯演出者', track: '曲目編號', year: '年份', genre: '類型',
};
const GENRES = ['流行', '搖滾', '民謠', '電子', '嘻哈', '爵士', '古典', '原聲帶', '兒歌', 'Podcast', '有聲書'];

/** 還沒有封面，或各首不一樣時是 null。 */
export type ShownCover = Pick<Cover, 'mimeType' | 'data'> | null;

export function CoverImage({ cover, name }: { cover: ShownCover; name: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!cover) return;
    const next = URL.createObjectURL(new Blob([cover.data], { type: cover.mimeType }));
    setUrl(next);
    return () => { URL.revokeObjectURL(next); setUrl(''); };
  }, [cover]);
  return (
    <span className="song-cover">
      {cover && url ? <img src={url} alt={name} /> : <ModuleIcon id="audio" />}
    </span>
  );
}

/** 選封面。選好後才決定要不要裁成正方形，所以留著原本的圖片。 */
export function CoverField({ cover, hint, disabled, onChange, onError }: {
  cover: ShownCover;
  hint: string;
  disabled: boolean;
  onChange: (cover: Cover | null) => void;
  onError: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<File | null>(null);
  const [square, setSquare] = useState(true);
  const latest = useRef(0);

  async function apply(file: File, cropped: boolean) {
    const current = ++latest.current;
    onError('');
    try {
      const made = await makeCover(file, cropped);
      if (latest.current !== current) return;
      setPicked(file);
      setSquare(cropped);
      onChange(made);
    } catch (failure) {
      if (latest.current === current) onError(`${file.name}：${errorMessage(failure, '無法讀取圖片')}`);
    }
  }

  return (
    <div className="song-cover-field">
      <CoverImage cover={cover} name="目前的封面" />
      <div>
        <span className="field__label">封面</span>
        <input ref={input} type="file" hidden accept={COVER_ACCEPT} aria-label="封面圖片" onChange={(event) => {
          const [file] = event.currentTarget.files ?? [];
          event.currentTarget.value = '';
          if (file) void apply(file, square);
        }} />
        <div className="song-cover-field__buttons">
          <button type="button" className="btn btn--secondary" disabled={disabled} onClick={() => input.current?.click()}>{cover ? '更換封面' : '選取封面'}</button>
          {cover && <button type="button" className="btn btn--ghost" disabled={disabled} onClick={() => { latest.current++; setPicked(null); onChange(null); }}>移除封面</button>}
        </div>
        {picked && cover ? (
          <label className="checkbox-row">
            <input type="checkbox" checked={square} disabled={disabled} onChange={(event) => void apply(picked, event.currentTarget.checked)} />
            <span>裁成正方形</span>
          </label>
        ) : <p className="field__hint">{hint}</p>}
      </div>
    </div>
  );
}

/** 文字欄位。`values` 沒有的欄位代表各首不同。 */
export function SongTextFields({ fields, values, disabled, onChange }: {
  fields: readonly SongField[];
  values: Partial<SongTexts>;
  disabled: boolean;
  onChange: (field: SongField, value: string) => void;
}) {
  const id = useId();
  return (
    <div className="field-grid song-fields">
      {fields.map((field) => {
        const value = values[field];
        const problem = fieldProblem(field, tidyField(field, value ?? ''));
        return (
          <label key={field} className="field">
            <span className="field__label">{FIELD_LABELS[field]}</span>
            <input className="field__input" type="text" value={value ?? ''} placeholder={value === undefined ? '各首不同' : undefined}
              disabled={disabled} autoComplete="off" list={field === 'genre' ? `${id}-genre` : undefined}
              inputMode={field === 'year' ? 'numeric' : undefined} aria-invalid={problem ? true : undefined}
              onChange={(event) => onChange(field, event.currentTarget.value)} />
            {problem && <span className="field__hint">{problem}</span>}
          </label>
        );
      })}
      {fields.includes('genre') && <datalist id={`${id}-genre`}>{GENRES.map((name) => <option key={name} value={name} />)}</datalist>}
    </div>
  );
}
