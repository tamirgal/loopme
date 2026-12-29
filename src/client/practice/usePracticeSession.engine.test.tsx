import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { PracticeVideo } from '../../shared/practice';

const rec = (videoId: string, speed: number, startMs: number, endMs: number, pos: number): PracticeVideo => ({
  videoId, title: videoId, channel: 'C', durationMs: 100_000, lastPositionMs: pos, speed, range: { startMs, endMs, enabled: true },
  lastLoopId: null, loops: [{ id: `${videoId}-l1`, name: 'L', notes: '', startMs, endMs, createdAt: 'x', updatedAt: 'x' }],
  createdAt: 'x', lastOpenedAt: 'x', updatedAt: 'x',
});
const RECS: Record<string, PracticeVideo> = { vidAAAAAAAA: rec('vidAAAAAAAA', 0.5, 10_000, 20_000, 3_000), vidBBBBBBBB: rec('vidBBBBBBBB', 1.5, 40_000, 50_000, 8_000) };
let gate: Record<string, () => void>;
const patches: { v: string; body: Record<string, unknown> }[] = [];

vi.mock('./api', () => ({
  practiceApi: { recordPlayback: async () => {},
    open: vi.fn((v: string) => new Promise((res) => { gate[v] = () => res(RECS[v]); })),
    patchLoop: vi.fn(async () => ({})), addLoop: vi.fn(), deleteLoop: vi.fn(async () => ({ ok: true, status: 204 })),
    patchState: vi.fn(async (v: string, body: Record<string, unknown>) => { patches.push({ v, body }); return RECS[v]; }),
  },
}));
import { usePracticeSession } from './usePracticeSession';
import type { LibraryEngine, PlayerAdapter, PlayerEvents } from './players';

/** Stands in for the persistent iframe: remembers where each video was, like the real engine's `departed`. */
function fakeEngine() {
  let current = ''; let actualRate = 1; const times: Record<string, number> = {}; const rates: number[] = [];
  const attached: { id: string; ev: PlayerEvents }[] = [];
  const eng: LibraryEngine = {
    mount: () => undefined, halt: () => undefined, audition: (v) => { if (current) times[current] = times[current] ?? 0; current = v; }, currentVideoId: () => current, destroy: () => undefined,
    attach: (id, ev) => {
      attached.push({ id, ev });
      queueMicrotask(() => ev.onReady({ durationMs: 100_000, rates: [0.5, 1, 1.5], title: id, channel: 'C' }));
      return { kind: 'youtube', play: () => undefined, pause: () => undefined, seek: () => undefined, getTimeMs: () => times[id] ?? 0, getDurationMs: () => 100_000,
        isPlaying: () => false, getState: () => 2, setRate: (r) => { rates.push(r); actualRate = Math.floor((r + 1e-8) * 20) / 20; }, getRate: () => actualRate, getRates: () => [0.5, 1, 1.5], destroy: () => undefined } as PlayerAdapter;
    },
  };
  return { eng, times, rates, attached };
}
beforeEach(() => { gate = {}; patches.length = 0; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(5); });

describe('one persistent session across library selections', () => {
  const mountHook = (f: ReturnType<typeof fakeEngine>) => {
    const host = document.createElement('div');
    return renderHook(({ id }: { id: string | null }) => { const s = usePracticeSession({ videoId: id, engine: f.eng, sim: null, startOverrideMs: null }); s.hostRef.current = host; return s; }, { initialProps: { id: 'vidAAAAAAAA' as string | null } });
  };
  it('switching video resets per-video state at once, never persists the new video before its record is read, and saves the old one where it was left', async () => {
    const f = fakeEngine(); f.times.vidAAAAAAAA = 33_000;
    const h = mountHook(f); gate.vidAAAAAAAA(); await flush();
    expect(h.result.current.loops.map((l) => l.id)).toEqual(['vidAAAAAAAA-l1']);
    expect(h.result.current.rate).toBe(0.5);

    f.eng.audition('vidBBBBBBBB', 40_000, true);   // what the library click does first
    patches.length = 0;
    h.rerender({ id: 'vidBBBBBBBB' }); await flush();
    // Resume writes only touch the departed video’s playhead.
    const old = patches.find((p) => p.v === 'vidAAAAAAAA' && 'positionMs' in p.body);
    expect(old?.body).toEqual({ positionMs: 33_000 });
    // before B's record arrives: nothing of A is shown and nothing is written for B
    expect(h.result.current.loops).toEqual([]); expect(h.result.current.range.startMs).toBeNull(); expect(h.result.current.video).toBeNull();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(patches.filter((p) => p.v === 'vidBBBBBBBB' && 'speed' in p.body)).toEqual([]);

    gate.vidBBBBBBBB(); await flush();
    expect(h.result.current.loops.map((l) => l.id)).toEqual(['vidBBBBBBBB-l1']);
    expect(h.result.current.range).toMatchObject({ startMs: 40_000, endMs: 50_000 });
    expect(f.rates.at(-1)).toBe(1.5);               // B's own saved speed is applied to the shared iframe
    expect(h.result.current.rate).toBe(1.5);
  });
  it('requests fractional YouTube rates without snapping to presets and persists the confirmed rate', async () => {
    const f = fakeEngine(); const h = mountHook(f); gate.vidAAAAAAAA(); await flush();
    act(() => h.result.current.setSpeed(0.85));
    expect(f.rates.at(-1)).toBe(0.85);
    act(() => f.attached[0].ev.onRateChange?.(0.85));
    expect(h.result.current.rate).toBe(0.85);
    expect(patches.at(-1)?.body).toEqual({ speed: 0.85 });
    act(() => h.result.current.setSpeed(0.825));
    expect(f.rates.at(-1)).toBe(0.825);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(h.result.current.rate).toBe(0.8);
    expect(patches.at(-1)?.body).toEqual({ speed: 0.8 });
    expect(h.result.current.message).toContain('Player applied 80% for requested 82.5%');
  });
  it('a record that resolves late for a video we already left is ignored (latest selection wins)', async () => {
    const f = fakeEngine(); const h = mountHook(f);
    f.eng.audition('vidBBBBBBBB', 40_000, true); h.rerender({ id: 'vidBBBBBBBB' }); await flush();
    gate.vidBBBBBBBB(); await flush();
    gate.vidAAAAAAAA(); await flush();               // A answers last
    expect(h.result.current.loops.map((l) => l.id)).toEqual(['vidBBBBBBBB-l1']);
    expect(h.result.current.video?.videoId).toBe('vidBBBBBBBB');
  });
  it('only a session attached for the current video receives events; the engine adapter of the old one is detached', async () => {
    const f = fakeEngine(); const h = mountHook(f); gate.vidAAAAAAAA(); await flush();
    f.eng.audition('vidBBBBBBBB', 40_000, true); h.rerender({ id: 'vidBBBBBBBB' }); await flush(); gate.vidBBBBBBBB(); await flush();
    expect(f.attached.map((a) => a.id)).toEqual(['vidAAAAAAAA', 'vidBBBBBBBB']);
  });
  it('an autoplay block shows a direct-play state, is cleared by a real playing event, and a recall clears it', async () => {
    const f = fakeEngine(); const h = mountHook(f); gate.vidAAAAAAAA(); await flush();
    const ev = f.attached[0].ev;
    act(() => ev.onAutoplayBlocked?.());
    expect(h.result.current.autoplayBlocked).toBe(true); expect(h.result.current.playing).toBe(false);
    act(() => ev.onPlaying(true));
    expect(h.result.current.autoplayBlocked).toBe(false); expect(h.result.current.playing).toBe(true);
    act(() => ev.onPlaying(false)); act(() => ev.onAutoplayBlocked?.());
    act(() => h.result.current.recall(RECS.vidAAAAAAAA.loops[0], true, true));
    expect(h.result.current.autoplayBlocked).toBe(false);
  });
});
