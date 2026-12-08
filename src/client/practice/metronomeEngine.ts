import { useSyncExternalStore } from 'react';
import {
  METRONOME_KEY, MetronomeCore, clampBpm, parseSettings, resizeAccents, sanitizeSettings, suggestedTrainerTarget, tapTempo, visibleBeat,
  type BeatEvent, type MetronomeSettings,
} from '../../shared/metronome';

/**
 * The ONE metronome of the Practice area: one engine, one audio clock, shared by every Practice route (landing, player,
 * library). It is a module singleton on purpose — navigating between those routes remounts the pages, and the metronome
 * must keep ticking through that. `PracticePage` disposes it when the user leaves Practice altogether.
 *
 * Rules that live here (and are tested in metronome.test.ts):
 *  - only an explicit `start()` makes sound. Opening the panel, `tap()` and editing a setting never start it, and a new
 *    visit starts stopped (only the settings are persisted, never "running");
 *  - starting pauses whatever the video is doing (`registerVideo`), keeping its position/range/selection, and cancels any
 *    pending "play this" request;
 *  - anything that makes the video play calls `videoStarted()`, which stops the metronome — last deliberate sound wins.
 */

export interface MetronomeSnapshot {
  running: boolean;
  /** The tempo being heard (the ramped one while the trainer runs); the start tempo when stopped. */
  bpm: number;
  /** The beat being heard, or -1. */
  beat: number;
  bar: number;
  settings: MetronomeSettings;
  /** Why it last stopped on its own ("video"), shown once in the panel. Cleared by the next start. */
  stoppedBy: 'video' | null;
  /** A start is waiting for the browser to release the audio device. Nothing is ticking and no video has been paused yet. */
  starting: boolean;
  /** Why the last start failed (audio blocked/unavailable/interrupted); cleared by the next start. */
  error: string | null;
}

export interface VideoHandoff {
  /** Pause the player where it is. Position, A/B range and the selected item are untouched. */
  pause(): void;
  /** Cancel a play that has been asked for but has not landed yet (an audition waiting for its player). */
  clearPending?(): void;
}

export interface EngineDeps {
  createContext: () => AudioContext;
  setInterval: (fn: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
  after: (fn: () => void, ms: number) => void;
  now: () => number;
  read: () => string | null;
  write: (text: string) => void;
}

const TICK_MS = 25;
const RESUME_TIMEOUT_MS = 2500;
/** Normal click and the slightly higher accent (a woodblock sits around 1 kHz). */
export const CLICK_HZ = 1000;
export const ACCENT_HZ = 1400;

const realDeps = (): EngineDeps => {
  let memory: string | null = null;   // private mode: settings still hold until reload
  return {
    createContext: () => new (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)({ latencyHint: 'interactive' }),
    setInterval: (fn, ms) => window.setInterval(fn, ms),
    clearInterval: (id) => window.clearInterval(id),
    after: (fn, ms) => { window.setTimeout(fn, ms); },
    now: () => performance.now(),
    read: () => { try { return window.localStorage.getItem(METRONOME_KEY) ?? memory; } catch { return memory; } },
    write: (text) => { memory = text; try { window.localStorage.setItem(METRONOME_KEY, text); } catch { /* kept in memory */ } },
  };
};

export class MetronomeEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private bus: GainNode | null = null;               // one per run, so Stop can fade it and drop every queued click at once
  private voices = new Set<OscillatorNode>();
  private queue: BeatEvent[] = [];
  private timer: number | null = null;
  private taps: number[] = [];
  private listeners = new Set<() => void>();
  private videos = new Set<VideoHandoff>();
  private core: MetronomeCore;
  private attempt = 0;   // bumps whenever a pending start is superseded (stop, video play, dispose, a new start)
  private snap: MetronomeSnapshot;

  constructor(private deps: EngineDeps = realDeps()) {
    const settings = parseSettings(deps.read());
    this.snap = { running: false, bpm: settings.bpm, beat: -1, bar: 0, settings, stoppedBy: null, starting: false, error: null };
    this.core = new MetronomeCore({ settings: () => this.snap.settings, schedule: (e) => this.sound(e) });
  }

  // ---- store
  subscribe = (cb: () => void) => { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; };
  getSnapshot = () => this.snap;
  private set(patch: Partial<MetronomeSnapshot>) {
    const next = { ...this.snap, ...patch };
    if ((Object.keys(patch) as (keyof MetronomeSnapshot)[]).every((k) => next[k] === this.snap[k])) return;
    this.snap = next;
    this.listeners.forEach((l) => l());
  }

  // ---- video handoff
  registerVideo(h: VideoHandoff) { this.videos.add(h); return () => { this.videos.delete(h); }; }
  /** Called by every path that makes the video play (deliberate or native). Stops the metronome; a no-op when it is not running. */
  videoStarted() { if (this.snap.running) this.stop('video'); else if (this.snap.starting) this.cancelStart('video'); }

  // ---- settings
  update(patch: Partial<MetronomeSettings>) {
    const cur = this.snap.settings;
    const merged = { ...cur, ...patch, trainer: { ...cur.trainer, ...(patch.trainer ?? {}) } };
    if (patch.beats !== undefined && patch.accents === undefined) merged.accents = resizeAccents(cur.accents, Math.round(patch.beats));
    const settings = sanitizeSettings(merged);
    const bpmChanged = settings.bpm !== cur.bpm;
    if (patch.trainer?.target === undefined && settings.bpm > cur.bpm && settings.bpm > settings.trainer.target) {
      settings.trainer.target = suggestedTrainerTarget(settings.bpm);
    }
    this.deps.write(JSON.stringify(settings));
    if (this.snap.running && bpmChanged) this.core.setBpm(settings.bpm);
    this.master?.gain.setTargetAtTime(settings.volume ** 2, this.ctx?.currentTime ?? 0, 0.01);
    this.set({ settings, ...(bpmChanged && !this.snap.running ? { bpm: settings.bpm } : {}) });
  }
  /** One tap. Sets the START tempo from the averaged taps and NEVER starts, stops or otherwise touches sound or the video. */
  tap() {
    const r = tapTempo(this.taps, this.deps.now());
    this.taps = r.taps;
    if (r.bpm !== null) this.update({ bpm: r.bpm });
    return r.bpm;
  }
  nudge(delta: number) { this.update({ bpm: clampBpm(this.snap.settings.bpm + delta) }); }

  // ---- transport
  private ensureContext() {
    if (!this.ctx) {
      this.ctx = this.deps.createContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.snap.settings.volume ** 2;
      this.master.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  /**
   * The only way to make sound. Must be called from a user gesture. If the browser has not yet released the audio device
   * (`suspended`), nothing is claimed until `resume()` actually leaves us `running`: no false "running", no clicks queued
   * into a dead clock, and the video is NOT paused for a metronome that never sounded. A stop, a video play or leaving
   * Practice while waiting cancels the start.
   */
  start() {
    if (this.snap.running || this.snap.starting) return;
    let ctx: AudioContext;
    try { ctx = this.ensureContext(); } catch { this.set({ error: 'This browser has no audio output for the metronome.' }); return; }
    const mine = ++this.attempt;
    if (ctx.state === 'running') { this.begin(ctx); return; }
    this.set({ starting: true, error: null, stoppedBy: null });
    let done = false;
    const fail = (msg: string) => { if (done) return; done = true; if (mine === this.attempt) { this.attempt++; this.set({ starting: false, error: msg }); } };
    this.deps.after(() => fail('Audio did not start — the browser kept it blocked. Tap Start again.'), RESUME_TIMEOUT_MS);
    Promise.resolve(ctx.resume?.()).then(() => {
      if (done) return;
      done = true;
      if (mine !== this.attempt || this.ctx !== ctx) return;   // superseded: stopped, a video started, or we left Practice
      if (ctx.state !== 'running') { this.attempt++; this.set({ starting: false, error: 'Audio could not start — the browser refused it. Tap Start again.' }); return; }
      this.begin(ctx);
    }, () => { fail('Audio could not start — the browser refused it. Tap Start again.'); });
  }

  /** Audio is confirmed running: only now pause the video and start ticking. */
  private begin(ctx: AudioContext) {
    for (const v of this.videos) { v.clearPending?.(); v.pause(); }
    ctx.onstatechange = () => { if (this.snap.running && ctx.state !== 'running') this.interrupted(); };
    this.bus = ctx.createGain();
    this.bus.connect(this.master as GainNode);
    this.queue = [];
    this.core.start(ctx.currentTime, this.snap.settings.bpm);
    this.set({ running: true, starting: false, error: null, bpm: this.snap.settings.bpm, beat: -1, bar: 0, stoppedBy: null });
    this.timer = this.deps.setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  /** The OS/browser took the audio device away mid-run (phone call, tab suspended): stop honestly instead of showing a ticking bar. */
  private interrupted() {
    this.stop();
    this.set({ error: 'Audio was interrupted, so the metronome stopped. Tap Start to resume.' });
  }

  private cancelStart(by: 'video' | null = null) { this.attempt++; this.set({ starting: false, stoppedBy: by }); }

  stop(by: 'video' | null = null) {
    if (this.snap.starting) { this.cancelStart(by); return; }
    if (!this.snap.running) return;
    this.core.stop();
    if (this.timer !== null) { this.deps.clearInterval(this.timer); this.timer = null; }
    this.silence();
    this.queue = [];
    this.set({ running: false, bpm: this.snap.settings.bpm, beat: -1, bar: 0, stoppedBy: by });
  }

  toggle() { if (this.snap.running || this.snap.starting) this.stop(); else this.start(); }

  /** Leaving Practice: stop, release the audio device, forget nothing that is persisted. Safe to call twice. */
  dispose() {
    this.stop();
    this.attempt++;
    this.taps = [];
    const ctx = this.ctx; this.ctx = null; this.master = null; this.bus = null;
    if (ctx) ctx.onstatechange = null;
    void ctx?.close?.().catch(() => undefined);
  }

  private tick() {
    const ctx = this.ctx;
    if (!ctx || !this.snap.running) return;
    this.core.tick(ctx.currentTime);
    const now = ctx.currentTime;
    const e = visibleBeat(this.queue, now);
    if (e) {
      const i = this.queue.indexOf(e);
      if (i > 0) this.queue.splice(0, i);   // keep the current one, drop what is behind it
      this.set({ beat: e.beat, bar: e.bar, bpm: e.bpm });
    }
  }

  // ---- sound
  private sound(e: BeatEvent) {
    const ctx = this.ctx, bus = this.bus;
    if (!ctx || !bus) return;
    this.queue.push(e);
    const t = Math.max(e.time, ctx.currentTime);
    const f = e.accent ? ACCENT_HZ : CLICK_HZ;
    const peak = e.accent ? 0.95 : 0.7;
    // A short, dry "wood block": a sine that falls a little in pitch, a quieter inharmonic partial, a 55 ms decay, rounded off at 4.5 kHz.
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(peak, t + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass'; tone.frequency.value = 4500;
    env.connect(tone); tone.connect(bus);
    for (const [mult, gain] of [[1, 1], [2.4, 0.28]] as const) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(f * mult * 1.06, t);
      o.frequency.exponentialRampToValueAtTime(f * mult, t + 0.012);
      const g = ctx.createGain(); g.gain.value = gain;
      o.connect(g); g.connect(env);
      o.start(t); o.stop(t + 0.07);
      this.voices.add(o);
      o.onended = () => { this.voices.delete(o); try { o.disconnect(); g.disconnect(); } catch { /* gone */ } };
    }
  }

  /** Drop every queued and sounding click: fade the run's bus out in a few ms (no pop) and cut the voices behind it. */
  private silence() {
    const ctx = this.ctx, bus = this.bus;
    this.bus = null;
    if (!ctx || !bus) return;
    bus.gain.cancelScheduledValues(ctx.currentTime);
    bus.gain.setTargetAtTime(0, ctx.currentTime, 0.004);
    const voices = [...this.voices];
    this.voices.clear();
    this.deps.after(() => { for (const o of voices) { try { o.stop(); o.disconnect(); } catch { /* already ended */ } } try { bus.disconnect(); } catch { /* gone */ } }, 40);
  }
}

export const metronome = new MetronomeEngine();

export function useMetronome(): MetronomeSnapshot {
  return useSyncExternalStore(metronome.subscribe, metronome.getSnapshot, metronome.getSnapshot);
}
