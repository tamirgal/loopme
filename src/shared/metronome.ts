import { namespace } from './deployment';
/**
 * Practice metronome — the pure layer: settings (validation + persistence shape), tap tempo, and the beat/bar/trainer
 * scheduler. Nothing here touches Web Audio, timers or the DOM: the scheduler is handed a clock and a `schedule`
 * callback, so the ramp, the accent pattern and the late-timer behaviour are all testable with a fake clock.
 */

export const MIN_BPM = 20;
export const MAX_BPM = 300;
export const MIN_BEATS = 1;
export const MAX_BEATS = 12;
export const METRONOME_KEY = namespace + ':metronome:v1';

export interface Trainer {
  enabled: boolean;
  /** BPM added each time `everyBars` bars have been completed. Always a positive whole number. */
  step: number;
  everyBars: number;
  /** The tempo the ramp stops at and then holds. */
  target: number;
}

export interface MetronomeSettings {
  /** The START tempo — what a session begins at. The ramped tempo is runtime state and is never stored here. */
  bpm: number;
  beats: number;
  /** One flag per beat (`accents.length === beats`): true = the higher, stronger click. All false = no accents. */
  accents: boolean[];
  /** 0..1 */
  volume: number;
  trainer: Trainer;
}

export const DEFAULT_SETTINGS: MetronomeSettings = {
  bpm: 90, beats: 4, accents: [true, false, false, false], volume: 0.6,
  trainer: { enabled: false, step: 5, everyBars: 4, target: 120 },
};

const int = (v: unknown, lo: number, hi: number, d: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};
export const clampBpm = (v: number) => int(v, MIN_BPM, MAX_BPM, DEFAULT_SETTINGS.bpm);
export const suggestedTrainerTarget = (bpm: number) => clampBpm(bpm + 30);

/** A bar of `n` beats with the accent pattern kept where it still fits; new beats are unaccented. */
export function resizeAccents(accents: boolean[], n: number): boolean[] {
  return Array.from({ length: n }, (_, i) => accents[i] ?? false);
}

/** Anything (including `null` or garbage from storage) → a complete, valid settings object. */
export function sanitizeSettings(raw: unknown): MetronomeSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const t = (o.trainer && typeof o.trainer === 'object' ? o.trainer : {}) as Record<string, unknown>;
  const beats = int(o.beats, MIN_BEATS, MAX_BEATS, DEFAULT_SETTINGS.beats);
  const accents = Array.isArray(o.accents) ? resizeAccents(o.accents.map((a) => a === true), beats)
    : resizeAccents(beats === DEFAULT_SETTINGS.beats ? DEFAULT_SETTINGS.accents : [true], beats);
  const volume = typeof o.volume === 'number' && Number.isFinite(o.volume) ? Math.min(1, Math.max(0, o.volume)) : DEFAULT_SETTINGS.volume;
  return {
    bpm: int(o.bpm, MIN_BPM, MAX_BPM, DEFAULT_SETTINGS.bpm), beats, accents, volume,
    trainer: {
      enabled: t.enabled === true,
      step: int(t.step, 1, 100, DEFAULT_SETTINGS.trainer.step),
      everyBars: int(t.everyBars, 1, 99, DEFAULT_SETTINGS.trainer.everyBars),
      target: int(t.target, MIN_BPM, MAX_BPM, DEFAULT_SETTINGS.trainer.target),
    },
  };
}

export function parseSettings(text: string | null): MetronomeSettings {
  try { return sanitizeSettings(text ? JSON.parse(text) : null); } catch { return sanitizeSettings(null); }
}

// ------------------------------------------------------------------ tap tempo

/** A pause longer than this starts a new tapping run: the slowest supported tempo (MIN_BPM = 20 → 3000 ms between taps) plus 1 s of jitter. */
export const TAP_IDLE_MS = 60000 / MIN_BPM + 1000;
const TAP_WINDOW = 6;   // taps averaged (5 intervals)

/**
 * Add one tap. Returns the new tap list and, from the second tap of a run, the averaged tempo. Pure: the caller keeps
 * the list. Taps never start or stop sound — that is the caller's rule, and this function has no way to break it.
 */
export function tapTempo(taps: readonly number[], now: number): { taps: number[]; bpm: number | null } {
  const last = taps[taps.length - 1];
  const run = last !== undefined && now - last <= TAP_IDLE_MS && now >= last ? [...taps, now] : [now];
  const recent = run.slice(-TAP_WINDOW);
  if (recent.length < 2) return { taps: recent, bpm: null };
  const avg = (recent[recent.length - 1] - recent[0]) / (recent.length - 1);
  return { taps: recent, bpm: avg > 0 ? clampBpm(60000 / avg) : null };
}

// ------------------------------------------------------------------ scheduler

/** One scheduled click. `time` is on the caller's clock, in SECONDS. `bpm` is the tempo from this beat on. */
export interface BeatEvent { time: number; beat: number; bar: number; accent: boolean; bpm: number; }

export interface CoreDeps {
  /** Read live every tick, so a settings change applies to the next beat without restarting. */
  settings: () => MetronomeSettings;
  schedule: (e: BeatEvent) => void;
}

/** How far ahead of the clock beats are handed to the audio layer, and how late a tick may be before we resync. */
export const LOOKAHEAD_S = 0.25;
export const START_DELAY_S = 0.06;
const MISSED_S = 0.1;

/**
 * Lookahead scheduler. `tick(now)` schedules every beat that falls before `now + LOOKAHEAD_S`; the caller runs it on a
 * short interval and passes the AUDIO clock, so the interval's jitter never reaches the sound. A beat's spacing is
 * computed from the tempo of the beat that PRECEDES it, and the trainer raises the tempo only as bar-line one is
 * emitted — so the ramp changes on beat one, never mid-bar.
 */
export class MetronomeCore {
  private nextTime = 0;
  private beat = 0;
  private bar = 0;            // completed bars since start
  private live = 0;
  private running = false;

  constructor(private deps: CoreDeps) {}

  get isRunning() { return this.running; }
  /** The tempo the NEXT scheduled beat will use. */
  get bpm() { return this.live; }

  start(now: number, bpm: number) {
    this.running = true; this.beat = 0; this.bar = 0; this.live = clampBpm(bpm); this.nextTime = now + START_DELAY_S;
  }
  stop() { this.running = false; }

  /** A manual tempo change while running: the new tempo applies from the next beat, the ramp carries on from it. */
  setBpm(bpm: number) { this.live = clampBpm(bpm); }

  tick(now: number) {
    if (!this.running) return;
    if (this.nextTime < now - MISSED_S) this.nextTime = now + START_DELAY_S;   // the page stalled: resume cleanly, never burst
    while (this.running && this.nextTime < now + LOOKAHEAD_S) {
      const s = this.deps.settings();
      if (this.beat >= s.beats) this.beat = 0;                      // the bar got shorter while running
      this.deps.schedule({ time: this.nextTime, beat: this.beat, bar: this.bar, accent: !!s.accents[this.beat], bpm: this.live });
      this.nextTime += 60 / this.live;
      this.beat += 1;
      if (this.beat >= s.beats) {                                   // the next beat is beat one of a new bar
        this.beat = 0; this.bar += 1;
        const t = s.trainer;
        if (t.enabled && this.bar % t.everyBars === 0 && this.live < t.target) this.live = Math.min(t.target, this.live + t.step);
      }
    }
  }
}

/** The beat to highlight at `now`: the last scheduled event whose time has passed (none before the first click). */
export function visibleBeat(queue: readonly BeatEvent[], now: number): BeatEvent | null {
  let cur: BeatEvent | null = null;
  for (const e of queue) { if (e.time <= now) cur = e; else break; }
  return cur;
}
