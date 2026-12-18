import { z } from 'zod';
import { barGridPoints, barMarkers, barNoteLength, barSchema, barSpanAt, notationSpans, rhythmNames } from './scoreBars';
import { findKey, keyAccidental } from './keySignature';

export const tuning = [64, 59, 55, 50, 45, 40] as const;
const natural = [0, 2, 4, 5, 7, 9, 11];
const letters = 'CDEFGAB';
export function writtenPitch(step: number, accidental: number) {
  const index = ((step % 7) + 7) % 7;
  const octave = 4 + Math.floor(step / 7);
  return { midi: 12 * (octave + 1) + natural[index] + accidental,
    name: letters[index] + ['♭', '', '♯'][accidental + 1] + octave };
}
export const pitchName = (midi: number) => ['C','D♭','D','E♭','E','F','G♭','G','A♭','A','B♭','B'][midi % 12] + (Math.floor(midi / 12) - 1);
const ms = z.int().nonnegative();
const pitchSchema = z.object({
  string: z.int().min(0).max(5).optional(), fret: z.int().min(0).max(24).optional(),
  step: z.int().min(-40).max(40).optional(), accidental: z.int().min(-1).max(1).optional(),
});
function validPitch(n: z.infer<typeof pitchSchema> & { midi: number | null }) {
  return (n.string === undefined ? n.fret === undefined : n.fret !== undefined && tuning[n.string] + n.fret === n.midi)
    && (n.step === undefined ? n.accidental === undefined : n.accidental !== undefined && writtenPitch(n.step, n.accidental).midi === n.midi);
}
export const maxGraceNotes = 8;
const graceNoteSchema = pitchSchema.extend({ midi: z.int().min(0).max(127) }).strict().refine(validPitch);
export type GraceNote = z.infer<typeof graceNoteSchema>;
export const noteSchema = z.object({
  id: z.uuid(), midi: z.int().min(0).max(127).nullable(), at: ms, release: ms.nullable(),
  bar: barSchema.optional(),
  keySignature: z.string().refine(value => !!findKey(value)).optional(),
  cue: z.object({ kind: z.enum(['chord', 'text']), text: z.string().trim().min(1).max(240) }).strict().optional(),
  grace: z.array(graceNoteSchema).min(1).max(maxGraceNotes).optional(),
  ...pitchSchema.shape,
}).strict().refine(n => (n.release === null || n.release > n.at)
  && (!n.bar || (!n.cue && !n.keySignature && n.midi === null && n.release === null && (!n.bar.pickup || n.bar.pickup.at < n.at)))
  && (!n.cue || n.midi === null)
  && (!n.keySignature || (!n.cue && n.midi === null && n.release === null))
  && (!n.grace || n.midi !== null) && validPitch(n));
export type ScoreNote = z.infer<typeof noteSchema>;
export type PitchedNote = ScoreNote & { midi: number };
export const isScoreNote = (note: ScoreNote) => !note.cue && !note.keySignature && !note.bar;
export const scoreKey = (score?: ScoreNote[]) => score?.find(note => note.keySignature);
export const isPitched = (note: ScoreNote): note is PitchedNote => note.midi !== null;
export const noteOrder = (a: ScoreNote, b: ScoreNote) => a.at - b.at || (a.midi ?? -1) - (b.midi ?? -1) || a.id.localeCompare(b.id);
export const noteLabel = (n: Pick<ScoreNote, 'midi' | 'step' | 'accidental'>) => n.midi === null ? 'Break' : n.step === undefined ? pitchName(n.midi) : writtenPitch(n.step, n.accidental ?? 0).name;
export function staffPitch(note: Pick<PitchedNote, 'midi' | 'step' | 'accidental'>, count: number) {
  if (note.step !== undefined) return { step: note.step, accidental: note.accidental ?? 0 };
  const octave = Math.floor(note.midi / 12) - 1;
  const first = (octave - 4) * 7 - 1;
  const choices = Array.from({ length: 9 }, (_, i) => first + i).flatMap(step => {
    const accidental = note.midi - writtenPitch(step, 0).midi;
    return Math.abs(accidental) <= 1 ? [{ step, accidental }] : [];
  });
  return choices.find(p => p.accidental === keyAccidental(count, p.step))
    ?? choices.find(p => p.accidental === 0)
    ?? choices.find(p => p.accidental === (count > 0 ? 1 : -1))
    ?? choices[0];
}
export function scoreEventDescription(event: ScoreNote) {
  if (event.bar) {
    const pickup = event.bar.pickup;
    const tuplets = event.bar.tuplets.flatMap((count, index) => count
      ? ['beat ' + (index + 1) + (count === 8 ? ' in 32nd notes' : ' in ' + count)] : []);
    return ['Barline at ' + event.at + ' ms', event.bar.meter, ...tuplets,
      ...(pickup ? ['Pickup from ' + pickup.at + ' ms (' + pickup.slots + ' subdivisions)'] : [])].join(' · ');
  }
  if (event.keySignature) return 'Key signature · ' + event.keySignature;
  if (!event.cue) {
    const fret = event.string === undefined ? '' : ' · string ' + (event.string + 1) + ', fret ' + event.fret;
    const grace = event.grace?.map(note => noteLabel(note) +
      (note.string === undefined ? '' : ' (string ' + (note.string + 1) + ', fret ' + note.fret + ')'));
    return noteLabel(event) + fret + ' at ' + event.at + ' ms · '
      + (event.release === null ? 'until next attack' : 'ends at ' + event.release + ' ms')
      + (grace ? ' · Grace notes ' + grace.join(' → ') : '');
  }
  const name = event.cue.kind === 'chord' ? 'Chord' : 'Text';
  const end = event.release === null ? 'until next ' + name.toLowerCase() : 'ends at ' + event.release + ' ms';
  return name + ' “' + event.cue.text + '” at ' + event.at + ' ms · ' + end;
}
export function activeEvents(notes: ScoreNote[], time: number, end: number) {
  if (time >= end) return [];
  let latest = -1;
  for (const note of notes) {
    if (isScoreNote(note) && note.at <= time) latest = Math.max(latest, note.at);
  }
  return notes.filter(note => isScoreNote(note) && note.at <= time &&
    (note.release === null ? note.at === latest : time < note.release));
}

export function soundingNotes(notes: ScoreNote[], time: number, end: number) {
  return activeEvents(notes, time, end).filter(isPitched);
}

export function eventEnd(note: ScoreNote, notes: ScoreNote[], loopEnd: number) {
  if (note.release !== null) return Math.min(note.release, loopEnd);
  let end = loopEnd;
  for (const other of notes) {
    if (isScoreNote(other) && other.at > note.at) end = Math.min(end, other.at);
  }
  return end;
}

// Resolve automatic lengths once per passage for drawing and audio scheduling.
export function timedEvents(notes: ScoreNote[], loopEnd: number) {
  const sorted = notes.filter(isScoreNote).sort(noteOrder);
  const events: { note: ScoreNote; end: number }[] = [];
  let nextStart = loopEnd;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const note = sorted[i], next = sorted[i + 1];
    if (next && next.at > note.at) nextStart = Math.min(next.at, loopEnd);
    events.push({ note, end: Math.min(note.release ?? nextStart, loopEnd) });
  }
  return events.reverse();
}

export function scoreAudioEvents(notes: ScoreNote[], start: number, end: number) {
  const events: { midi: number; at: number; end: number }[] = [];
  let previous = start, onset = -1;
  for (const { note, end: release } of timedEvents(notes, end)) {
    if (note.at >= end) break;
    if (note.at > onset) {
      previous = Math.max(start, onset);
      onset = note.at;
    }
    if (note.midi === null || release <= start) continue;
    events.push({ midi: note.midi, at: Math.max(start, note.at), end: release });
    const grace = note.grace;
    if (!grace || onset < start) continue;
    const available = onset === start ? 55 * grace.length : onset - previous;
    const duration = Math.min(55, available / grace.length);
    grace.forEach(({ midi }, index) => {
      const end = onset - duration * (grace.length - 1 - index);
      events.push({ midi, at: end - duration, end });
    });
  }
  return events.sort((a, b) => a.at - b.at);
}

// Explicitly released notes move as a unit. Automatic releases follow the new attack order.
export function latestNoteStart(note: ScoreNote, start: number, end: number) {
  const duration = note.release === null ? 1 : note.release - note.at;
  return Math.max(start, end - duration);
}

export function shiftedNoteTiming(note: ScoreNote, at: number, end: number) {
  return note.release === null ? { at } : { at, release: Math.min(end, at + note.release - note.at) };
}

export function boundedShift(notes: ScoreNote[], delta: number, start: number, end: number) {
  if (!notes.length) return 0;
  const earliest = Math.min(...notes.map(note => note.at));
  const room = Math.min(...notes.map(note => latestNoteStart(note, start, end) - note.at));
  return Math.max(start - earliest, Math.min(room, delta));
}

export type InputPitch = GraceNote;

export function matchesPitch(note: ScoreNote, pitch: InputPitch) {
  return note.midi === pitch.midi &&
    (pitch.string === undefined || note.string === undefined || note.string === pitch.string) &&
    (pitch.step === undefined || note.step === undefined || note.step === pitch.step);
}

export type ScoreChange = { id: string; change: Partial<ScoreNote> | null; expected?: ScoreNote | null; togglePitch?: boolean };
export type BeatArrangement = { barId: string; slot: number; steps: number[] | 'fit' };
export type SelectionCommand = {
  ids: string[];
  action: 'move' | 'transpose' | 'pitchBreaks' | 'delete' | 'spread' | 'resize' | 'resizeStart' | 'rhythm' | 'arrange';
  amount: number;
  snappedRelease?: { id: string; at: number };
  arrangement?: BeatArrangement;
};

function transposedPitch(note: InputPitch, amount: number): InputPitch {
  const midi = note.midi + amount;
  if (midi < 0 || midi > 127) throw new Error('This transposition exceeds the pitch range.');
  const displaced = amount % 12 === 0 && note.step !== undefined ? note.step + amount / 12 * 7 : undefined;
  const step = displaced !== undefined && Math.abs(displaced) <= 40 ? displaced : undefined;
  const fret = note.fret === undefined ? undefined : note.fret + amount;
  const fitsString = fret !== undefined && fret >= 0 && fret <= 24;
  return { midi, step, accidental: step === undefined ? undefined : note.accidental,
    string: fitsString ? note.string : undefined, fret: fitsString ? fret : undefined };
}

export function selectionChanges(command: SelectionCommand, notes: ScoreNote[], start: number, end: number): ScoreChange[] {
  const ids = new Set(command.ids);
  const group = notes.filter(note => ids.has(note.id));
  if (group.length !== ids.size) throw new Error('The selection changed. Select the events again.');
  if (command.action === 'arrange') {
    const spec = command.arrangement;
    const events = timedEvents(notes, end);
    const span = notationSpans(barMarkers(notes), start, end, events, notes.filter(note => note.cue))
      .find(bar => bar.marker.id === spec?.barId);
    if (!span || !spec || !group.length) throw new Error('Choose a bar and select notes to edit.');
    const points = barGridPoints(span);
    const point = points.find(point => point.index === spec.slot);
    if (!point) throw new Error('Choose a starting position on the beat grid.');
    const fit = spec.steps === 'fit';
    const beat = points.filter(candidate => candidate.beat === point.beat);
    const steps = spec.steps === 'fit' ? group.map(() => 1) : spec.steps;
    if (fit && (beat.length !== point.count || group.length !== point.count))
      throw new Error('Select one note for each subdivision of a full beat.');
    if (group.length !== steps.length || !steps.every(step => Number.isSafeInteger(step) && step > 0))
      throw new Error('Choose a length for each selected note.');
    let position = points.indexOf(fit ? beat[0] : point);
    const times = [...points.map(point => point.at), span.end];
    const firstTime = Math.round(times[position]);
    const finalTime = Math.round(times[position + steps.reduce((sum, step) => sum + step, 0)]);
    if (!Number.isFinite(finalTime)) throw new Error('The selected lengths must fit inside this bar.');
    const ordered = [...group].sort(noteOrder);
    const incoming = ordered.filter(note => note.at < span.marker.at);
    if (ordered.some(note => !isPitched(note) || note.at >= span.end)
      || new Set(ordered.map(note => note.at)).size !== ordered.length || incoming.length > 1
      || incoming.some(note => firstTime !== span.marker.at || eventEnd(note, notes, end) <= span.marker.at))
      throw new Error('Select successive notes in one bar. A tied continuation must begin at the barline.');
    const firstAttack = Math.min(firstTime, Math.max(span.marker.at, ordered[0].at));
    const lastAttack = ordered[ordered.length - 1].at;
    if (events.some(({ note }) => !ids.has(note.id) && note.at >= firstAttack && (note.at <= lastAttack || note.at < finalTime)))
      throw new Error('Include the events between the first and last selected notes and inside the destination.');
    return ordered.flatMap((note, i) => {
      const at = note.at < span.marker.at ? note.at : Math.round(times[position]);
      const release = Math.round(times[position += steps[i]]);
      if (release <= Math.round(times[position - steps[i]])) throw new Error('Choose a longer subdivision.');
      return note.at === at && note.release === release ? [] : [{ id: note.id, expected: note, change: { ...note, at, release } }];
    });
  }
  if (command.action === 'rhythm') {
    if (!Object.hasOwn(rhythmNames, command.amount)) throw new Error('Choose a note value.');
    const spans = notationSpans(barMarkers(notes), start, end, timedEvents(notes, end), notes.filter(note => note.cue));
    return group.flatMap(note => {
      const span = isScoreNote(note) && barSpanAt(spans, note.at);
      if (!span) throw new Error('Choose events between two barlines.');
      const release = note.at + barNoteLength(span, command.amount);
      if (release > end) throw new Error('Choose a note value that fits inside the loop.');
      return release === note.release ? [] : [{ id: note.id, change: { release } }];
    });
  }
  if (command.action === 'resizeStart') {
    const [note] = group;
    const at = command.amount;
    if (group.length !== 1 || !isScoreNote(note))
      throw new Error('Select one note or break to resize.');
    const release = eventEnd(note, notes, end);
    if (at < start || at >= release) throw new Error('Choose a start inside the loop and before the end.');
    return at === note.at ? [] : [{ id: note.id, change: { at, release } }];
  }
  if (command.action === 'resize') {
    const [note] = group;
    const release = command.amount;
    if (group.length !== 1 || !isScoreNote(note) || release <= note.at || release > end)
      throw new Error('Choose an end after the start and inside the loop.');
    return release === note.release ? [] : [{ id: note.id, change: { release } }];
  }
  if (command.action === 'spread') {
    const events = group.filter(isScoreNote);
    const onsets = [...new Set(events.map(note => note.at))].sort((a, b) => a - b);
    if (onsets.length < 3) return [];
    const first = onsets[0];
    const last = onsets[onsets.length - 1];
    const spacing = (last - first) / (onsets.length - 1);
    const duration = Math.min(Math.floor(spacing), end - last);
    if (first < start || duration < 1) throw new Error('Spreading these events requires room inside the loop.');
    const positions = new Map(onsets.map((at, i) => [at, first + Math.round(spacing * i)]));
    return events.flatMap(note => {
      const at = positions.get(note.at)!;
      const release = at + duration;
      return at === note.at && release === note.release ? [] : [{ id: note.id, change: { at, release } }];
    });
  }
  const delta = boundedShift(group, command.amount, start, end);
  return group.flatMap((note): ScoreChange[] => {
    if (command.action === 'delete') return [{ id: note.id, change: null }];
    if (command.action === 'move') {
      const at = note.at + delta;
      const snapped = command.snappedRelease;
      if (snapped?.id === note.id && delta === command.amount && snapped.at > at && snapped.at <= end)
        return [{ id: note.id, change: { at, release: snapped.at } }];
      return [{ id: note.id, change: shiftedNoteTiming(note, at, end) }];
    }
    if (command.action === 'pitchBreaks')
      return note.midi === null ? [{ id: note.id, change: { midi: command.amount } }] : [];
    if (!isPitched(note)) return [];
    const pitch = transposedPitch(note, command.amount);
    return [{ id: note.id, change: note.grace
      ? { ...pitch, grace: note.grace.map(grace => transposedPitch(grace, command.amount)) }
      : pitch }];
  });
}
