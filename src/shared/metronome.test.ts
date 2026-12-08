import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS, LOOKAHEAD_S, MetronomeCore, TAP_IDLE_MS, parseSettings, resizeAccents, sanitizeSettings, tapTempo, visibleBeat,
  type BeatEvent, type MetronomeSettings,
} from './metronome';

const run = (settings: Partial<MetronomeSettings>, bpm: number, seconds: number, mutate?: (t: number) => void) => {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const events: BeatEvent[] = [];
  const core = new MetronomeCore({ settings: () => s, schedule: (e) => events.push(e) });
  core.start(0, bpm);
  for (let t = 0; t <= seconds; t += 0.025) { mutate?.(t); core.tick(t); }
  return { events, core };
};

describe('scheduler', () => {
  it('spaces beats 60/bpm apart on the audio clock and numbers beats within bars', () => {
    const { events } = run({ beats: 3, accents: [true, false, false] }, 120, 4);
    expect(events.slice(0, 7).map((e) => e.beat)).toEqual([0, 1, 2, 0, 1, 2, 0]);
    for (let i = 1; i < events.length; i++) expect(events[i].time - events[i - 1].time).toBeCloseTo(0.5, 9);
    expect(events[3].bar).toBe(1);
  });
  it('never schedules further ahead than the lookahead, and never schedules a beat twice', () => {
    const events: BeatEvent[] = [];
    const core = new MetronomeCore({ settings: () => DEFAULT_SETTINGS, schedule: (e) => events.push(e) });
    core.start(10, 100);
    core.tick(10);
    expect(events.every((e) => e.time < 10 + LOOKAHEAD_S)).toBe(true);
    const n = events.length; core.tick(10); expect(events.length).toBe(n);
  });
  it('accent pattern follows the toggles: any beats, or none', () => {
    expect(run({ beats: 4, accents: [true, false, true, false] }, 200, 2).events.slice(0, 4).map((e) => e.accent)).toEqual([true, false, true, false]);
    expect(run({ beats: 4, accents: [false, false, false, false] }, 200, 2).events.every((e) => !e.accent)).toBe(true);
    expect(run({ beats: 2, accents: [false, true] }, 200, 2).events.slice(0, 4).map((e) => e.accent)).toEqual([false, true, false, true]);
  });
  it('a stalled timer resyncs instead of bursting a backlog', () => {
    const events: BeatEvent[] = [];
    const core = new MetronomeCore({ settings: () => DEFAULT_SETTINGS, schedule: (e) => events.push(e) });
    core.start(0, 120); core.tick(0);
    const before = events.length;
    core.tick(30);   // tab was frozen for 30s
    expect(events.length - before).toBeLessThanOrEqual(2);
    expect(events[events.length - 1].time).toBeGreaterThanOrEqual(30);
  });
  it('stop is clean: nothing more is scheduled', () => {
    const events: BeatEvent[] = [];
    const core = new MetronomeCore({ settings: () => DEFAULT_SETTINGS, schedule: (e) => events.push(e) });
    core.start(0, 120); core.tick(0); core.stop();
    const n = events.length; core.tick(5);
    expect(events.length).toBe(n);
  });
  it('shortening the bar while running wraps cleanly', () => {
    let beats = 4;
    const events: BeatEvent[] = [];
    const core = new MetronomeCore({ settings: () => ({ ...DEFAULT_SETTINGS, beats, accents: resizeAccents([true], beats) }), schedule: (e) => events.push(e) });
    core.start(0, 120);
    for (let t = 0; t < 0.6; t += 0.025) core.tick(t);
    beats = 2;
    for (let t = 0.6; t < 4; t += 0.025) core.tick(t);
    expect(events.every((e) => e.beat < (e.time < 1 ? 4 : 4))).toBe(true);
    expect(events[events.length - 1].beat).toBeLessThan(2);
  });
});

describe('speed trainer', () => {
  const trainer = (o: Partial<MetronomeSettings['trainer']>) => ({ enabled: true, step: 10, everyBars: 2, target: 140, ...o });
  it('adds the step every N completed bars, on beat one, and the tempo of a bar never changes mid-bar', () => {
    const { events } = run({ beats: 4, accents: [true, false, false, false], trainer: trainer({}) }, 100, 30);
    const bars = new Map<number, Set<number>>();
    for (const e of events) { if (!bars.has(e.bar)) bars.set(e.bar, new Set()); bars.get(e.bar)!.add(e.bpm); }
    for (const [, set] of bars) expect(set.size).toBe(1);                     // one tempo per bar
    expect([0, 1, 2, 3, 4, 5].map((b) => [...bars.get(b)!][0])).toEqual([100, 100, 110, 110, 120, 120]);
    const firstOfBar2 = events.find((e) => e.bar === 2 && e.beat === 0)!;
    expect(firstOfBar2.bpm).toBe(110);
  });
  it('caps at the target and holds it', () => {
    const { events, core } = run({ beats: 2, accents: [true, false], trainer: trainer({ step: 25, everyBars: 1, target: 130 }) }, 100, 20);
    const tempos = [...new Set(events.map((e) => e.bpm))];
    expect(tempos).toEqual([100, 125, 130]);
    expect(core.bpm).toBe(130);
  });
  it('a start tempo above the target holds (never ramps down)', () => {
    const { events } = run({ beats: 2, accents: [true, false], trainer: trainer({ step: 5, everyBars: 1, target: 90 }) }, 120, 6);
    expect([...new Set(events.map((e) => e.bpm))]).toEqual([120]);
  });
  it('does nothing when the trainer is off', () => {
    const { events } = run({ trainer: trainer({ enabled: false }) }, 100, 20);
    expect([...new Set(events.map((e) => e.bpm))]).toEqual([100]);
  });
  it('a manual tempo change applies from the next beat and the ramp continues from it', () => {
    let done = false;
    const s = { ...DEFAULT_SETTINGS, beats: 2, accents: [true, false], trainer: trainer({ step: 10, everyBars: 1, target: 200 }) };
    const events: BeatEvent[] = [];
    const core = new MetronomeCore({ settings: () => s, schedule: (e) => events.push(e) });
    core.start(0, 100);
    for (let t = 0; t < 3; t += 0.025) { if (t >= 1 && !done) { done = true; core.setBpm(150); } core.tick(t); }
    expect(events.some((e) => e.bpm >= 150)).toBe(true);
    expect(Math.min(...events.filter((e) => e.time > 2).map((e) => e.bpm))).toBeGreaterThanOrEqual(150);
  });
});

describe('tap tempo', () => {
  it('needs two taps, averages the intervals, and is silent about everything else', () => {
    let r = tapTempo([], 1000); expect(r.bpm).toBeNull();
    r = tapTempo(r.taps, 1500); expect(r.bpm).toBe(120);
    r = tapTempo(r.taps, 2020); expect(r.bpm).toBe(Math.round(60000 / ((2020 - 1000) / 2)));
  });
  it('averages only the most recent taps', () => {
    let taps: number[] = []; let bpm: number | null = null;
    for (const t of [0, 1000, 2000, 3000, 4000, 5000, 6000, 6400, 6800, 7200, 7600, 8000]) ({ taps, bpm } = tapTempo(taps, t));
    expect(bpm).toBe(150);   // the last five intervals are 400ms
  });
  it('an idle gap starts a new run', () => {
    let r = tapTempo([], 0); r = tapTempo(r.taps, 500);
    r = tapTempo(r.taps, 500 + TAP_IDLE_MS + 1);
    expect(r.bpm).toBeNull(); expect(r.taps).toHaveLength(1);
  });
  it('clamps absurd tempos', () => {
    expect(tapTempo([0], 10).bpm).toBe(300);
    expect(tapTempo([0], 2000).bpm).toBe(30);
  });
});

describe('tap tempo — the whole supported range', () => {
  it('taps at the slowest tempos register: 20 BPM (3000 ms) and 25 BPM (2400 ms)', () => {
    let r = tapTempo([], 0); expect(r.bpm).toBeNull();
    r = tapTempo(r.taps, 3000); expect(r.bpm).toBe(20);
    r = tapTempo(r.taps, 6000); expect(r.bpm).toBe(20);
    let q = tapTempo([], 0); q = tapTempo(q.taps, 2400); expect(q.bpm).toBe(25);
  });
  it('slow taps with ordinary jitter still count; only a pause past the window resets', () => {
    let r = tapTempo([], 0); r = tapTempo(r.taps, 3400); expect(r.bpm).toBe(20);   // 17.6 clamps to the floor
    expect(TAP_IDLE_MS).toBeGreaterThanOrEqual(3000 + 1000);
    const again = tapTempo(r.taps, 3400 + TAP_IDLE_MS + 1); expect(again.bpm).toBeNull(); expect(again.taps).toHaveLength(1);
  });
});

describe('settings', () => {
  it('sanitises garbage and keeps accents the same length as beats', () => {
    const s = sanitizeSettings({ bpm: 9999, beats: 99, accents: [true, 'x'], volume: 7, trainer: { step: -3, everyBars: 0, target: 5, enabled: 1 } });
    expect(s.bpm).toBe(300); expect(s.beats).toBe(12); expect(s.accents).toHaveLength(12); expect(s.accents[0]).toBe(true); expect(s.accents[1]).toBe(false);
    expect(s.volume).toBe(1); expect(s.trainer).toEqual({ enabled: false, step: 1, everyBars: 1, target: 20 });
  });
  it('round-trips and survives corrupt storage', () => {
    const s = { ...DEFAULT_SETTINGS, bpm: 73, beats: 3, accents: [false, true, false] };
    expect(parseSettings(JSON.stringify(s))).toEqual(s);
    expect(parseSettings('{nope')).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
  });
  it('an all-false accent pattern is preserved (no accents is a real choice)', () => {
    expect(sanitizeSettings({ beats: 4, accents: [false, false, false, false] }).accents).toEqual([false, false, false, false]);
  });
});

describe('visibleBeat', () => {
  it('is the last beat whose time has passed', () => {
    const q = [0.1, 0.6, 1.1].map((time, i) => ({ time, beat: i, bar: 0, accent: false, bpm: 100 }));
    expect(visibleBeat(q, 0.05)).toBeNull(); expect(visibleBeat(q, 0.7)!.beat).toBe(1); expect(visibleBeat(q, 5)!.beat).toBe(2);
  });
});
