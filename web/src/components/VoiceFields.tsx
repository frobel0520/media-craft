import { useState } from 'react';
import { ECHO_GAP_SEC, MAX_GAP_SEC, maxAmount, MIN_GAP_SEC, SPACES, tailSeconds, type Space, type SpaceId } from '../lib/space';
import { VOICE_LIMIT, voiceName, VOICES, type Voice } from '../lib/voice';

const amount = (steps: number) => (steps > 0 ? `+${steps}` : steps < 0 ? `−${-steps}` : '0');

/** 收合時的一句話，例如「機器人」或「高低 +3，粗細 −2」。 */
export const voiceText = (voice: Voice): string => (
  voiceName(voice)?.label.replace(/（.*/, '') ?? [voice.pitch !== 0 && `高低 ${amount(voice.pitch)}`, voice.throat !== 0 && `粗細 ${amount(voice.throat)}`].filter(Boolean).join('，')
);

const SLIDERS = [
  { key: 'pitch', label: '聲音高低', low: '低', high: '高' },
  { key: 'throat', label: '嗓音粗細', low: '粗', high: '細' },
] as const;

/** 選一種聲音，或自己調高低與粗細。 */
export function VoiceFields({ voice, disabled, hint = '', onChange }: { voice: Voice; disabled: boolean; hint?: string; onChange: (voice: Voice) => void }) {
  const named = voiceName(voice);
  /** 自己調的那一組留著，換成別的聽聽看以後還回得來。 */
  const [own, setOwn] = useState<Voice | null>(null);
  const custom = named ? own : voice;

  function slide(change: Partial<Voice>) {
    const next = { ...voice, ...change };
    setOwn(voiceName(next) ? null : next);
    onChange(next);
  }

  return (
    <>
      <label className="field">
        <span className="field__label">變成</span>
        <select className="field__input" value={named?.id ?? 'own'} disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value === 'own' ? custom! : VOICES.find(({ id }) => id === event.currentTarget.value)!.voice)}>
          {VOICES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          {custom && <option value="own">自己調整</option>}
        </select>
      </label>
      {voice.style === 'plain' && (
        <div className="tone-bands">
          {SLIDERS.map(({ key, label, low, high }) => (
            <label key={key} className="tone-band">
              <span className="field__label">{label}</span>
              <input type="range" min={-VOICE_LIMIT} max={VOICE_LIMIT} step={1} value={voice[key]} disabled={disabled}
                aria-valuetext={voice[key] === 0 ? '維持原本' : `${voice[key] > 0 ? high : low} ${Math.abs(voice[key])}`}
                onChange={(event) => slide({ [key]: event.currentTarget.valueAsNumber })} />
              <output className="muted">{amount(voice[key])}</output>
            </label>
          ))}
        </div>
      )}
      <p className="field__hint">{hint}適合只有說話的錄音，有音樂時音樂也會跟著變。熟悉的人可能還是認得出來，不要只靠變聲隱藏身分。</p>
    </>
  );
}

export const spaceText = (space: Space | null): string => (space ? space.id === 'echo' ? '回音' : SPACES.find(({ id }) => id === space.id)!.label : '不加');

/** 加上回音，或像在某個地方說話、唱歌。`tail` 說明結尾的餘音怎麼處理。 */
export function SpaceFields({ space, disabled, tail, onChange }: { space: Space | null; disabled: boolean; tail?: string; onChange: (space: Space | null) => void }) {
  return (
    <>
      <label className="field">
        <span className="field__label">像在哪裡</span>
        <select className="field__input" value={space?.id ?? ''} disabled={disabled}
          onChange={(event) => {
            const chosen = SPACES.find(({ id }) => id === (event.currentTarget.value as SpaceId));
            onChange(chosen ? { id: chosen.id, amount: chosen.amount, gapSec: space?.gapSec ?? ECHO_GAP_SEC } : null);
          }}>
          <option value="">不加</option>
          {SPACES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>
      {space && (
        <div className="tone-bands">
          <label className="tone-band">
            <span className="field__label">大小聲</span>
            <input type="range" min={5} max={maxAmount(space.id)} step={5} value={space.amount} disabled={disabled} aria-valuetext={`${space.amount}%`}
              onChange={(event) => onChange({ ...space, amount: event.currentTarget.valueAsNumber })} />
            <output className="muted">{space.amount}%</output>
          </label>
          {space.id === 'echo' && (
            <label className="tone-band">
              <span className="field__label">間隔</span>
              <input type="range" min={MIN_GAP_SEC} max={MAX_GAP_SEC} step={0.05} value={space.gapSec} disabled={disabled} aria-valuetext={`${space.gapSec.toFixed(2)} 秒`}
                onChange={(event) => onChange({ ...space, gapSec: event.currentTarget.valueAsNumber })} />
              <output className="muted">{space.gapSec.toFixed(2)} 秒</output>
            </label>
          )}
        </div>
      )}
      {space && <p className="field__hint">{tail ?? `結尾會多留 ${tailSeconds(space).toFixed(1)} 秒，讓餘音慢慢消失。播放時調整，馬上聽得到。`}</p>}
    </>
  );
}
