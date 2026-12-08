import { describe, expect, it, vi } from 'vitest';
import { METRONOME_KEY } from '../../shared/metronome';
import { ACCENT_HZ, CLICK_HZ, MetronomeEngine, type EngineDeps } from './metronomeEngine';

/** A fake audio graph that records what was scheduled, driven by a manual clock. */
function rig(stored: string | null = null, opts: { state?: string; resume?: 'ok' | 'reject' | 'stay' | 'manual' } = {}) {
  const clock = { audio: 0, perf: 0 };
  let release: (() => void) | null = null;
  const osc: { start: number; stop: number; hz: number; stoppedNow: boolean }[] = [];
  const created = { ctx: 0, closed: 0, resumed: 0 };
  const store: { text: string | null } = { text: stored };
  let timers: { id: number; fn: () => void }[] = []; let nextId = 1; const later: { fn: () => void }[] = [];
  const param = () => ({ value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
  const node = () => ({ connect() {}, disconnect() {}, gain: param(), frequency: param(), type: '' });
  const ctx = {
    get currentTime() { return clock.audio; }, state: opts.state ?? 'running', destination: node(), onstatechange: null as null | (() => void),
    resume: () => { created.resumed++; const m = opts.resume ?? 'ok';
      if (m === 'reject') return Promise.reject(new Error('blocked'));
      if (m === 'manual') return new Promise<void>((res) => { release = () => { ctx.state = 'running'; res(); }; });
      if (m === 'ok') ctx.state = 'running';
      return Promise.resolve(); }, close: () => { created.closed++; return Promise.resolve(); },
    createGain: node, createBiquadFilter: node,
    createOscillator: () => {
      const rec = { start: 0, stop: 0, hz: 0, stoppedNow: false };
      osc.push(rec);
      const o = { ...node(), frequency: { ...param(), setValueAtTime: (v: number) => { rec.hz = v; } }, onended: null as null | (() => void),
        start: (t: number) => { rec.start = t; }, stop: (t?: number) => { if (t === undefined) rec.stoppedNow = true; else rec.stop = t; } };
      return o;
    },
  };
  const deps: EngineDeps = {
    createContext: () => { created.ctx++; return ctx as unknown as AudioContext; },
    setInterval: (fn) => { const id = nextId++; timers.push({ id, fn }); return id; },
    clearInterval: (id) => { timers = timers.filter((t) => t.id !== id); },
    after: (fn) => { later.push({ fn }); },
    now: () => clock.perf, read: () => store.text, write: (t) => { store.text = t; },
  };
  const engine = new MetronomeEngine(deps);
  /** advance the audio clock (and wall clock) in 25ms steps, firing the scheduler interval each step */
  const advance = (s: number) => { for (let i = 0; i < Math.round(s / 0.025); i++) { clock.audio += 0.025; clock.perf += 25; timers.forEach((t) => t.fn()); } };
  return { engine, clock, osc, created, store, advance, ctx, release: () => release?.(), timers: () => timers.length, flush: () => later.splice(0).forEach((l) => l.fn()) };
}

describe('MetronomeEngine — explicit start only', () => {
  it('opening settings, tapping tempo and nudging never start sound, create audio, or touch the video', () => {
    const { engine, created, osc, advance } = rig();
    const pause = vi.fn(); engine.registerVideo({ pause });
    engine.update({ volume: 0.3 }); engine.nudge(+1); engine.nudge(-1);
    engine.tap(); engine.tap(); engine.tap();
    advance(2);
    expect(engine.getSnapshot().running).toBe(false);
    expect(created.ctx).toBe(0); expect(osc).toHaveLength(0); expect(pause).not.toHaveBeenCalled();
  });
  it('raises the target only when the starting tempo increases above it', () => {
    const { engine } = rig();
    engine.update({ bpm: 150 });
    expect(engine.getSnapshot().settings.trainer.target).toBe(180);
    engine.update({ trainer: { ...engine.getSnapshot().settings.trainer, target: 195 } });
    engine.update({ volume: 0.2 });
    expect(engine.getSnapshot().settings.trainer.target).toBe(195);
    engine.nudge(-1);
    expect(engine.getSnapshot().settings.trainer.target).toBe(195);
    engine.update({ bpm: 165 });
    expect(engine.getSnapshot().settings.trainer.target).toBe(195);
    engine.update({ bpm: 195 });
    expect(engine.getSnapshot().settings.trainer.target).toBe(195);
    engine.nudge(1);
    expect(engine.getSnapshot().settings.trainer.target).toBe(226);
    engine.update({ bpm: 290 });
    expect(engine.getSnapshot().settings.trainer.target).toBe(300);
  });
  it('a new visit never auto-starts, but restores the saved settings (start tempo included)', () => {
    const a = rig();
    a.engine.update({ bpm: 77, beats: 3, trainer: { enabled: true, step: 7, everyBars: 2, target: 99 } });
    const b = rig(a.store.text);
    const s = b.engine.getSnapshot();
    expect(s.running).toBe(false); expect(s.bpm).toBe(77); expect(s.settings.beats).toBe(3); expect(s.settings.trainer).toEqual({ enabled: true, step: 7, everyBars: 2, target: 99 });
    expect(JSON.parse(a.store.text as string).running).toBeUndefined();
    expect(METRONOME_KEY).toContain('metronome');
  });
  it('start makes clicks on the audio clock; the accent is higher than the plain click', () => {
    const { engine, osc, advance } = rig();
    engine.update({ bpm: 120, beats: 4, accents: [true, false, false, false] });
    engine.start(); advance(3.6);
    const firsts = osc.filter((_, i) => i % 2 === 0);   // each click = fundamental + partial
    expect(firsts.slice(0, 4).map((o) => Math.round(o.hz / 1.06))).toEqual([ACCENT_HZ, CLICK_HZ, CLICK_HZ, CLICK_HZ]);
    for (let i = 1; i < 6; i++) expect(firsts[i].start - firsts[i - 1].start).toBeCloseTo(0.5, 6);
  });
  it('stop is clean: the timer is gone, queued clicks are cut, nothing more is scheduled', () => {
    const { engine, osc, advance, timers, flush } = rig();
    engine.start(); advance(0.5);
    expect(timers()).toBe(1);
    engine.stop();
    expect(timers()).toBe(0);
    const n = osc.length; advance(3); expect(osc.length).toBe(n);
    flush();
    expect(osc.every((o) => o.stoppedNow || o.stop > 0)).toBe(true);
    expect(engine.getSnapshot()).toMatchObject({ running: false, beat: -1 });
    engine.stop(); engine.stop();   // idempotent
  });
  it('dispose releases the audio device and a later start builds a fresh one', () => {
    const { engine, created, advance } = rig();
    engine.start(); advance(0.2); engine.dispose(); engine.dispose();
    expect(created.closed).toBe(1);
    engine.start(); expect(created.ctx).toBe(2); engine.stop();
  });
});

describe('MetronomeEngine — display follows what is heard', () => {
  it('reports the current beat only once its click time has passed, and the ramped tempo from beat one', () => {
    const { engine, advance } = rig();
    engine.update({ bpm: 120, beats: 2, accents: [true, false], trainer: { enabled: true, step: 20, everyBars: 1, target: 160 } });
    engine.start();
    const seen: number[] = [];
    engine.subscribe(() => seen.push(engine.getSnapshot().bpm));
    advance(0.04); expect(engine.getSnapshot().beat).toBe(-1);   // first click is START_DELAY (60ms) away
    advance(0.05); expect(engine.getSnapshot().beat).toBe(0);
    advance(5);
    expect(new Set(seen)).toEqual(new Set([120, 140, 160]));
    expect(engine.getSnapshot().bpm).toBe(160);
    expect(engine.getSnapshot().settings.bpm).toBe(120);   // the START tempo is untouched, so the next session can repeat it
  });
  it('stopping returns the display to the start tempo; the next start begins there again', () => {
    const { engine, advance } = rig();
    engine.update({ bpm: 100, beats: 1, accents: [true], trainer: { enabled: true, step: 10, everyBars: 1, target: 130 } });
    engine.start(); advance(3); expect(engine.getSnapshot().bpm).toBeGreaterThan(100);
    engine.stop(); expect(engine.getSnapshot().bpm).toBe(100);
    engine.start(); advance(0.2); expect(engine.getSnapshot().bpm).toBe(100);
  });
  it('manual BPM change while running applies from the next beat', () => {
    const { engine, osc, advance } = rig();
    engine.update({ bpm: 60, beats: 4 }); engine.start(); advance(0.3);
    engine.update({ bpm: 120 }); advance(3);
    const t = osc.filter((_, i) => i % 2 === 0).map((o) => o.start);
    expect(t[t.length - 1] - t[t.length - 2]).toBeCloseTo(0.5, 6);
  });
});

describe('MetronomeEngine — handoff with the video', () => {
  it('starting pauses the video and cancels a pending play, leaving everything else alone', () => {
    const { engine } = rig();
    const pause = vi.fn(), clearPending = vi.fn();
    engine.registerVideo({ pause, clearPending });
    engine.start();
    expect(clearPending).toHaveBeenCalledTimes(1); expect(pause).toHaveBeenCalledTimes(1);
    engine.stop(); expect(pause).toHaveBeenCalledTimes(1);   // stopping does not resume anything
  });
  it('a video that starts playing stops the metronome (and says why); an unregistered video is not paused', () => {
    const { engine, osc, advance } = rig();
    const pause = vi.fn(); const off = engine.registerVideo({ pause });
    engine.start(); advance(0.5);
    engine.videoStarted();
    expect(engine.getSnapshot()).toMatchObject({ running: false, stoppedBy: 'video' });
    const n = osc.length; advance(2); expect(osc.length).toBe(n);
    off(); pause.mockClear(); engine.start(); expect(pause).not.toHaveBeenCalled();
    expect(engine.getSnapshot().stoppedBy).toBeNull();
  });
  it('videoStarted while stopped is inert (the page calls it for every play)', () => {
    const { engine } = rig(); const l = vi.fn(); engine.subscribe(l);
    engine.videoStarted(); expect(l).not.toHaveBeenCalled();
  });
  it('without Web Audio nothing starts and the video is not paused', () => {
    const e = new MetronomeEngine({ createContext: () => { throw new Error('no audio'); }, setInterval: () => 1, clearInterval: () => {}, after: () => {}, now: () => 0, read: () => null, write: () => {} });
    const pause = vi.fn(); e.registerVideo({ pause }); e.start();
    expect(e.getSnapshot().running).toBe(false); expect(pause).not.toHaveBeenCalled();
  });
});

describe('MetronomeEngine — tap tempo', () => {
  it('sets the start tempo from averaged taps, silently, and resets after idle', () => {
    const { engine, clock, created } = rig();
    clock.perf = 0; engine.tap(); clock.perf = 500; expect(engine.tap()).toBe(120);
    expect(engine.getSnapshot().settings.bpm).toBe(120);
    clock.perf = 10_000; expect(engine.tap()).toBeNull();   // idle reset: a lone tap changes nothing
    expect(engine.getSnapshot().settings.bpm).toBe(120);
    expect(created.ctx).toBe(0);
  });
  it('tapping while running changes the tempo but does not restart or stop', () => {
    const { engine, clock, advance } = rig();
    engine.start(); advance(0.3);
    clock.perf = 0; engine.tap(); clock.perf = 400; engine.tap();
    expect(engine.getSnapshot().running).toBe(true); expect(engine.getSnapshot().settings.bpm).toBe(150);
  });
});

describe('MetronomeEngine — startup is honest', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  it('a suspended context is resumed first; running/pause happen only once audio really runs', async () => {
    const r = rig(null, { state: 'suspended', resume: 'manual' });
    const pause = vi.fn(); r.engine.registerVideo({ pause });
    r.engine.start();
    expect(r.engine.getSnapshot()).toMatchObject({ running: false, starting: true });
    expect(pause).not.toHaveBeenCalled();
    r.release(); await tick();
    expect(r.engine.getSnapshot()).toMatchObject({ running: true, starting: false, error: null });
    expect(pause).toHaveBeenCalledTimes(1);
  });
  it('a rejected resume leaves nothing running, the video untouched, and an actionable error; retry works', async () => {
    const r = rig(null, { state: 'suspended', resume: 'reject' });
    const pause = vi.fn(); r.engine.registerVideo({ pause });
    r.engine.start(); await tick();
    expect(r.engine.getSnapshot()).toMatchObject({ running: false, starting: false });
    expect(r.engine.getSnapshot().error).toMatch(/Tap Start again/);
    expect(pause).not.toHaveBeenCalled(); expect(r.timers()).toBe(0);
    r.ctx.state = 'running'; r.engine.start();
    expect(r.engine.getSnapshot()).toMatchObject({ running: true, error: null });
  });
  it('resume that resolves but leaves the context suspended is a failure too', async () => {
    const r = rig(null, { state: 'suspended', resume: 'stay' });
    r.engine.start(); await tick();
    expect(r.engine.getSnapshot()).toMatchObject({ running: false, starting: false });
    expect(r.engine.getSnapshot().error).toBeTruthy();
  });
  it('a resume that never answers times out with an error', async () => {
    const r = rig(null, { state: 'suspended', resume: 'manual' });
    r.engine.start(); r.flush();
    expect(r.engine.getSnapshot()).toMatchObject({ running: false, starting: false });
    expect(r.engine.getSnapshot().error).toBeTruthy();
    r.release(); await tick();
    expect(r.engine.getSnapshot().running).toBe(false);   // the late answer is ignored
  });
  it.each([
    ['stop', (e: MetronomeEngine) => e.stop()],
    ['a video starting', (e: MetronomeEngine) => e.videoStarted()],
    ['leaving Practice', (e: MetronomeEngine) => e.dispose()],
  ])('%s while the start is pending cancels it: nothing ticks later, no video paused', async (_n, act) => {
    const r = rig(null, { state: 'suspended', resume: 'manual' });
    const pause = vi.fn(); r.engine.registerVideo({ pause });
    r.engine.start(); act(r.engine); r.release(); await tick();
    expect(r.engine.getSnapshot().running).toBe(false); expect(r.engine.getSnapshot().starting).toBe(false);
    expect(pause).not.toHaveBeenCalled(); expect(r.timers()).toBe(0);
  });
  it('a second start while one is pending does not double-start', async () => {
    const r = rig(null, { state: 'suspended', resume: 'manual' });
    const pause = vi.fn(); r.engine.registerVideo({ pause });
    r.engine.start(); r.engine.start(); r.release(); await tick();
    expect(pause).toHaveBeenCalledTimes(1); expect(r.timers()).toBe(1);
  });
  it('the device being taken away while running stops it and says so', () => {
    const r = rig(); r.engine.start(); expect(r.engine.getSnapshot().running).toBe(true);
    (r.ctx as { state: string }).state = 'interrupted'; r.ctx.onstatechange?.();
    expect(r.engine.getSnapshot()).toMatchObject({ running: false });
    expect(r.engine.getSnapshot().error).toMatch(/interrupted/);
    expect(r.timers()).toBe(0);
  });
});
