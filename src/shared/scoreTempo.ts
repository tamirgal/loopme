import type { ScoreNote } from './score';
import { barMarkers, barSpans, pickupGrid } from './scoreBars';

export interface ScoreTempo {
  bpm: number;
  variable: boolean;
}

/** Quarter-note BPM, averaged by elapsed time across explicitly timed measures. */
export function scoreTempo(score: ScoreNote[], start: number, end: number): ScoreTempo | null {
  const markers = barMarkers(score);
  const spans = barSpans(markers, start, end);
  const samples = spans.map(({ marker, end }) => {
    const [count, unit] = marker.bar.meter.split('/').map(Number);
    return { quarters: count * 4 / unit, ms: end - marker.at };
  });
  // An explicitly sized pickup has independent timing information. Unmarked
  // leading/trailing fragments do not establish the number of beats.
  const first = markers.filter(marker => marker.at >= start && marker.at <= end)
    .sort((a, b) => a.at - b.at)[0];
  const pickup = first?.bar.pickup;
  if (pickup && pickup.at >= start && pickup.at < first.at) {
    const grid = pickupGrid(first.bar.meter);
    const [count, unit] = first.bar.meter.split('/').map(Number);
    if (pickup.slots < grid.slots) samples.push({
      quarters: count * 4 / unit * pickup.slots / grid.slots,
      ms: first.at - pickup.at,
    });
  }
  if (!samples.length) return null;
  const bpm = 60_000 * samples.reduce((total, sample) => total + sample.quarters, 0)
    / samples.reduce((total, sample) => total + sample.ms, 0);
  return {
    bpm,
    variable: samples.some(sample => Math.abs(60_000 * sample.quarters / sample.ms / bpm - 1) > 0.05),
  };
}
