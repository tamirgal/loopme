import { useMemo, useState } from 'react';
import { fmtPrecise, parseTimeInput } from '../../shared/practice';
import { activeEvents, isPitched, noteLabel, noteOrder, timedEvents, type BeatArrangement, type ScoreChange, type ScoreNote, type SelectionCommand } from '../../shared/score';
import { barGridPoints, barSpans, beatSubdivisions, meterBeats, meters, notationSpans, onsetTimes, pickupGrid, quantizeBar, rhythmNames, suggestedPickupSlots, type BarMarker, type BarSetting, type BarSpan } from '../../shared/scoreBars';
import { ScoreIconButton } from './ScoreIconButton';
import { BarStaff } from './BarStaff';
import { closestTimingPoint } from './scoreTimingPreferences';

export function BarEditor({ markers, notes, cues, start, end, position, playhead, noteSnapPoints, selected, selectedMarker, selectMarker, visit, keySignature, seek, write, rollSelection, multi }: {
  markers: BarMarker[]; notes: ScoreNote[]; cues: ScoreNote[]; start: number; end: number; position: () => number; playhead: number;
  noteSnapPoints: number[];
  selected?: ScoreNote; selectedMarker: string; selectMarker: (id: string) => void;
  visit: (marker: BarMarker, play?: boolean) => void;
  keySignature: string; seek: (at: number) => void; write: (changes: ScoreChange[] | SelectionCommand) => Promise<void>;
  rollSelection: string[]; multi: boolean;
}) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const marker = markers.find(item => item.id === selectedMarker);
  const spans = useMemo(() => barSpans(markers, start, end), [markers, start, end]);
  const span = spans.find(item => item.marker.id === marker?.id);
  const timed = useMemo(() => timedEvents(notes, end), [notes, end]);
  const previewSpans = useMemo(() => notationSpans(markers, start, end, timed, cues), [markers, start, end, timed, cues]);
  const currentSpan = previewSpans.find(item => item.marker.at <= playhead && playhead < item.end);
  const first = markers.find(item => item.at >= start && item.at < end);
  const pickupSpan = previewSpans[0]?.pickup ? previewSpans[0] : undefined;
  const pickup = pickupSpan ? first?.bar.pickup : undefined;
  const leadIn = first ? notes.filter(note => isPitched(note) && note.at >= start && note.at < first.at) : [];
  const pickupStart = selected && leadIn.some(note => note.id === selected.id)
    ? selected.at : leadIn.reduce((at, note) => Math.min(at, note.at), Infinity);
  const pickupLength = first && pickup ? pickupGrid(first.bar.meter) : undefined;
  const recentStarts = [...new Set(markers.map(item => item.at))].slice(-11);
  const lastStart = recentStarts.at(-1);
  const average = lastStart !== undefined && recentStarts.length > 1
    ? Math.round((lastStart - recentStarts[0]) / (recentStarts.length - 1)) : 0;
  const estimate = lastStart !== undefined && average ? lastStart + average : null;
  let nextStart = estimate;
  if (marker && marker.at === lastStart && estimate !== null && noteSnapPoints.length) {
    const halfBeat = average / (2 * meterBeats(marker.bar.meter).beats);
    const nearby = noteSnapPoints.filter(at => at > marker.at && at < end && Math.abs(at - estimate) <= halfBeat);
    nextStart = closestTimingPoint(nearby, estimate) ?? estimate;
  }
  const atPlayhead = markers.find(item => item.at === playhead);
  async function save(time: number, bar: BarSetting | null, original?: BarMarker, jump?: 'barline' | number) {
    if (pending) return;
    setPending(true);
    setError('');
    const id = original?.id ?? crypto.randomUUID();
    const parkedAt = Math.round(position());
    try {
      await write([{ id, expected: original ?? null, change: bar ? { at: time, midi: null, release: null, bar } : null }]);
      // A completed save must not pull the playhead back after the user has already scrubbed.
      if (bar && jump === 'barline' && Math.round(position()) === parkedAt) {
        visit({ id, at: time, midi: null, release: null, bar });
      } else {
        selectMarker(bar ? id : '');
        if (bar && typeof jump === 'number' && Math.round(position()) === parkedAt) seek(jump);
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the barline.'); }
    finally { setPending(false); }
  }
  function add(at: number, jump = false) {
    const time = Math.max(start, Math.min(end, Math.round(at)));
    const existing = markers.find(item => item.at === time);
    if (existing) { visit(existing); return; }
    const previous = [...markers].reverse().find(item => item.at < time);
    void save(time, { meter: previous?.bar.meter ?? '4/4', tuplets: [] }, undefined, jump ? 'barline' : undefined);
  }
  function moveTime(text: string) {
    if (!marker) return;
    const time = parseTimeInput(text);
    if (time === null || time < start || time > end) { setError('Choose a time between the loop start and end.'); return; }
    if (marker.bar.pickup && time <= marker.bar.pickup.at) { setError('Place Bar 1 after the pickup start.'); return; }
    if (time !== marker.at) void save(time, marker.bar, marker, 'barline');
  }
  function addPickup() {
    if (!first || !Number.isFinite(pickupStart)) return;
    const next = markers.find(item => item.at > first.at && item.at <= end);
    const attacks = onsetTimes(timed, pickupStart, first.at).length;
    const slots = suggestedPickupSlots(pickupStart, first, next, attacks);
    void save(first.at, { ...first.bar, pickup: { at: pickupStart, slots } }, first, pickupStart);
  }
  return <section className="sc-bars" aria-label="Bars">
    <div className="sc-bar-actions">
      <strong>Bars</strong>
      <div>
        <button type="button" disabled={pending} onClick={() => add(position())}>{atPlayhead ? 'Select barline at playhead' : 'Barline at playhead'}</button>
        {!pickup && Number.isFinite(pickupStart) && <button type="button" disabled={pending} onClick={addPickup}>
          {pickupSpan ? 'Customize pickup' : 'Add pickup'}
        </button>}
        {pickup && first && selectedMarker === first.id && <ScoreIconButton icon="trash" label="Clear pickup settings" disabled={pending}
          onClick={() => void save(first.at, { ...first.bar, pickup: undefined }, first)} />}
        {selected && <ScoreIconButton icon="barline" label="Mark selected event as bar start"
          disabled={pending} onClick={() => add(selected.at)} />}
      </div>
    </div>
    {markers.length === 0 && <p>Mark two barlines to preview notation between them.</p>}
    {markers.length > 0 && <div className="sc-bar-markers" role="group" aria-label="Barlines">
      {pickupSpan && first && <button type="button" aria-label={'Seek to pickup at ' + fmtPrecise(pickupSpan.marker.at)}
        onClick={() => { selectMarker(first.id); seek(pickupSpan.marker.at); }}>
        Pickup <time>{fmtPrecise(pickupSpan.marker.at)}</time>
      </button>}
      {markers.map((item, i) => <button type="button" key={item.id} aria-pressed={marker?.id === item.id}
        aria-label={'Select barline ' + (i + 1) + ' at ' + fmtPrecise(item.at)}
        title="Click to seek · Double-click to play"
        onClick={() => { setError(''); visit(item); }} onDoubleClick={() => visit(item, true)}>
        {i + 1} <time>{fmtPrecise(item.at)}</time>
      </button>)}
    </div>}
    {pickup && first && pickupLength && selectedMarker === first.id && <div className="sc-bar-fields sc-pickup-fields">
      <form key={'pickup:' + pickup.at} onSubmit={e => {
        e.preventDefault();
        const at = parseTimeInput(String(new FormData(e.currentTarget).get('pickupStart')));
        if (at === null || at < start || at >= first.at) { setError('Choose a pickup start before Bar 1.'); return; }
        if (at !== pickup.at) void save(first.at, { ...first.bar, pickup: { ...pickup, at } }, first, at);
      }}>
        <label>Pickup start<input name="pickupStart" inputMode="decimal" aria-label="Pickup start" defaultValue={fmtPrecise(pickup.at)} required /></label>
        <ScoreIconButton icon="check" label="Save pickup start" disabled={pending} submit />
      </form>
      <label>Pickup length<select aria-label="Pickup length" disabled={pending}
        value={Math.min(pickup.slots, pickupLength.slots - 1)}
        onChange={e => void save(first.at, { ...first.bar, pickup: { ...pickup, slots: Number(e.target.value) } }, first)}>
        {Array.from({ length: pickupLength.slots - 1 }, (_, i) =>
          <option key={i + 1} value={i + 1}>{i + 1} {pickupLength.unit}{i > 0 ? 's' : ''}</option>)}
      </select></label>
    </div>}
    {marker && <div className="sc-bar-settings">
      <div className="sc-bar-fields">
        <form key={marker.id + ':' + marker.at} onSubmit={e => {
          e.preventDefault();
          moveTime(String(new FormData(e.currentTarget).get('time')));
        }}>
          <label>Barline time<input name="time" inputMode="decimal" aria-label="Barline time" defaultValue={fmtPrecise(marker.at)} required /></label>
          <ScoreIconButton icon="check" label="Save barline time" disabled={pending} submit />
        </form>
        {span && <label>Meter<select aria-label="Bar meter" value={marker.bar.meter} disabled={pending}
          onChange={e => void save(marker.at, { ...marker.bar, meter: e.target.value as BarSetting['meter'], tuplets: [] }, marker)}>
          {meters.map(meter => <option key={meter}>{meter}</option>)}
        </select></label>}
        <ScoreIconButton icon="trash" label="Delete barline" disabled={pending} onClick={() => void save(marker.at, null, marker)} />
      </div>
      {span ? <BeatSubdivisions bar={marker.bar} pending={pending} change={bar => void save(marker.at, bar, marker)} />
        : marker.at === lastStart && nextStart !== null && nextStart <= end
          ? <div className="sc-next-bar"><button type="button" disabled={pending} onClick={() => add(nextStart, true)}>Add next bar</button>
            <time>{fmtPrecise(nextStart)}</time></div>
          : <p>{marker.at >= end ? 'Loop end' : nextStart !== null && nextStart > end ? 'The estimated next bar starts after this loop.' : 'Add a later barline to close this bar.'}</p>}
    </div>}
    {previewSpans.length > 0 && <div className="sc-bar-preview" role="group" aria-label="Bar preview">
      {currentSpan ? <>
        <strong>Preview · {currentSpan.pickup ? 'Pickup' : 'Bar ' + currentSpan.number}</strong>
        <BarPreview key={currentSpan.marker.id} span={currentSpan} notes={notes} timed={timed} cues={cues} loopEnd={end} position={playhead}
          keySignature={keySignature} seek={seek} rollSelection={rollSelection} multi={multi}
          arrange={(ids, arrangement) => write({ ids, action: 'arrange', amount: 0, arrangement })} />
      </> : <p>Move the playhead between two barlines to preview a bar.</p>}
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function BeatSubdivisions({ bar, pending, change }: {
  bar: BarSetting; pending: boolean; change: (bar: BarSetting) => void;
}) {
  const { beats, compound } = meterBeats(bar.meter);
  if (compound) return null;
  return <div className="sc-bar-beats" role="group" aria-label="Beat subdivisions">
    {Array.from({ length: beats }, (_, i) =>
      <label key={i}>Beat {i + 1}<select aria-label={'Beat ' + (i + 1) + ' subdivision'} value={bar.tuplets[i] ?? 0} disabled={pending}
        onChange={e => {
          const choice = Number(e.target.value) as BarSetting['tuplets'][number];
          change({ ...bar, tuplets: Array.from({ length: beats }, (_, j) => j === i ? choice : bar.tuplets[j] ?? 0) });
        }}>
        {Object.entries(beatSubdivisions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>)}
  </div>;
}

function BarPreview({ span, notes, timed, cues, loopEnd, position, keySignature, seek, rollSelection, multi, arrange }: {
  span: BarSpan; notes: ScoreNote[]; timed: ReturnType<typeof timedEvents>; cues: ScoreNote[]; loopEnd: number;
  position: number; keySignature: string; seek: (at: number) => void;
  rollSelection: string[]; multi: boolean; arrange: (ids: string[], command: BeatArrangement) => Promise<void>;
}) {
  const rhythm = useMemo(() => quantizeBar(span, timed), [span, timed]);
  const [staffSelection, setStaffSelection] = useState<{ roll: string[]; ids: string[] }>();
  const onStaff = staffSelection?.roll === rollSelection;
  const ids = onStaff ? staffSelection.ids : rollSelection;
  const selected = notes.filter(note => ids.includes(note.id) && rhythm.parts.some(part => part.note?.id === note.id)).sort(noteOrder);
  const canEdit = selected.length > 0 && selected.length === ids.length && (onStaff || selected[0].at >= span.marker.at);
  function choose(id: string, extend: boolean) {
    let next = [id];
    if (extend || multi) next = ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];
    setStaffSelection({ roll: rollSelection, ids: next });
  }
  return <>
    <BarStaff span={span} rhythm={rhythm} cues={cues} position={position} selection={{ ids, choose }}
      active={activeEvents(notes, position, loopEnd)} keySignature={keySignature} seek={seek} />
    {canEdit && <BeatEdit
      key={JSON.stringify([span.marker.bar, selected.map(note => note.id)])}
      span={span} notes={selected} rhythm={rhythm} apply={command => arrange(ids, command)} />}
  </>;
}

function BeatEdit({ span, notes, rhythm, apply }: {
  span: BarSpan; notes: ScoreNote[]; rhythm: ReturnType<typeof quantizeBar>;
  apply: (command: BeatArrangement) => Promise<void>;
}) {
  const points = barGridPoints(span);
  const continuation = notes[0].at < span.marker.at;
  const first = Math.max(span.marker.at, notes[0].at);
  const nearest = points.reduce((best, point) => Math.abs(point.at - first) < Math.abs(best.at - first) ? point : best, points[0]);
  const [slot, setSlot] = useState(nearest.index);
  const [values, setValues] = useState(() => notes.map(note => rhythm.parts.find(part => part.note?.id === note.id)?.denominator ?? 8));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function assign() {
    setPending(true);
    setError('');
    try { await apply({ barId: span.marker.id, slot: continuation ? points[0].index : slot, values }); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change the beat assignment.'); }
    finally { setPending(false); }
  }
  return <details>
    <summary>Beat and length</summary>
    <form className="sc-beat-edit" onSubmit={e => { e.preventDefault(); void assign(); }}>
      <label>Start<select value={continuation ? points[0].index : slot} disabled={pending || continuation}
        onChange={e => setSlot(Number(e.target.value))}>
        {points.map(point => <option key={point.index} value={point.index}>Beat {point.beat}
          {point.subdivision > 0 ? ` + ${point.subdivision}/${point.count}` : ''}</option>)}
      </select></label>
      {notes.map((note, i) => <label key={note.id}>{noteLabel(note)}{note.at < span.marker.at ? ' continuation' : ''}
        <select aria-label={`Length of ${noteLabel(note)} ${i + 1}`} value={values[i]} disabled={pending}
          onChange={e => setValues(values.map((value, index) => index === i ? Number(e.target.value) : value))}>
          {Object.entries(rhythmNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></label>)}
      <button type="submit" disabled={pending}>Apply timing</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </details>;
}
