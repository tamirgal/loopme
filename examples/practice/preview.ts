// Development-only entry point. The normal app and production build never seed data.
import { importBackup } from '../../src/client/practice/api';
import { changeList, type Rule } from '../../src/client/practice/routines';
import { namespace } from '../../src/shared/deployment';

type Passage = [name: string, start: number, length: number];
interface Lesson {
  id: string;
  title: string;
  duration: number;
  passages: Passage[];
}
// Starts follow the lesson creators' chapter markers. Ends are short practice excerpts.
const lessons: Lesson[] = [
  {
    id: 'qYx8r0EtGsE',
    title: 'Short Finger? Stretching Exercises | Guitar for Beginners',
    duration: 542,
    passages: [
      ['Fifth-fret stretch', 119, 16],
      ['Across the strings', 179, 12],
      ['Full stretch exercise', 303, 22],
      ['Return across the strings', 385, 14],
    ],
  },
  {
    id: 'BI3S9xSK8Iw',
    title: 'How to Pass JustinGuitar Beginners Course Grade 1',
    duration: 483,
    passages: [
      ['Eight essential chords', 43, 15],
      ['Clean chord check', 81, 12],
      ['One-minute changes', 146, 20],
      ['Old Faithful strum', 199, 18],
    ],
  },
  {
    id: 'EILFkSGNkdA',
    title: 'The First Scale Beginners Should Learn for BLUES GUITAR',
    duration: 571,
    passages: [
      ['Meet the minor pentatonic', 55, 12],
      ['Find the key of A', 108, 15],
      ['Play the scale shape', 215, 18],
      ['Bending fingers', 355, 14],
    ],
  },
  {
    id: 'j1fELBxMqjw',
    title: 'Mix Rhythm and Lead: Easy, Fun and a Solid Foundation',
    duration: 745,
    passages: [
      ['Shuffle in A', 98, 16],
      ['Land on beat one', 129, 14],
      ['Quarter-note fills', 224, 18],
      ['Triplet fills', 373, 18],
    ],
  },
];

const now = '2026-01-01T12:00:00.000Z';
const samples = lessons.flatMap((lesson) =>
  lesson.passages.map(([name, start, length], i) => ({
    videoId: lesson.id,
    id: 'sample-' + (i + 1),
    name,
    startMs: start * 1000,
    endMs: (start + length) * 1000,
    notes: '',
    createdAt: now,
    updatedAt: now,
  })),
);
interface SampleList {
  id: string;
  name: string;
  rule: Rule;
  order: [index: number, override?: Rule][];
}
const routines: SampleList[] = [
  {
    id: 'warm-up',
    name: 'Morning warm-up',
    rule: { mode: 'passes', count: 2 },
    order: [[0], [2], [5], [10, { mode: 'manual' }]],
  },
  {
    id: 'blues',
    name: 'Blues in A',
    rule: { mode: 'once' },
    order: [[8], [12], [14], [15, { mode: 'passes', count: 3 }]],
  },
  {
    id: 'changes',
    name: 'Chord changes & rhythm',
    rule: { mode: 'minutes', count: 1 },
    order: [[4], [6], [7], [13]],
  },
  { id: 'lead', name: 'Lead guitar study', rule: { mode: 'manual' }, order: [[9], [10], [11], [14], [15]] },
];
async function seed() {
  const flag = namespace + 'sample-library-v1';
  if (localStorage.getItem(flag)) return;
  const videos = lessons.map(({ id, title, duration, passages }) => ({
    videoId: id,
    title,
    channel: 'JustinGuitar',
    durationMs: duration * 1000,
    lastPositionMs: passages[0][1] * 1000,
    speed: 1,
    range: { startMs: null, endMs: null, enabled: false },
    lastLoopId: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
  }));
  await importBackup({ format: 'LoopMe', version: 1, videos, items: samples }, () => false);
  for (const routine of routines)
    await changeList(
      routine.id,
      (list) => {
        if (list.items.length) return;
        list.rule = routine.rule;
        list.items = routine.order.map(([i, rule]) => ({
          key: samples[i].videoId + ':' + samples[i].id,
          name: samples[i].name,
          rule,
        }));
      },
      routine.name,
    );
  localStorage.setItem(flag, '1');
}
async function start() {
  await seed();
  if (!location.hash) history.replaceState(null, '', '#/');
  await import('../../src/main');
}
start().catch(() => {
  document.querySelector('#root')!.textContent =
    'Could not open the sample library. Allow browser storage and refresh.';
});
