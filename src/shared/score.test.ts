import { expect, it } from 'vitest';
import { activeEvents, eventEnd, timedEvents, noteSchema, scoreAudioEvents, selectionChanges, soundingNotes, staffPitch, writtenPitch, type ScoreNote } from './score';

it('validates an ordered grace-note sequence on a pitch and schedules it before the original onset', () => {
  const anchor = { id: crypto.randomUUID(), midi: 67, at: 1000, release: 1300,
    grace: [{ midi: 62, string: 2, fret: 7 }, { midi: 63, step: 2, accidental: -1 }] };
  expect(noteSchema.parse(anchor)).toEqual(anchor);
  expect(noteSchema.safeParse({ ...anchor, midi: null }).success).toBe(false);
  expect(noteSchema.safeParse({ ...anchor, grace: [{ midi: 62, string: 2, fret: 8 }] }).success).toBe(false);
  expect(scoreAudioEvents([anchor], 1000, 1500)).toEqual([
    { midi: 62, at: 890, end: 945 },
    { midi: 63, at: 945, end: 1000 },
    { midi: 67, at: 1000, end: 1300 },
  ]);
  const prior = { id: 'prior', midi: 60, at: 956, release: 966 };
  expect(scoreAudioEvents([anchor, prior], 900, 1500).filter(event => event.midi !== 60)).toEqual([
    { midi: 62, at: 956, end: 978 },
    { midi: 63, at: 978, end: 1000 },
    { midi: 67, at: 1000, end: 1300 },
  ]);
  expect(scoreAudioEvents([anchor], 1050, 1500)).toEqual([{ midi: 67, at: 1050, end: 1300 }]);
  expect(selectionChanges({ ids: [anchor.id], action: 'transpose', amount: 1 }, [anchor], 0, 1500)[0].change)
    .toMatchObject({ midi: 68, grace: [{ midi: 63, string: 2, fret: 8 }, { midi: 64 }] });
});
it('keeps held harmony under later attacks and clears at release or during loop lead-in', () => {
  const notes = [ { id: 'a', at: 150, midi: 48, release: 510 }, { id: 'b', at: 150, midi: 63, release: null }, { id: 'c', at: 350, midi: 67, release: 470 } ];
  expect(soundingNotes(notes, 149, 800)).toEqual([]);
  expect(soundingNotes(notes, 150, 800)).toEqual(notes.slice(0, 2));
  expect(soundingNotes(notes, 350, 800)).toEqual([notes[0], notes[2]]);
  expect(soundingNotes(notes, 470, 800)).toEqual([notes[0]]);
  expect(soundingNotes(notes, 510, 800)).toEqual([]);
});
it('validates fingering and spelling against the sounding pitch', () => {
  expect(writtenPitch(1, 1)).toEqual({ midi: 63, name: 'D♯4' });
  const n = { id: crypto.randomUUID(), at: 1, release: null, midi: 63, string: 2, fret: 8, step: 2, accidental: -1 };
  expect(noteSchema.safeParse(n).success).toBe(true);
  expect(noteSchema.safeParse({ ...n, fret: 7 }).success).toBe(false);
});

it('ends automatic voices at breaks while explicit harmony rings to its own release', () => {
  const held = { id: 'held', midi: 60, at: 0, release: 900 };
  const melody = { id: 'melody', midi: 72, at: 0, release: null };
  const rest = { id: crypto.randomUUID(), midi: null, at: 200, release: 650 };
  const secondBreak = { id: 'second', midi: null, at: 350, release: null };
  const next = { id: 'next', midi: 64, at: 350, release: null };
  const phrase = [held, melody, rest, secondBreak, next];
  expect(noteSchema.safeParse(rest).success).toBe(true);
  expect(noteSchema.safeParse({ ...rest, string: 0, fret: 0 }).success).toBe(false);
  expect(eventEnd(held, phrase, 1000)).toBe(900);
  expect(eventEnd(melody, phrase, 1000)).toBe(200);
  expect(eventEnd(rest, phrase, 1000)).toBe(650);
  expect(soundingNotes(phrase, 199, 1000)).toEqual([held, melody]);
  expect(soundingNotes(phrase, 200, 1000)).toEqual([held]);
  expect(activeEvents(phrase, 350, 1000)).toEqual([held, rest, secondBreak, next]);
  expect(soundingNotes(phrase, 350, 1000)).toEqual([held, next]);
  expect(soundingNotes(phrase, 900, 1000)).toEqual([next]);
  expect(activeEvents(phrase, 1000, 1000)).toEqual([]);
  for (const {note, end} of timedEvents(phrase, 500))
    expect(end).toBe(eventEnd(note, phrase, 500));
});

it('keeps timed chord and text cues independent of attacks and automatic releases', () => {
  const sustained = { id: 'bass', at: 100, release: null, midi: 48 };
  const annotations = ['chord', 'text'].map(kind => noteSchema.parse({
    id: crypto.randomUUID(), at: 225, release: null, midi: null,
    cue: { kind, text: kind === 'chord' ? 'E♭maj7/G' : 'Let ring' },
  }));
  const phrase = [sustained, ...annotations];
  expect(eventEnd(sustained, phrase, 800)).toBe(800);
  expect(activeEvents(phrase, 225, 800)).toEqual([sustained]);
  expect(timedEvents(phrase, 800)).toEqual([{ note: sustained, end: 800 }]);
});

it('spells unlabelled pitches against the key and preserves explicit enharmonic spelling', () => {
  const tone = { id: 'tone', midi: 66, at: 200, release: null };
  expect(staffPitch(tone, 2)).toEqual({ step: 3, accidental: 1 });
  expect(staffPitch(tone, -6)).toEqual({ step: 4, accidental: -1 });
  expect(staffPitch({ ...tone, midi: 65 }, 2)).toEqual({ step: 3, accidental: 0 });
  expect(staffPitch({ ...tone, step: 4, accidental: -1 }, 2)).toEqual({ step: 4, accidental: -1 });
  const key = noteSchema.parse({ id: crypto.randomUUID(), at: 300, midi: null, release: null, keySignature: 'D major' });
  expect(soundingNotes([tone, key], 400, 500)).toEqual([tone]);
});

it('keeps the original effective release when resizing an automatic note from the left', () => {
  const events = [
    { id: 'earlier', midi: 62, at: 1500, release: null },
    { id: 'selected', midi: 60, at: 2000, release: null },
    { id: 'next', midi: 64, at: 3000, release: null },
  ];
  expect(selectionChanges({ action: 'resizeStart', ids: ['selected'], amount: 1200 }, events, 1000, 4000))
    .toEqual([{ id: 'selected', change: { at: 1200, release: 3000 } }]);
});

it('assigns the same written value to notes and breaks using each starting bar', () => {
  const events: ScoreNote[] = [
    { id: 'bar1', midi: null, at: 1000, release: null, bar: { meter: '4/4', tuplets: [] } },
    { id: 'note', midi: 60, at: 2000, release: null },
    { id: 'bar2', midi: null, at: 5000, release: null, bar: { meter: '3/4', tuplets: [] } },
    { id: 'break', midi: null, at: 5500, release: null },
    { id: 'bar3', midi: null, at: 7000, release: null, bar: { meter: '4/4', tuplets: [] } },
    { id: 'free', midi: 62, at: 7300, release: null },
  ];
  expect(selectionChanges({ action: 'rhythm', ids: ['note', 'break'], amount: 4 }, events, 1000, 7500)).toEqual([
    { id: 'note', change: { release: 3000 } },
    { id: 'break', change: { release: 6167 } },
  ]);
  expect(() => selectionChanges({ action: 'rhythm', ids: ['note', 'free'], amount: 4 }, events, 1000, 10000))
    .toThrow('between two barlines');
  expect(() => selectionChanges({ action: 'rhythm', ids: ['note', 'break'], amount: 1 }, events, 1000, 7400))
    .toThrow('inside the loop');
});

it('assigns a tied eighth plus four 32nds while preserving the incoming attack', () => {
  const notes = [750, 1118, 1210, 1305, 1400].map((at, i) => ({ id: `note-${i}`, at, midi: 69 - i, release: null }));
  const events: ScoreNote[] = [...notes,
    { id: 'downbeat', at: 1000, midi: null, release: null, bar: { meter: '4/4', tuplets: [8, 0, 0, 0] } },
    { id: 'end', at: 3000, midi: null, release: null, bar: { meter: '4/4', tuplets: [] } },
  ];
  const command = { action: 'arrange' as const, ids: notes.map(note => note.id), amount: 0,
    arrangement: { barId: 'downbeat', slot: 0, steps: [4, 1, 1, 1, 1] } };
  expect(selectionChanges(command, events, 500, 3000).map(({ change }) => [change?.at, change?.release])).toEqual([
    [750, 1250], [1250, 1313], [1313, 1375], [1375, 1438], [1438, 1500],
  ]);
  expect(() => selectionChanges({ ...command, arrangement: { ...command.arrangement, slot: 4 } }, events, 500, 3000))
    .toThrow('continuation must begin at the barline');
});

it('fits six attacks into one beat, rounds edges only once, and protects the destination', () => {
  const notes = [1505, 1596, 1669, 1756, 1834, 1912].map((at, i) =>
    ({ id: `note-${i}`, at, midi: 69 - i, release: null }));
  const events: ScoreNote[] = [...notes,
    { id: 'downbeat', at: 1000, midi: null, release: null, bar: { meter: '4/4', tuplets: [0, 6, 0, 0] } },
    { id: 'end', at: 3000, midi: null, release: null, bar: { meter: '4/4', tuplets: [] } },
  ];
  const command = { action: 'arrange' as const, ids: notes.map(note => note.id), amount: 0,
    arrangement: { barId: 'downbeat', slot: 5, steps: 'fit' as const } };
  expect(selectionChanges(command, events, 1000, 3000).map(({ change }) => [change?.at, change?.release])).toEqual([
    [1500, 1583], [1583, 1667], [1667, 1750], [1750, 1833], [1833, 1917], [1917, 2000],
  ]);
  const conflict = { id: 'unselected', at: 1990, midi: 71, release: null };
  expect(() => selectionChanges(command, [...events, conflict], 1000, 3000)).toThrow('inside the destination');
});

it('spaces selected attacks evenly and gives notes, chords, and breaks equal durations without barlines', () => {
  const events = [
    { id: 'first', midi: 60, at: 100, release: null },
    { id: 'break', midi: null, at: 160, release: 190 },
    { id: 'top', midi: 64, at: 420, release: 520 },
    { id: 'bass', midi: 48, at: 420, release: null },
    { id: 'tail', midi: null, at: 550, release: 600 },
    { id: 'unselected', midi: 67, at: 200, release: null },
  ];
  const changes = selectionChanges({
    action: 'spread', ids: ['first', 'break', 'top', 'bass', 'tail'], amount: 0,
  }, events, 0, 700);
  expect(changes).toEqual([
    { id: 'first', change: { at: 100, release: 250 } },
    { id: 'break', change: { at: 250, release: 400 } },
    { id: 'top', change: { at: 400, release: 550 } },
    { id: 'bass', change: { at: 400, release: 550 } },
    { id: 'tail', change: { at: 550, release: 700 } },
  ]);
});

it('gives the whole selection the same length when the last attack is near the loop end', () => {
  const events = [
    { id: 'first', midi: 60, at: 100, release: null },
    { id: 'middle', midi: 62, at: 160, release: null },
    { id: 'last', midi: 64, at: 303, release: null },
  ];
  expect(selectionChanges({ action: 'spread', ids: events.map(note => note.id), amount: 0 }, events, 0, 350))
    .toEqual([
      { id: 'first', change: { at: 100, release: 147 } },
      { id: 'middle', change: { at: 202, release: 249 } },
      { id: 'last', change: { at: 303, release: 350 } },
    ]);
});
