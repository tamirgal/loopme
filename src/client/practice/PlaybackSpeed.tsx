import { useState } from 'react';
import type { ScoreTempo } from '../../shared/scoreTempo';

const display = (value: number) => String(Number(value.toFixed(2)));

function EditableNumber({ value, label, disabled, change }: {
  value: number; label: string; disabled: boolean; change: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input type="text" inputMode="decimal" aria-label={label} disabled={disabled}
    value={draft ?? display(value)}
    onFocus={event => { setDraft(display(value)); event.target.select(); }}
    onChange={event => setDraft(event.target.value)}
    onBlur={() => {
      if (draft !== null && /^\d+(?:[.,]\d+)?$/.test(draft.trim())) {
        const number = Number(draft.replace(',', '.'));
        if (Number.isFinite(number) && number > 0 && number !== Number(display(value))) change(number);
      }
      setDraft(null);
    }}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
      if (event.key === 'Escape') { event.preventDefault(); setDraft(null); }
    }} />;
}

export function PlaybackSpeed({ rate, rates, tempo, disabled, setSpeed, stepSpeed }: {
  rate: number; rates: number[]; tempo: ScoreTempo | null; disabled: boolean;
  setSpeed: (rate: number) => void; stepSpeed: (direction: 1 | -1) => void;
}) {
  return <div className="pr-rate" role="group" aria-label="Playback speed and tempo">
    <button type="button" aria-label="Slower" title="Decrease playback speed"
      disabled={disabled || !rates.some(r => r < rate)} onClick={() => stepSpeed(-1)}>−</button>
    <div className="pr-rate-values">
      {tempo && <div className="pr-tempo" title={tempo.variable ? 'Estimated average tempo from variable bar timings' : 'Estimated tempo from bar timings'}>
        <span aria-hidden="true">♩ ≈</span>
        <EditableNumber value={Math.round(tempo.bpm * rate)} label="Estimated current BPM" disabled={disabled}
          change={bpm => setSpeed(bpm / tempo.bpm)} />
      </div>}
      <div className="pr-rate-detail">
        <div className="pr-rate-percent">
          <EditableNumber value={rate * 100} label="Playback speed percentage" disabled={disabled}
            change={percent => setSpeed(percent / 100)} />
          <span aria-hidden="true">%</span>
        </div>
        <label className="pr-rate-presets" title="Speed presets">
          <select aria-label="Playback speed" value={rate} onChange={event => setSpeed(Number(event.target.value))}
            disabled={disabled} data-testid="speed">
            {!rates.includes(rate) && <option value={rate}>{display(rate * 100)}%</option>}
            {rates.map(r => <option key={r} value={r}>{display(r * 100)}%</option>)}
          </select>
          <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
            <path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </label>
      </div>
      {tempo && rate !== 1 && <small className="pr-tempo-original">Original ≈ {Math.round(tempo.bpm)}</small>}
    </div>
    <button type="button" aria-label="Faster" title="Increase playback speed"
      disabled={disabled || !rates.some(r => r > rate)} onClick={() => stepSpeed(1)}>+</button>
  </div>;
}
