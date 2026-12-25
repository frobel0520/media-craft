import { useContext, useState } from 'react';
import type { Size } from '../lib/crop-box';
import { formatBytes } from '../lib/format';
import { CurrentEntry } from './ToolPane';

interface Platform { id: string; label: string }

/** 貼圖要用在哪裡。從首頁選了某個平台時直接切過去；處理中先不切，等處理完。 */
export function usePlatform<P extends Platform>(platforms: readonly P[], busy: boolean, onChange: (platform: P) => void): [P, (id: string) => void] {
  const [platform, setPlatform] = useState(platforms[0]!);
  const entry = useContext(CurrentEntry);
  const [handled, setHandled] = useState<typeof entry>();
  const choose = (id: string | undefined) => {
    const next = platforms.find((each) => each.id === id);
    if (!next || next === platform) return;
    setPlatform(next);
    onChange(next);
  };
  if (entry && entry !== handled && !busy) {
    setHandled(entry);
    choose(entry.part);
  }
  return [platform, choose];
}

/** 規定的上限有的用 1000 進位、有的用 1024，照原本的說法寫。 */
const limitText = (bytes: number) => {
  if (bytes % 1000) return formatBytes(bytes).replace(/\.0+ /, ' ');
  return bytes >= 1e6 ? `${bytes / 1e6} MB` : `${bytes / 1000} KB`;
};

/** 例如「370 × 320 PNG，每張 1 MB 以內，自動符合」。 */
export const describeImage = ({ width, height }: Size, format: string, maxBytes: number) => (
  `${width} × ${height} ${format}，每張 ${limitText(maxBytes)} 以內，自動符合`);

export function PlatformField({ platforms, value, hint, disabled, onChange }: {
  platforms: readonly Platform[]; value: string; hint: string; disabled: boolean; onChange: (id: string) => void;
}) {
  return (
    <section className="panel" aria-label="貼圖規格">
      <label className="field">
        <span className="field__label">用在哪裡</span>
        <select className="field__input" value={value} disabled={disabled} onChange={(event) => onChange(event.currentTarget.value)}>
          {platforms.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
        <span className="field__hint">{hint}</span>
      </label>
    </section>
  );
}
