import { expect, it } from 'vitest';
import { eventEnd, timedEvents } from './score';
import { barSpans, notationSpans, quantizeBar, suggestedPickupSlots, type BarMarker, type BarSetting } from './scoreBars';

const marker = (at: number, bar: BarSetting = { meter: '4/4', tuplets: [] }): BarMarker =>
  ({ id: String(at), at, midi: null, release: null, bar });

it('places distinct attacks, a chord and a late release on a mixed straight and tuplet grid', () => {
  const start = marker(1000, { meter: '4/4', tuplets: [0, 3, 0, 0] });
  const anchors = [start, marker(3000)];
  const attacks = [1000, 1495, 1669, 1837, 2000, 2000];
  const notes = attacks.map((at, i) => ({ id: String(i), midi: 60 + i, at, release: i >= 4 ? 2255 : null }));
  const events = timedEvents([...anchors, ...notes], 3000);
  const [span] = barSpans(anchors, 0, 3200);
  const { subdivisions, parts, warning } = quantizeBar(span, events);
  expect(warning).toBe('');
  expect(subdivisions).toEqual([4, 3, 4, 4]);
  expect(parts.filter(p => p.note).map(p => [p.at, p.until, p.denominator])).toEqual([
    [0, 4, 4], [4, 5, 8], [5, 6, 8], [6, 7, 8], [7, 9, 8], [7, 9, 8],
  ]);
  expect(parts.filter(p => !p.note).at(-1)?.until).toBe(15);
  expect(eventEnd(notes[0], [...anchors, ...notes], 3200)).toBe(1495);
});

it('keeps a pickup outside bars and uses dotted beats for compound meter', () => {
  const anchors = [marker(1000, { meter: '6/8', tuplets: [] }), marker(2200)];
  const [span] = barSpans(anchors, 0, 2800);
  const held = { id: 'pickup', midi: 48, at: 850, release: 1600 };
  const { parts, subdivisions } = quantizeBar(span, timedEvents([held], 2800));
  expect(subdivisions).toEqual([3, 3]);
  expect(parts.map(p => [p.at, p.until, p.denominator, p.dotted])).toEqual([[0, 3, 4, true], [3, 6, 4, true]]);
  expect(parts[0].tieIn).toBe(true);
  expect(parts[0].note).toEqual(held);
});

it('engraves a tied eighth and four 32nds on one straight beat without retiming their attacks', () => {
  const anchors = [marker(1000, { meter: '4/4', tuplets: [8, 0, 3, 0] }), marker(3000)];
  const notes = [750, 1248, 1316, 1374, 1435].map((at, i) => ({ id: String(i), midi: 69 - i, at,
    release: i === 4 ? 1500 : null }));
  const events = timedEvents(notes, 3000);
  const [span] = barSpans(anchors, 750, 3000);
  const rhythm = quantizeBar(span, events);
  expect(rhythm.subdivisions).toEqual([8, 4, 3, 4]);
  expect(rhythm.tuplets).toEqual([null, null, 3, null]);
  expect(rhythm.warning).toBe('');
  expect(rhythm.parts.filter(part => part.note).map(({ at, until, denominator, tieIn, note }) =>
    [at, until, denominator, tieIn, note?.at])).toEqual([
    [0, 4, 8, true, 750], [4, 5, 32, false, 1248], [5, 6, 32, false, 1316],
    [6, 7, 32, false, 1374], [7, 8, 32, false, 1435],
  ]);
});

it('engraves three successive sextuplets while keeping uneven recorded attacks', () => {
  const markers = [marker(1000, { meter: '4/4', tuplets: [0, 6, 6, 6] }), marker(3400)];
  const notes = Array.from({ length: 18 }, (_, i) => ({
    id: String(i), midi: 60 + i, at: 1600 + 100 * i + (i % 2 ? 11 : -8), release: null,
  }));
  const [span] = barSpans(markers, 1000, 3400);
  const rhythm = quantizeBar(span, timedEvents(notes, 3400));
  expect(rhythm.tuplets).toEqual([null, 6, 6, 6]);
  const hits = rhythm.parts.filter(part => part.note);
  expect(hits.map(part => [part.at, part.until, part.denominator, part.tieOut])).toEqual(
    notes.map((_, i) => [i + 4, i + 5, 16, false]));
  expect(hits.map(part => part.note?.at)).toEqual(notes.map(note => note.at));
});

it('refuses an overfull grid instead of merging different attacks', () => {
  const [span] = barSpans([marker(1000, { meter: '2/4', tuplets: [] }), marker(2000)], 0, 2000);
  const notes = Array.from({ length: 9 }, (_, i) => ({ id: String(i), midi: 60, at: 1000 + i * 20, release: null }));
  expect(quantizeBar(span, timedEvents(notes, 2000)).warning).toContain('More attacks');
});

it('spells an adjustable pickup as the end of the meter and ties it into Bar 1', () => {
  const downbeat = marker(1500, { meter: '4/4', tuplets: [], pickup: { at: 1000, slots: 4 } });
  const next = marker(3500);
  const notes = timedEvents([
    { id: 'first', midi: 71, at: 1000, release: null },
    { id: 'held', midi: 69, at: 1250, release: 1750 },
  ], 3600);
  expect(suggestedPickupSlots(1000, downbeat, next, 2)).toBe(4);
  const [pickup, bar] = notationSpans([downbeat, next], 900, 3600, notes);
  expect([pickup.marker.at, pickup.end, pickup.number, bar.marker.at, bar.number]).toEqual([1000, 1500, 0, 1500, 1]);
  expect(quantizeBar(pickup, notes).parts.map(part => [part.note?.id, part.denominator, part.tieOut])).toEqual([
    ['first', 8, false], ['held', 8, true],
  ]);
  expect(quantizeBar(bar, notes).parts[0]).toMatchObject({ note: { id: 'held' }, tieIn: true });
});

it('infers a pickup from distinct attacks within a short lead-in to Bar 1', () => {
  const anchors = [marker(3000), marker(5000)];
  const notes = timedEvents([
    { id: 'upper', midi: 69, at: 2500, release: 3250 },
    { id: 'lower', midi: 60, at: 2500, release: 2750 },
    { id: 'downbeat', midi: 64, at: 3000, release: 3250 },
  ], 6000);
  const [pickup, bar] = notationSpans(anchors, 0, 6000, notes);
  expect(pickup).toMatchObject({ number: 0, end: 3000, slots: 4, pickup: true, marker: { at: 2500 } });
  expect(bar).toMatchObject({ number: 1, marker: { at: 3000 } });
  expect(quantizeBar(bar, notes).parts).toContainEqual(expect.objectContaining({
    note: expect.objectContaining({ id: 'upper' }), tieIn: true,
  }));
  expect(anchors[0].bar.pickup).toBeUndefined();
  expect(notationSpans(anchors.slice(0, 1), 0, 6000, notes)).toEqual([]);
  const longLeadIn = [{ note: { id: 'early', midi: 55, at: 900, release: 1200 }, end: 1200 }, ...notes];
  expect(notationSpans(anchors, 0, 6000, longLeadIn)[0]).toMatchObject({ number: 1 });
  expect(notationSpans(anchors, 0, 6000, notes.slice(-1))[0]).toMatchObject({ number: 1 });
});

it('uses the partial ending of a compound beat for a pickup', () => {
  const anchors = [marker(1000, { meter: '6/8', tuplets: [], pickup: { at: 600, slots: 2 } }), marker(2200)];
  const events = timedEvents([{ id: 'pickup', midi: 60, at: 600, release: 1000 }], 2200);
  const [pickup] = notationSpans(anchors, 0, 2200, events);
  const rhythm = quantizeBar(pickup, events);
  expect(rhythm.subdivisions).toEqual([2]);
  expect(rhythm.tuplets).toEqual([null]);
  expect(rhythm.parts).toMatchObject([{ denominator: 4, at: 0, until: 2 }]);
});

it('reserves time for written breaks in the pickup and closing measure', () => {
  const anchors = [marker(3000), marker(5000)];
  const events = timedEvents([
    { id: 'lead-in', at: 2900, release: 2935, midi: 69 },
    { id: 'pickup-break', at: 2935, release: 3000, midi: null },
    { id: 'held', at: 4900, release: 5050, midi: 67 },
    { id: 'ending-break', at: 5050, release: 5100, midi: null },
    { id: 'last', at: 5100, release: 5125, midi: 64 },
  ], 6000);
  const spans = notationSpans(anchors, 0, 6000, events);
  expect(spans[0]).toMatchObject({ pickup: true, slots: 2 });
  const final = spans.at(-1)!;
  expect(final).toMatchObject({ final: true, slots: 2 });
  for (const span of [spans[0], final]) expect(quantizeBar(span, events).warning).toBe('');
  expect(quantizeBar(final, events).parts.find(({ note }) => note?.id === 'held')?.tieIn).toBe(true);
});

it('closes a short ending, including a held note, at the final release', () => {
  const anchors = [marker(1000), marker(3000)];
  const held = { id: 'held', midi: 60, at: 2750, release: 3250 };
  const last = { id: 'last', midi: 62, at: 3250, release: 3500 };
  const events = timedEvents([held, last], 6000);
  const [bar, closing] = notationSpans(anchors, 0, 6000, events);
  expect(closing).toMatchObject({ number: 2, final: true, slots: 4, end: 3500, marker: { at: 3000 } });
  expect(quantizeBar(bar, events).parts.at(-1)).toMatchObject({ note: held, tieOut: true });
  expect(quantizeBar(closing, events).parts).toMatchObject([
    { note: held, denominator: 8, tieIn: true }, { note: last, denominator: 8, tieIn: false },
  ]);
  expect(notationSpans(anchors, 0, 6000, [{ note: held, end: 5500 }])).toHaveLength(1);
  expect(notationSpans(anchors, 0, 6000, []).at(-1)?.final).toBe(true);
});
