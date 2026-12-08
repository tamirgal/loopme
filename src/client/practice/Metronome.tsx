import { useEffect, useId, useRef, useState } from 'react';
import { MAX_BEATS, MAX_BPM, MIN_BEATS, MIN_BPM, type MetronomeSettings } from '../../shared/metronome';
import { metronome, useMetronome } from './metronomeEngine';

/**
 * Top-bar metronome (Practice landing, player and library). Stopped: one button that opens the panel. Running: the bar
 * itself shows the tempo being heard, a beat pulse and a one-tap Stop — so closing the panel to read notes never hides
 * that it is ticking. The panel is a non-modal popover on desktop and a bottom sheet under 640px.
 */
export function MetronomeControl() {
  const m = useMetronome();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const close = (refocus: boolean) => { setOpen(false); if (refocus) trigger.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const accented = m.running && m.beat >= 0 && m.settings.accents[m.beat];
  return (
    <div className={`pr-metro${m.running ? ' running' : ''}`} ref={root} data-testid="metronome">
      <button ref={trigger} type="button" className="pr-metro-btn" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? panelId : undefined}
        data-testid="metronome-toggle" onClick={() => setOpen((o) => !o)}
        aria-label={m.running ? `Metronome, ticking at ${m.bpm} BPM. ${open ? 'Close' : 'Open'} settings` : `Metronome. ${open ? 'Close' : 'Open'} settings`}>
        <MetronomeIcon running={m.running} beat={m.beat} bar={m.bar} beats={m.settings.beats} accented={!!accented} />
        <span className="pr-metro-lbl">Metronome</span>
        {m.running && <span className="pr-metro-bpm" data-testid="metronome-bpm"><b>{m.bpm}</b> BPM</span>}
      </button>
      {m.running && (
        <button type="button" className="pr-metro-stop" data-testid="metronome-stop" onClick={() => metronome.stop()} aria-label="Stop metronome">
          <span aria-hidden="true">■</span> Stop
        </button>
      )}
      {open && <div className="pr-metro-scrim" aria-hidden="true" onClick={() => close(false)} />}
      {open && <Panel id={panelId} onClose={() => close(true)} />}
    </div>
  );
}

/**
 * Mechanical metronome glyph in currentColor: tapered case, base, slanted pendulum with a sliding weight. While running
 * the pendulum swings to alternate sides on every beat event (the element is re-keyed per beat, which restarts the CSS
 * animation); reduced motion keeps the side change but drops the swing. Accent = larger + amber weight, as the dot was.
 */
function MetronomeIcon({ running, beat, bar, beats, accented }: { running: boolean; beat: number; bar: number; beats: number; accented: boolean }) {
  const side = running && beat >= 0 ? ((bar * beats + beat) % 2 === 0 ? 'l' : 'r') : 'rest';
  return (
    <span className={`pr-metro-ico${running ? ' beat' : ''}${accented ? ' acc' : ''}`} data-beat={running ? beat : undefined} data-side={side} aria-hidden="true"
      key={running ? `${bar}:${beat}` : 'idle'}>
      <svg viewBox="0 0 24 24" width="20" height="20" focusable="false">
        <path className="pr-mi-case" d="M9 3h6l4.5 15h-15z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
        <rect x="2.5" y="18.5" width="19" height="3.2" rx="1" fill="currentColor" />
        <g className="pr-mi-arm">
          <line x1="12" y1="18" x2="12" y2="4.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <rect className="pr-mi-weight" x="9.6" y="7.6" width="4.8" height="3.4" rx=".8" fill="currentColor" />
        </g>
      </svg>
    </span>
  );
}

/** A whole-number field: a draft while typing, committed on Enter/blur, Esc reverts, ↑/↓ step (Shift = 5). */
function NumField({ label, value, min, max, onCommit, step = 1, testId, width = 64, suffix }: {
  label: string; value: number; min: number; max: number; onCommit: (n: number) => void; step?: number; testId?: string; width?: number; suffix?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const shown = draft ?? String(value);
  const bad = draft !== null && !(/^\d+$/.test(draft.trim()) && Number(draft) >= min && Number(draft) <= max);
  const commit = () => {
    if (draft === null) return;
    if (!bad) onCommit(Number(draft.trim()));
    setDraft(null);
  };
  return (
    <span className="pr-mfield">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="text" inputMode="numeric" pattern="[0-9]*" autoComplete="off" value={shown} data-testid={testId} style={{ width }}
        aria-invalid={bad} aria-describedby={bad ? `${id}-e` : undefined}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commit(); }
          else if (e.key === 'Escape' && draft !== null) { e.preventDefault(); e.stopPropagation(); setDraft(null); }
          else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const base = bad || draft === null ? value : Number(draft);
            const n = Math.min(max, Math.max(min, base + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 5 : 1)));
            setDraft(null); onCommit(n);
          }
        }} />
      {suffix && <span className="pr-mfield-sfx">{suffix}</span>}
      {bad && <span id={`${id}-e`} className="pr-mfield-err" role="alert">{min}–{max}</span>}
    </span>
  );
}

function Panel({ id, onClose }: { id: string; onClose: () => void }) {
  const m = useMetronome();
  const s: MetronomeSettings = m.settings;
  const first = useRef<HTMLButtonElement>(null);
  const [tapped, setTapped] = useState<number | null | undefined>(undefined);   // undefined = no tap yet; null = first tap of a run
  useEffect(() => { first.current?.focus({ preventScroll: true }); }, []);
  const set = (p: Partial<MetronomeSettings>) => metronome.update(p);
  const t = s.trainer;

  return (
    <div id={id} className="pr-metro-panel" role="dialog" aria-label="Metronome" data-testid="metronome-panel"
      // The page's own shortcuts (Space = play, arrows = skim, digits = recall …) must not hear keys meant for this panel.
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } else if (e.key !== 'Tab') e.stopPropagation(); }}>
      <div className="pr-metro-head">
        <h2>Metronome</h2>
        <button type="button" className="pr-metro-x" onClick={onClose} aria-label="Close metronome panel" data-testid="metronome-close">Close</button>
      </div>

      <button ref={first} type="button" className={`pr-primary pr-metro-go${m.running ? ' on' : ''}`} data-testid="metronome-start"
        onClick={() => metronome.toggle()} aria-pressed={m.running} aria-busy={m.starting}>
        {m.running ? '■ Stop metronome' : m.starting ? 'Starting audio…' : '▶ Start metronome'}
      </button>
      {m.error && <p className="pr-error pr-metro-err" role="alert" data-testid="metronome-error">{m.error}</p>}
      <p className="pr-fine pr-metro-note" role="status" data-testid="metronome-note">
        {m.stoppedBy === 'video' ? 'Stopped because the video started playing.' : m.running ? 'Any video is paused where it was. Playing a video stops the metronome.' : 'Starting pauses a playing video; playing a video stops the metronome.'}
      </p>

      <fieldset className="pr-mset">
        <legend>Tempo</legend>
        <div className="pr-mrow">
          <button type="button" onClick={() => metronome.nudge(-1)} aria-label="Slower by 1 BPM" data-testid="metronome-minus" disabled={s.bpm <= MIN_BPM}>−</button>
          <NumField label={m.running && t.enabled ? 'Start BPM' : 'BPM'} value={s.bpm} min={MIN_BPM} max={MAX_BPM} testId="metronome-bpm-input" onCommit={(n) => set({ bpm: n })} width={72} />
          <button type="button" onClick={() => metronome.nudge(1)} aria-label="Faster by 1 BPM" data-testid="metronome-plus" disabled={s.bpm >= MAX_BPM}>+</button>
          <button type="button" className="pr-metro-tap" data-testid="metronome-tap"
            onClick={() => { const b = metronome.tap(); setTapped(b); }}>Tap tempo</button>
        </div>
        <p className="pr-fine" role="status" data-testid="metronome-tapnote">{tapped === null ? 'Tap again to set the tempo' : tapped !== undefined && tapped === s.bpm ? `Tempo set to ${tapped} BPM` : 'Tap along with the music — silent; it only sets the tempo. A pause of 4 s starts over.'}</p>
        {m.running && t.enabled && <p className="pr-fine pr-metro-live" data-testid="metronome-live">Now {m.bpm} BPM (started at {s.bpm}{m.bpm >= t.target ? `, holding ${t.target}` : ''})</p>}
      </fieldset>

      <fieldset className="pr-mset">
        <legend>Bar and accents</legend>
        <div className="pr-mrow">
          <button type="button" onClick={() => set({ beats: s.beats - 1 })} disabled={s.beats <= MIN_BEATS} aria-label="Fewer beats per bar" data-testid="metronome-beats-minus">−</button>
          <span className="pr-mbeats" data-testid="metronome-beats" aria-live="polite">{s.beats} beat{s.beats === 1 ? '' : 's'} per bar</span>
          <button type="button" onClick={() => set({ beats: s.beats + 1 })} disabled={s.beats >= MAX_BEATS} aria-label="More beats per bar" data-testid="metronome-beats-plus">+</button>
        </div>
        <div className="pr-mbeatrow" role="group" aria-label="Accent on each beat">
          {s.accents.map((on, i) => {
            const cur = m.running && m.beat === i;
            return (
              <button key={i} type="button" aria-pressed={on} aria-current={cur ? 'step' : undefined} data-testid="metronome-beat" data-accent={on ? '1' : '0'} data-current={cur ? '1' : '0'}
                className={`pr-mbeat${on ? ' acc' : ''}${cur ? ' cur' : ''}`} aria-label={`Beat ${i + 1}, ${on ? 'accented' : 'no accent'}`}
                onClick={() => set({ accents: s.accents.map((a, j) => (j === i ? !a : a)) })}>
                <b>{i + 1}</b><i aria-hidden="true">{on ? '●' : '○'}</i>
              </button>
            );
          })}
        </div>
        <p className="pr-fine">Tap a beat to switch its accent on or off — any beats, or none.</p>
      </fieldset>

      <fieldset className="pr-mset">
        <legend>Volume</legend>
        <label className="pr-mvol"><span className="pr-sr">Metronome volume</span>
          <input type="range" min={0} max={100} step={1} value={Math.round(s.volume * 100)} data-testid="metronome-volume" aria-valuetext={`${Math.round(s.volume * 100)} percent`}
            onChange={(e) => set({ volume: Number(e.target.value) / 100 })} />
          <output>{Math.round(s.volume * 100)}%</output></label>
      </fieldset>

      <fieldset className="pr-mset">
        <legend>Speed trainer</legend>
        <label className="pr-mcheck"><input type="checkbox" checked={t.enabled} data-testid="metronome-trainer" onChange={(e) => set({ trainer: { ...t, enabled: e.target.checked } })} /> Speed up automatically</label>
        {t.enabled && (
          <>
            <div className="pr-mrow wrap">
              <NumField label="Add" value={t.step} min={1} max={100} suffix="BPM" testId="trainer-step" onCommit={(n) => set({ trainer: { ...t, step: n } })} />
              <NumField label="every" value={t.everyBars} min={1} max={99} suffix={t.everyBars === 1 ? 'bar' : 'bars'} testId="trainer-bars" onCommit={(n) => set({ trainer: { ...t, everyBars: n } })} />
              <NumField label="up to" value={t.target} min={MIN_BPM} max={MAX_BPM} suffix="BPM" testId="trainer-target" onCommit={(n) => set({ trainer: { ...t, target: n } })} width={72} />
            </div>
            <p className="pr-fine" data-testid="trainer-summary">
              {s.bpm >= t.target ? `Start (${s.bpm}) is already at the target, so the tempo will hold.` : `${s.bpm} → ${t.target} BPM: +${t.step} every ${t.everyBars} bar${t.everyBars === 1 ? '' : 's'}, on beat one, then it holds. The start tempo is kept for next time.`}
            </p>
          </>
        )}
      </fieldset>
    </div>
  );
}
