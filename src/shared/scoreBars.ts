import { z } from 'zod';
import type { ScoreNote } from './score';

export const meters = ['2/4', '3/4', '4/4', '5/4', '6/8', '9/8', '12/8'] as const;
const subdivisionSchema = z.literal([0, 2, 3, 5, 6, 7, 8]);
export const beatSubdivisions: Record<z.infer<typeof subdivisionSchema>, string> = {
  0: 'Straight', 2: 'Eighth notes', 3: 'Triplet', 5: 'Quintuplet',
  6: 'Sextuplet', 7: 'Septuplet', 8: '32nd notes',
};
export const isNewSubdivision = (count: number) => count === 2 || count === 6 || count === 7;
const isStraight = (count: number) => count === 2 || count === 4 || count === 8;
export const barSchema = z.object({
  meter: z.enum(meters),
  tuplets: z.array(subdivisionSchema).max(5),
  pickup: z.object({ at: z.int().nonnegative(), slots: z.int().min(1).max(19) }).strict().optional(),
}).strict().refine(bar => !bar.tuplets.length || (!meterBeats(bar.meter).compound && bar.tuplets.length === meterBeats(bar.meter).beats));
export type BarSetting = z.infer<typeof barSchema>;
export type BarMarker = ScoreNote & { bar: BarSetting };
export const barMarkers = (score?: ScoreNote[]) => (score ?? []).filter((event): event is BarMarker => !!event.bar);

export function meterBeats(meter: (typeof meters)[number]) {
  const [top, bottom] = meter.split('/').map(Number);
  return { beats: bottom === 8 ? top / 3 : top, compound: bottom === 8 };
}

function orderedMarkers(markers: BarMarker[], start: number, end: number) {
  const sorted = new Map(markers.filter(marker => marker.at >= start && marker.at <= end)
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)).map(marker => [marker.at, marker]));
  return [...sorted.values()];
}

export type BarSpan = {
  marker: BarMarker;
  end: number;
  number: number;
  pickup?: boolean;
  final?: boolean;
  slots?: number;
};

export function barSpans(markers: BarMarker[], start: number, end: number): BarSpan[] {
  const unique = orderedMarkers(markers, start, end);
  return unique.slice(0, -1).map((marker, i) => ({ marker, end: unique[i + 1].at, number: i + 1 }));
}

type TimedNote = { note: ScoreNote; end: number };

function meterGrid(bar: BarSetting) {
  const { beats, compound } = meterBeats(bar.meter);
  const subdivisions = Array.from({ length: beats }, (_, i) => compound ? 3 : bar.tuplets[i] || 4);
  const fractions = subdivisions.flatMap((count, beat) => Array.from({ length: count }, (_, i) => (beat + i / count) / beats));
  fractions.push(1);
  return { compound, subdivisions, fractions };
}

export function pickupGrid(meter: BarSetting['meter']) {
  const { beats, compound } = meterBeats(meter);
  const perBeat = compound ? 3 : 4;
  return { perBeat, slots: beats * perBeat, unit: compound ? 'eighth' : 'sixteenth' };
}

export function suggestedPickupSlots(at: number, downbeat: BarMarker, next: BarMarker | undefined, attacks: number) {
  const { perBeat, slots } = pickupGrid(downbeat.bar.meter);
  const barMs = next ? next.at - downbeat.at : 0;
  const estimate = barMs > 0 ? Math.round((downbeat.at - at) / barMs * slots) : perBeat;
  return Math.min(slots - 1, Math.max(1, estimate, attacks));
}

function inferPickup(start: number, first: BarMarker, next: BarMarker, notes: TimedNote[]) {
  const firstPitch = notes.find(({ note, end }) => note.midi !== null && note.at >= start && note.at < first.at && end > note.at);
  if (!firstPitch) return;
  const at = firstPitch.note.at;
  const attacks = onsetTimes(notes, at, first.at).length;
  const { slots } = pickupGrid(first.bar.meter);
  const estimatedSlots = Math.round((first.at - at) / (next.at - first.at) * slots);
  if (Math.max(estimatedSlots, attacks) >= slots) return;
  return { at, slots: suggestedPickupSlots(at, first, next, attacks) };
}

export function onsetTimes(events: TimedNote[], start: number, end: number) {
  return [...new Set(events.filter(event => event.note.at >= start && event.note.at < end && event.end > start)
    .map(({ note }) => note.at))].sort((a, b) => a - b);
}

// Inferred pickups and short endings are display spans. Manual pickup settings live on the downbeat.
export function notationSpans(markers: BarMarker[], start: number, end: number, notes: TimedNote[], cues: ScoreNote[] = []) {
  const anchors = orderedMarkers(markers, start, end);
  const spans = barSpans(anchors, start, end);
  const first = anchors[0];
  const last = anchors.at(-1);
  if (!first || !last) return spans;
  const previous = spans.at(-1);
  const tail = notes.filter(event => event.note.at < end && event.end > last.at);
  const tailCues = cues.filter(cue => cue.at >= last.at && cue.at < end);
  const tailEnd = Math.min(end, Math.max(last.at, ...tail.map(event => event.end), ...tailCues.map(cue => cue.at + 1)));

  if (tailEnd === last.at && previous) previous.final = true;
  if (tailEnd > last.at && previous) {
    const [sourceCount, sourceUnit] = previous.marker.bar.meter.split('/').map(Number);
    const [targetCount, targetUnit] = last.bar.meter.split('/').map(Number);
    const barMs = (previous.end - previous.marker.at) * (targetCount / targetUnit) / (sourceCount / sourceUnit);
    const fraction = (tailEnd - last.at) / barMs;
    const grid = meterGrid(last.bar).fractions;
    const attacks = onsetTimes(tail, last.at, tailEnd).length;
    if (fraction <= 1 && attacks < grid.length) {
      const slots = grid.reduce((best, candidate, i) =>
        i >= Math.max(1, attacks) && Math.abs(candidate - fraction) < Math.abs(grid[best] - fraction) ? i : best,
      Math.max(1, attacks));
      spans.push({ marker: last, end: tailEnd, number: spans.length + 1, slots, final: true });
    }
  }

  const next = anchors[1];
  const pickup = first.bar.pickup ?? (next && inferPickup(start, first, next, notes));
  if (pickup && pickup.at >= start && pickup.at < first.at) {
    const slots = Math.min(pickup.slots, pickupGrid(first.bar.meter).slots - 1);
    spans.unshift({
      marker: { ...first, id: 'pickup:' + first.id, at: pickup.at, bar: { meter: first.bar.meter, tuplets: [] } },
      end: first.at, number: 0, slots, pickup: true,
    });
  }
  return spans;
}
export const barSpanAt = (spans: BarSpan[], at: number) => spans.find(span => span.marker.at <= at && at < span.end);
export type RhythmValue = { denominator: number; dotted?: boolean };
export type RhythmPart = RhythmValue & { at: number; until: number; note?: ScoreNote; tieIn?: boolean; tieOut?: boolean };
export const rhythmNames: Record<number, string> = { 1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: 'sixteenth', 32: 'thirty-second' };

export function barNoteLength(span: BarSpan, denominator: number) {
  const [count, unit] = span.marker.bar.meter.split('/').map(Number);
  return Math.max(1, Math.round((span.end - span.marker.at) * unit / (barFraction(span) * count * denominator)));
}

function alignAttacks(times: number[], slots: number[]) {
  // Assign distinct recorded attacks to strictly increasing grid points with the smallest total timing error.
  const width = slots.length;
  const costs = Array.from({ length: times.length + 1 }, () => Array(width + 1).fill(Infinity));
  costs[0].fill(0);
  for (let i = 1; i <= times.length; i++) {
    for (let j = 1; j <= width; j++) {
      const snap = costs[i - 1][j - 1] + (slots[j - 1] - times[i - 1]) ** 2;
      costs[i][j] = Math.min(costs[i][j - 1], snap);
    }
  }
  let j = width;
  const result = new Map<number, number>();
  for (let i = times.length; i > 0; i--) {
    while (j > i && costs[i][j] === costs[i][j - 1]) j--;
    result.set(times[i - 1], --j);
  }
  return result;
}

function spanGrid(span: BarSpan) {
  const grid = meterGrid(span.marker.bar);
  const last = grid.fractions.length - 1;
  const size = Math.min(span.slots ?? last, last);
  return { ...grid, offset: span.pickup ? last - size : 0, limit: span.pickup ? last : size };
}

export function barFraction(span: BarSpan) {
  if (span.slots === undefined) return 1;
  const { fractions, offset, limit } = spanGrid(span);
  return fractions[limit] - fractions[offset];
}

export function barGridPoints(span: BarSpan) {
  const { subdivisions, fractions, offset, limit } = spanGrid(span);
  const start = fractions[offset], duration = fractions[limit] - start;
  let slot = 0;
  return subdivisions.flatMap((count, beat) => Array.from({ length: count }, (_, subdivision) => {
    const index = slot++;
    return { index, beat: beat + 1, subdivision, count,
      at: span.marker.at + (fractions[index] - start) / duration * (span.end - span.marker.at) };
  })).filter(point => point.index >= offset && point.index < limit);
}

export function quantizeBar(span: BarSpan, events: TimedNote[]) {
  const { marker, end } = span;
  const { compound, subdivisions: fullSubdivisions, fractions: fullFractions, offset, limit } = spanGrid(span);
  const firstFraction = fullFractions[offset];
  const fractions = fullFractions.slice(offset, limit + 1).map(fraction =>
    (fraction - firstFraction) / (fullFractions[limit] - firstFraction));
  let prior = 0;
  const starts = fullSubdivisions.map(count => { const at = prior; prior += count; return at; });
  const boundaries = [...starts, prior];
  const visibleBeats = fullSubdivisions.flatMap((count, i) => {
    const size = Math.min(limit, starts[i] + count) - Math.max(offset, starts[i]);
    return size > 0 ? [{ size, tuplet: !compound && !isStraight(count) ? count : null }] : [];
  });
  const subdivisions = visibleBeats.map(beat => beat.size);
  const tuplets = visibleBeats.map(beat => beat.tuplet);
  const slots = fractions.map(fraction => marker.at + fraction * (end - marker.at));
  const source = events.filter(event => event.note.at < end && event.end > marker.at);
  const times = onsetTimes(source, marker.at, end);
  const slotCount = slots.length - 1;
  if (times.length > slotCount) return { parts: [], fractions, subdivisions, tuplets, warning: 'More attacks than grid positions. Add a barline or choose a finer beat subdivision.' };

  const attacks = alignAttacks(times, slots.slice(0, -1));
  const occupied = Array<boolean>(slotCount).fill(false);
  const parts: RhythmPart[] = [];
  function spell(from: number, to: number, note?: ScoreNote, held = false, continues = false) {
    for (let at = from; at < to;) {
      const slot = at + offset;
      const beat = starts.filter(start => start <= slot).length - 1;
      const count = fullSubdivisions[beat];
      const inBeat = slot - starts[beat];
      const remaining = to - at;
      let size: number, value: RhythmValue;
      if (!compound && isStraight(count) && inBeat === 0 && remaining >= count) {
        const straight = fullSubdivisions.slice(beat).findIndex(sub => !isStraight(sub));
        const beats = straight < 0 ? fullSubdivisions.length - beat : straight;
        const wholeBeats = [4, 3, 2, 1].find(length => length <= beats && boundaries[beat + length] - slot <= remaining)!;
        size = boundaries[beat + wholeBeats] - slot;
        const dottedQuarter = wholeBeats === 1 && beats >= 2 && remaining === count + fullSubdivisions[beat + 1] / 2;
        if (dottedQuarter) size = remaining;
        value = { denominator: wholeBeats === 4 ? 1 : wholeBeats >= 2 ? 2 : 4, dotted: dottedQuarter || wholeBeats === 3 };
      } else if (count === 8) {
        const room = Math.min(remaining, count - inBeat);
        size = [6, 4, 3, 2, 1].find(length => length <= room)!;
        value = { denominator: size >= 4 ? 8 : size >= 2 ? 16 : 32, dotted: size === 3 || size === 6 };
      } else if (count === 6 || count === 7) {
        const room = Math.min(remaining, count - inBeat);
        size = [6, 4, 3, 2, 1].find(length => length <= room)!;
        value = { denominator: size >= 4 ? 4 : size >= 2 ? 8 : 16, dotted: size === 3 || size === 6 };
      } else {
        const room = Math.min(remaining, count - inBeat);
        size = room >= 4 ? 4 : room === 3 && (compound || count === 4) ? 3 : room >= 2 ? 2 : 1;
        const unit = compound || count <= 3 ? 8 : 16;
        value = { denominator: size >= 3 ? unit / (size === 4 ? 4 : 2) : unit / size,
          dotted: size === 3 };
      }
      const until = at + size;
      parts.push({ ...value, at, until, note, tieIn: !!note && (held || at > from), tieOut: !!note && (continues || until < to) });
      at = until;
    }
  }
  for (const event of source) {
    if (event.note.midi === null) continue;
    const from = attacks.get(event.note.at) ?? 0;
    // An automatic release at a following attack uses that attack's assigned grid point.
    const to = event.end >= end ? slotCount : (attacks.get(event.end) ?? slots.reduce((best, ms, index) =>
      index > from && Math.abs(ms - event.end) < Math.abs(slots[best] - event.end) ? index : best, from + 1));
    const release = Math.max(from + 1, to);
    occupied.fill(true, from, release);
    spell(from, release, event.note, event.note.at < marker.at, event.end > end);
  }
  for (let at = 0; at < slotCount;) {
    if (occupied[at]) { at++; continue; }
    const next = occupied.indexOf(true, at);
    const until = next < 0 ? slotCount : next;
    spell(at, until);
    at = until;
  }
  return { parts: parts.sort((a, b) => a.at - b.at), fractions, subdivisions, tuplets, warning: '' };
}
