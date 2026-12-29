import { useRef, useState, type Ref } from 'react';
import { useAnchoredDialog } from './useAnchoredDialog';
import type { ScoreTempo } from '../../shared/scoreTempo';

const display = (value: number) => String(Number(value.toFixed(2)));

function EditableNumber({ value, label, disabled, change, inputRef }: {
  value: number; label: string; disabled: boolean; change: (value: number) => void; inputRef?: Ref<HTMLInputElement>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input ref={inputRef} type="text" inputMode="decimal" aria-label={label} disabled={disabled}
    value={draft ?? display(value)}
    style={{ width: Math.min(7, Math.max(2, (draft ?? display(value)).length)) + 'ch' }}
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
  const percentageInput = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useAnchoredDialog(menu, anchor);

  function closeMenu(focus: boolean) {
    menu.current?.close();
    setAnchor(null);
    if (focus) trigger.current?.focus({ preventScroll: true });
  }

  return <div className="pr-rate" role="group" aria-label="Playback speed and tempo">
    {tempo && <div className="pr-rate-values">
      <div className="pr-tempo" title={tempo.variable ? 'Estimated average tempo from variable bar timings' : 'Estimated tempo from bar timings'}>
        <span aria-hidden="true">♩ ≈</span>
        <EditableNumber value={Math.round(tempo.bpm * rate)} label="Estimated current BPM" disabled={disabled}
          change={bpm => setSpeed(bpm / tempo.bpm)} />
      </div>
      {rate !== 1 && <small className="pr-tempo-original">Original ≈ {Math.round(tempo.bpm)}</small>}
    </div>}
    <div className="pr-rate-detail">
      <button type="button" aria-label="Slower" title="Decrease playback speed"
        disabled={disabled || !rates.some(r => r < rate)} onClick={() => stepSpeed(-1)}>−</button>
      <label className="pr-rate-percent">
        <EditableNumber inputRef={percentageInput} value={rate * 100} label="Playback speed percentage" disabled={disabled}
          change={percent => setSpeed(percent / 100)} />
        <span aria-hidden="true">%</span>
      </label>
      <button type="button" ref={trigger} className="pr-rate-presets" aria-label="Speed presets"
        aria-haspopup="dialog" aria-expanded={!!anchor} disabled={disabled} onClick={event => {
          if (menu.current?.open) closeMenu(false);
          else { setAnchor(event.currentTarget); menu.current?.show(); }
        }}>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
          <path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button type="button" aria-label="Faster" title="Increase playback speed"
        disabled={disabled || !rates.some(r => r > rate)} onClick={() => stepSpeed(1)}>+</button>
    </div>
    <dialog ref={menu} className="pr-share-dialog pr-passage-dialog pr-speed-dialog" aria-label="Playback speed presets"
      onClose={() => setAnchor(null)} onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); }
      }}>
      <div className="pr-speed-options">
        {rates.map(r => <button key={r} type="button" aria-pressed={r === rate}
          onClick={() => { closeMenu(true); setSpeed(r); }}>{display(r * 100)}%</button>)}
      </div>
      <button className="pr-custom-speed" type="button" onClick={() => {
        closeMenu(false); percentageInput.current?.focus();
      }}>Custom…</button>
    </dialog>
  </div>;
}
