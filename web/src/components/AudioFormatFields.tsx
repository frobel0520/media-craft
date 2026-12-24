import { useEffect, useState } from 'react';
import { AUDIO_BITRATES, AUDIO_FORMATS, findSupportedFormats, type AudioFormatId } from '../lib/audio-format';

/** 這個瀏覽器能輸出的格式；還沒問到之前只有 WAV。 */
export function useAudioFormats(): ReadonlySet<AudioFormatId> {
  const [supported, setSupported] = useState<ReadonlySet<AudioFormatId>>(() => new Set(['wav']));
  useEffect(() => {
    let stopped = false;
    void findSupportedFormats().then((formats) => { if (!stopped) setSupported(formats); });
    return () => { stopped = true; };
  }, []);
  return supported;
}

/** 輸出格式與音質；瀏覽器做不到的格式不能選，並說明原因。 */
export function AudioFormatFields({ id, formatId, bitrate, supported, disabled, onChange }: {
  id: string;
  formatId: AudioFormatId;
  bitrate: number;
  supported: ReadonlySet<AudioFormatId>;
  disabled: boolean;
  onChange: (change: { formatId?: AudioFormatId; bitrate?: number }) => void;
}) {
  const missing = AUDIO_FORMATS.filter((format) => !supported.has(format.id)).map(({ name }) => name).join('、');
  return (
    <>
      <div className="field">
        <label htmlFor={id} className="field__label">輸出格式</label>
        <select id={id} className="field__input" value={formatId} disabled={disabled} aria-describedby={missing ? `${id}-hint` : undefined}
          onChange={(event) => onChange({ formatId: event.currentTarget.value as AudioFormatId })}>
          {AUDIO_FORMATS.map((format) => <option key={format.id} value={format.id} disabled={!supported.has(format.id)}>{format.label}</option>)}
        </select>
        {missing && <span id={`${id}-hint`} className="field__hint">這個瀏覽器無法輸出 {missing}</span>}
      </div>
      {formatId !== 'wav' && (
        <label className="field">
          <span className="field__label">音質</span>
          <select className="field__input" value={bitrate} disabled={disabled}
            onChange={(event) => onChange({ bitrate: Number(event.currentTarget.value) })}>
            {AUDIO_BITRATES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      )}
    </>
  );
}
