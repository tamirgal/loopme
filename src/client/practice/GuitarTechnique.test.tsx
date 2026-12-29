import { tabSpans } from './TabTechnique';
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

it('anchors bends on the lower string of a double stop and ends before the next attack', () => {
  const spans = tabSpans([
    { x: 80, at: 530, s: 1, f: 15 }, { x: 80, at: 530, s: 0, f: 15 },
    { x: 120, at: 865, s: 1, f: 13 },
  ], 160);
  expect(spans.get(530)).toMatchObject({ s: 1, end: 120 });
  expect(spans.get(865)?.end).toBe(160);
  const cues: ScoreNote[] = [
    { id: 'b', midi: null, release: null, at: 530, cue: { kind: 'text', text: '½ bend ↘' } },
    { id: 'c', midi: null, release: null, at: 530, cue: { kind: 'chord', text: 'C/G?' } },
  ];
  const layout = layoutStaffCues(cues, () => 80, 0, 160);
  const svg = renderToStaticMarkup(<svg><StaffCues layout={layout} spans={spans} bottom={14}
    stacked seek={() => {}} activeAt={new Set([530])} /></svg>);
  expect(svg).toContain('data-lit="true"');
  expect(svg).toContain('data-cue-time="530"');
  expect(svg).toContain('<title>C/G?</title>C/G</text>');
  expect(svg).toContain('M89 50 Q100 50 100 19');
});
