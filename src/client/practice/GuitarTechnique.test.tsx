import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { guitarTechnique } from './GuitarTechnique';
import { layoutStaffCues, StaffCues } from './StaffCues';
import type { ScoreNote } from '../../shared/score';

it.each([
  ['½ bend ↘', 'return', '½'], ['¾ bend', 'bend', '¾'], ['Full bend ↘', 'return', '1'],
  ['½ pre-bend', 'pre', '½'], ['Release?', 'release', '?'], ['Bend to E', 'bend', 'E'],
  ['¾ bend ↘ ¼? · High G?', 'return', '¾↘¼?'], ['Re-bend & hold? · High G?', 'hold', '?'],
  ['Vib.?', 'vibrato', '?'], ['Slide?', 'slide', '?'], ['Slide in?', 'into', '?'],
  ['?', 'uncertain', '?'], ['H?', 'legato', 'H?'], ['P?', 'legato', 'P?'],
])('recognizes %s without rewriting the score', (text, shape, label) => {
  expect(guitarTechnique(text)).toEqual({ shape, label });
});

it('keeps prose and unknown instructions intact', () => {
  for (const text of ['Slide to the next phrase', 'Bend the last note only', 'Harmonics']) {
    expect(guitarTechnique(text)).toBeNull();
  }
});

it('aligns repeated marks with the printed attacks and keeps the original seek targets', () => {
  const cues: ScoreNote[] = Array.from({ length: 8 }, (_, i) => ({
    id: String(i), at: 100 + i * 310, midi: null, release: null, cue: { kind: 'text', text: '¾ bend' },
  }));
  const before = structuredClone(cues);
  const attacks = new Map(cues.map((cue, i) => [cue.at, 60 + i * 32]));
  const layout = layoutStaffCues(cues, t => t / 10, 0, 310, attacks);
  expect(layout.map(l => l.x)).toEqual([...attacks.values()]);
  const svg = renderToStaticMarkup(<svg><StaffCues layout={layout} bottom={0} stacked seek={() => {}} /></svg>);
  expect(svg.match(/data-technique="bend"/g)).toHaveLength(8);
  expect(svg).not.toContain('…');
  for (const cue of cues) expect(svg).toContain(`data-cue-time="${cue.at}"`);
  expect(cues).toEqual(before);
});
