import { useEffect, useState } from 'react';
import { audioBitrates, AUDIO_FORMATS, AUTO_BITRATE, findSupportedFormats, fitBitrate, OWN_FORMATS, type AudioFormat, type AudioFormatId, type ClipFormatId } from '../lib/audio-format';
import { SOUND_SIDES, type SoundSides } from '../lib/audio-sides';
import { DENOISE_LEVELS, type DenoiseLevel } from '../lib/denoise';
import { LOUDNESS_TARGETS } from '../lib/loudness';

/** 這個瀏覽器能輸出的格式；還沒問到之前只有自己做得到的。 */
export function useAudioFormats(): ReadonlySet<ClipFormatId> {
  const [supported, setSupported] = useState(OWN_FORMATS);
  useEffect(() => {
    let stopped = false;
    void findSupportedFormats().then((formats) => { if (!stopped) setSupported(formats); });
    return () => { stopped = true; };
  }, []);
  return supported;
}

/** 輸出格式與音質；瀏覽器做不到的格式不能選，並說明原因。 */
export function AudioFormatFields<Id extends ClipFormatId = AudioFormatId>({
  id, formats = AUDIO_FORMATS as ReadonlyArray<AudioFormat<Id>>, formatId, bitrate, automatic = false, supported, disabled, onChange,
}: {
  id: string;
  formats?: ReadonlyArray<AudioFormat<Id>>;
  formatId: Id;
  bitrate: number;
  /** 多一個「自動」，選了之後 `bitrate` 是 `AUTO_BITRATE`。 */
  automatic?: boolean;
  supported: ReadonlySet<ClipFormatId>;
  disabled: boolean;
  onChange: (change: { formatId?: Id; bitrate?: number }) => void;
}) {
  const missing = formats.filter((format) => !supported.has(format.id)).map(({ name }) => name).join('、');
  return (
    <>
      <div className="field">
        <label htmlFor={id} className="field__label">輸出格式</label>
        <select id={id} className="field__input" value={formatId} disabled={disabled} aria-describedby={missing ? `${id}-hint` : undefined}
          onChange={(event) => onChange({ formatId: event.currentTarget.value as Id })}>
          {formats.map((format) => <option key={format.id} value={format.id} disabled={!supported.has(format.id)}>{format.label}</option>)}
        </select>
        {missing && <span id={`${id}-hint`} className="field__hint">這個瀏覽器無法輸出 {missing}</span>}
      </div>
      {formatId !== 'wav' && (
        <label className="field">
          <span className="field__label">音質</span>
          <select className="field__input" value={fitBitrate(formatId, bitrate)} disabled={disabled}
            onChange={(event) => onChange({ bitrate: Number(event.currentTarget.value) })}>
            {automatic && <option value={AUTO_BITRATE}>自動（依每段原本的音質）</option>}
            {audioBitrates(formatId).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      )}
    </>
  );
}

/** 單聲道、左右對調，或只用有聲音的那一邊。 */
export function SidesField({ value, disabled, hint, label = '聲道', onChange }: { value: SoundSides; disabled: boolean; hint?: string; label?: string; onChange: (value: SoundSides) => void }) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      <select className="field__input" value={value} disabled={disabled} onChange={({ currentTarget }) => onChange(currentTarget.value as SoundSides)}>
        {SOUND_SIDES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
      {hint && <span className="field__hint">{hint}</span>}
    </label>
  );
}

/** 壓低風扇、冷氣與底噪；null 是不去除。 */
export function DenoiseField({ value, disabled, label = '去除雜音', onChange }: { value: DenoiseLevel | null; disabled: boolean; label?: string; onChange: (value: DenoiseLevel | null) => void }) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      <select className="field__input" value={value ?? ''} disabled={disabled} onChange={({ currentTarget }) => onChange((currentTarget.value || null) as DenoiseLevel | null)}>
        <option value="">不去除</option>
        {DENOISE_LEVELS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
      {value && <span className="field__hint">{value === 'strong' ? '壓得最低，人聲會比較悶。' : '適合說話的錄音，用在音樂會失真。'}</span>}
    </label>
  );
}

export type VolumeChoice = 'original' | 'peak' | number;

/** 維持原本的音量，或調成固定的音量；`peak` 只有剪輯單段聲音時才有。 */
export function VolumeField({ value, disabled, hint, label = '音量', original = '維持原本的音量', peak = false, onChange }: {
  value: VolumeChoice;
  disabled: boolean;
  /** 選了統一音量之後的說明。 */
  hint: string;
  label?: string;
  /** 不統一音量時的選項名稱。 */
  original?: string;
  peak?: boolean;
  onChange: (value: VolumeChoice) => void;
}) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      <select className="field__input" value={value} disabled={disabled}
        onChange={({ currentTarget }) => onChange(currentTarget.value === 'original' || currentTarget.value === 'peak' ? currentTarget.value : Number(currentTarget.value))}>
        <option value="original">{original}</option>
        {peak && <option value="peak">調到最大，但不破音</option>}
        {LOUDNESS_TARGETS.map((target) => <option key={target.value} value={target.value}>統一音量：{target.label}（{target.value} LUFS）</option>)}
      </select>
      {typeof value === 'number' && <span className="field__hint">適合{LOUDNESS_TARGETS.find((target) => target.value === value)!.use}。{hint}</span>}
    </label>
  );
}
