import { describe, expect, it } from 'vitest';
import { scoreTempo } from './scoreTempo';
import type { ScoreNote } from './score';

function bar(at: number, meter: NonNullable<ScoreNote['bar']>['meter'] = '4/4', pickup?: NonNullable<ScoreNote['bar']>['pickup']): ScoreNote {
  return { id: String(at), at, midi: null, release: null, bar: { meter, tuplets: [], pickup } };
}

describe('score tempo', () => {
  it('uses complete measures and ignores unmarked fragments', () => {
    expect(scoreTempo([bar(500), bar(2500)], 0, 3000)).toEqual({ bpm: 120, variable: false });
    expect(scoreTempo([bar(500)], 0, 3000)).toBeNull();
  });
  it('uses quarter-note units across meters', () => {
    expect(scoreTempo([bar(0, '3/4'), bar(1500, '6/8'), bar(3000)], 0, 3000))
      .toEqual({ bpm: 120, variable: false });
  });
  it('uses the explicit pickup length when no complete bar exists', () => {
    expect(scoreTempo([bar(500, '4/4', { at: 0, slots: 4 })], 0, 1000))
      .toEqual({ bpm: 120, variable: false });
  });
  it('returns a time-weighted average for variable tempos', () => {
    expect(scoreTempo([bar(0), bar(2000), bar(5000)], 0, 5000))
      .toEqual({ bpm: 96, variable: true });
  });
});
