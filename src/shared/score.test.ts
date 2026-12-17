import { expect, it } from 'vitest';
import { activeEvents, eventEnd, timedEvents, noteSchema, selectionChanges, soundingNotes, staffPitch, writtenPitch, type ScoreNote } from './score';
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
