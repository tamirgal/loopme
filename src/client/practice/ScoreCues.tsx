import { useState, type FormEvent } from 'react';
import { fmtPrecise, parseTimeInput } from '../../shared/practice';
import type { ScoreChange, ScoreNote } from '../../shared/score';
import { ScoreIconButton } from './ScoreIconButton';
import { displayCueText } from './cueText';

type Kind = NonNullable<ScoreNote['cue']>['kind'];
const label = { chord: 'Chord symbol', text: 'Text cue' };

export function ChordLabel({ text, staff = false }: { text: string; staff?: boolean }) {
  if (text.endsWith('?') && /^[A-G]/.test(text)) {
    const label = text.slice(0, -1);
    return <><ChordLabel text={label} staff={staff} />{staff
      ? <tspan className="sc-chord-quality"><title>Uncertain chord</title>?</tspan>
      : <sup title="Uncertain chord" className="sc-chord-quality">?</sup>}</>;
  }
  const match = /^([A-G][♭♯b#]{0,2})([^/]*)(\/[A-G][♭♯b#]{0,2})?$/u.exec(text);
  if (!match) return text;
  const [, root, quality, bass] = match;
  if (!/^(?:maj|min|dim|aug|sus|add|alt|no|m|M|[\d(+\-−♭♯#bΔø°])/u.test(quality)) return text;
  const minor = /^(?:minor|min|m(?!aj)|[-−])/u.exec(quality)?.[0] ?? '';
  const suffix = quality.slice(minor.length);
  return <>{root}{minor}{suffix && (staff ? <tspan className="sc-chord-quality">{suffix}</tspan>
    : <sup className="sc-chord-quality">{suffix}</sup>)}{bass}</>;
}

export function currentScoreCues(cues: ScoreNote[], position: number, end: number) {
  const active: Partial<Record<Kind, ScoreNote>> = {};
  for (const event of cues) {
    if (event.cue && event.at <= position) active[event.cue.kind] = event;
  }
  for (const kind of ['chord', 'text'] as const) {
    if (position >= Math.min(active[kind]?.release ?? end, end)) delete active[kind];
  }
  return active;
}

export function CueReadout({ cues, position, end }: { cues: ScoreNote[]; position: number; end: number }) {
  if (!cues.length) return null;
  const active = currentScoreCues(cues, position, end);
  return <div key={(active.chord?.id ?? '') + (active.text?.id ?? '')} className="sc-cue-readout" role="group" aria-label="Current chord and text">
    <strong>{active.chord?.cue && <ChordLabel text={displayCueText(active.chord.cue.text)} />}</strong>
    <span>{active.text?.cue && displayCueText(active.text.cue.text)}</span>
  </div>;
}

type Draft = { original?: ScoreNote; kind: Kind; text: string; start: string; end: string };

export function CueEditor({ cues, start, end, position, write, visit }: {
  cues: ScoreNote[]; start: number; end: number; position: () => number;
  visit: (ms: number, play?: boolean) => void;
  write: (changes: ScoreChange[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  function open(kind: Kind, existing?: ScoreNote) {
    const at = Math.min(position(), end - 1);
    const event = existing ?? cues.find(n => n.at === at && n.cue?.kind === kind);
    setDraft({ kind, original: event, text: event?.cue?.text ?? '', start: fmtPrecise(event?.at ?? at),
      end: event?.release == null ? '' : fmtPrecise(event.release) });
    setError('');
  }
  async function commit(remove = false) {
    if (!draft || busy) return;
    const at = parseTimeInput(draft.start);
    const release = draft.end.trim() ? parseTimeInput(draft.end) : null;
    if (!remove && (at === null || at < start || at >= end)) {
      setError('Choose a start inside this loop.'); return;
    }
    if (!remove && draft.end.trim() && (release === null || release <= at! || release > end)) {
      setError('Choose an end after the start and within this loop.'); return;
    }
    const id = draft.original?.id ?? crypto.randomUUID();
    setBusy(true);
    try {
      await write([{ id, expected: draft.original ?? null, change: remove ? null :
        { at: at!, release, midi: null, cue: { kind: draft.kind, text: draft.text.trim() } } }]);
      setDraft(null);
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save this cue.'); }
    finally { setBusy(false); }
  }
  function submit(e: FormEvent) { e.preventDefault(); void commit(); }
  return <section className="sc-cue-editor" aria-label="Chords and text">
    <div className="sc-cue-tools"><strong>Chords &amp; text</strong>
      <button type="button" disabled={busy} aria-label="Add chord symbol" onClick={() => open('chord')}>+ Chord</button>
      <button type="button" disabled={busy} aria-label="Add text cue" onClick={() => open('text')}>+ Text</button>
    </div>
    {cues.length > 0 && <div className="sc-cue-list" aria-label="Saved cues">{cues.map(n => n.cue &&
      <button type="button" key={n.id} aria-label={'Edit ' + label[n.cue.kind].toLowerCase() + ': ' + displayCueText(n.cue.text)}
        aria-pressed={draft?.original?.id === n.id} disabled={busy} title="Click to seek · Double-click to play"
        onClick={() => { open(n.cue!.kind, n); visit(n.at); }} onDoubleClick={() => visit(n.at, true)}>
        <time>{fmtPrecise(n.at)}</time><span>{displayCueText(n.cue.text)}</span>
      </button>)}</div>}
    {draft && <form className="sc-cue-form" onSubmit={submit}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) setDraft(null); } }}>
      <label className="sc-cue-content">{label[draft.kind]}
        <input autoFocus={!draft.original} key={draft.original?.id ?? draft.kind} value={draft.text} required maxLength={240}
          placeholder={draft.kind === 'chord' ? 'Dm7♭5' : 'Let the bass ring'}
          onChange={e => setDraft({ ...draft, text: e.target.value })} /></label>
      <label>Start<input aria-label="Cue start" value={draft.start} onChange={e => setDraft({ ...draft, start: e.target.value })} /></label>
      <label>End<input aria-label="Cue end" value={draft.end} placeholder={draft.kind === 'chord' ? 'Next chord' : 'Next text cue'}
        onChange={e => setDraft({ ...draft, end: e.target.value })} /></label>
      <div className="sc-cue-actions">
        <button type="submit" disabled={busy || !draft.text.trim()}>Save cue</button>
        <ScoreIconButton icon="clear" label="Cancel cue edit" disabled={busy} onClick={() => setDraft(null)} />
        {draft.original && <ScoreIconButton icon="trash" label="Delete cue" disabled={busy} onClick={() => void commit(true)} />}
      </div>
      {error && <span role="alert">{error}</span>}
    </form>}
  </section>;
}
