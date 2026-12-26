import { useState } from 'react';
import { EQ_BANDS, EQ_LIMIT_DB, toneName, TONES, type Tone } from '../lib/equalizer';

const amount = (db: number) => (db > 0 ? `+${db}` : db < 0 ? `−${-db}` : '0');

/** 收合時的一句話，例如「低音加強」或「低音 +6，高音 −2」。 */
export function toneText(tone: Tone): string {
  const named = toneName(tone);
  if (named) return named.label;
  const changes = tone.flatMap((db, band) => (db ? [`${EQ_BANDS[band]!.label} ${amount(db)}`] : []));
  return changes.length > 2 ? '自己調整' : changes.join('，');
}

/** 選一組常用的，或一段一段自己調。 */
export function ToneFields({ tone, disabled, onChange }: { tone: Tone; disabled: boolean; onChange: (tone: Tone) => void }) {
  const named = toneName(tone);
  /** 自己調的那一組留著，切到「維持原本」比較以後還回得來。 */
  const [own, setOwn] = useState<Tone | null>(null);
  const custom = named ? own : tone;

  function slide(band: number, db: number) {
    const next = tone.map((each, index) => (index === band ? db : each)) as unknown as Tone;
    setOwn(toneName(next) ? null : next);
    onChange(next);
  }

  return (
    <>
      <label className="field">
        <span className="field__label">效果</span>
        <select className="field__input" value={named?.id ?? 'own'} disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value === 'own' ? custom! : TONES.find(({ id }) => id === event.currentTarget.value)!.tone)}>
          {TONES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          {custom && <option value="own">自己調整</option>}
        </select>
      </label>
      <div className="tone-bands">
        {EQ_BANDS.map(({ label, hz }, band) => (
          <label key={label} className="tone-band">
            <span className="field__label">{label}</span>
            <input type="range" min={-EQ_LIMIT_DB} max={EQ_LIMIT_DB} step={1} value={tone[band]} disabled={disabled}
              aria-label={`${label}（${hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`}）`} aria-valuetext={`${amount(tone[band]!)} dB`}
              onChange={(event) => slide(band, event.currentTarget.valueAsNumber)} />
            <output className="muted">{amount(tone[band]!)} dB</output>
          </label>
        ))}
      </div>
      <p className="field__hint">播放時調整，馬上聽得到。調大之後會破音的話，整段會自動變小聲一點。</p>
    </>
  );
}
