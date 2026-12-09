import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { PracticeLoop, PracticeVideo } from '../../shared/practice';
import { currentItemId } from '../../shared/practice';

let n = 0;
const calls: string[] = [];
const VIDEO: PracticeVideo = {
  videoId: 'dQw4w9WgXcQ', title: 'T', channel: 'C', durationMs: 100_000, lastPositionMs: 0, speed: 1, range: { startMs: null, endMs: null, enabled: false },
  lastLoopId: null, loops: [], createdAt: 'x', lastOpenedAt: 'x', updatedAt: 'x',
};

vi.mock('./api', () => ({
  practiceApi: { recordPlayback: async () => {},
    open: vi.fn(async () => VIDEO), patchState: vi.fn(async () => VIDEO),
    addLoop: vi.fn(async (_v: string, b: { startMs: number; endMs?: number | null; name?: string }) => {
      calls.push(`add ${b.startMs}-${b.endMs ?? 'point'}`);
      return { id: `real-${++n}`, name: b.name ?? '', notes: '', startMs: b.startMs, endMs: b.endMs ?? null, createdAt: 'x', updatedAt: 'x' } as PracticeLoop;
    }),
    patchLoop: vi.fn(async (_v: string, id: string, p: object) => { calls.push(`patch ${id} ${JSON.stringify(p)}`); return {}; }),
    deleteLoop: vi.fn(async () => ({ ok: true, status: 204 })),
  },
}));
import { usePracticeSession } from './usePracticeSession';
import { practiceApi } from './api';
import type { PlayerAdapter } from './players';

beforeEach(() => { n = 0; calls.length = 0; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(5); });
const setup = async () => { const h = renderHook(() => usePracticeSession({ videoId: VIDEO.videoId, sim: null, startOverrideMs: null })); await flush(); return h; };
const kinds = (loops: PracticeLoop[]) => loops.map((l) => [l.name, l.startMs, l.endMs]);

describe('Save (M) and Bookmark here', () => {
  it('A+B saves a loop; only A saves a bookmark at A; neither saves at the playhead — range untouched each time', async () => {
    const { result } = await setup();
    act(() => { result.current.setRange({ startMs: 10_000, endMs: 20_000, enabled: true }); });
    await act(async () => { await result.current.saveLoop(); });
    act(() => { result.current.setRange({ startMs: 30_000, endMs: null, enabled: false }); });
    await act(async () => { await result.current.saveLoop(); });
    act(() => { result.current.setRange({ startMs: null, endMs: null, enabled: false }); });
    await act(async () => { await result.current.saveLoop(); });
    expect(kinds(result.current.loops)).toEqual([['Loop 1', 10_000, 20_000], ['Bookmark 1', 30_000, null], ['Bookmark 2', 0, null]]);
    expect(calls).toEqual(['add 10000-20000', 'add 30000-point', 'add 0-point']);
    expect(result.current.range).toEqual({ startMs: null, endMs: null, enabled: false });
  });
  it('M again at the same A / same range does not duplicate', async () => {
    const { result } = await setup();
    act(() => { result.current.setRange({ startMs: 30_000, endMs: null, enabled: false }); });
    await act(async () => { await result.current.saveLoop(); await result.current.saveLoop(); });
    expect(result.current.loops).toHaveLength(1);
    expect(result.current.message).toMatch(/Already bookmarked/);
  });
  it('Bookmark here with a loop armed saves a point at the playhead and leaves the loop exactly as it was', async () => {
    const { result } = await setup();
    act(() => { result.current.setRange({ startMs: 10_000, endMs: 20_000, enabled: true }); });
    await act(async () => { await result.current.bookmarkHere(); });
    expect(kinds(result.current.loops)).toEqual([['Bookmark 1', 0, null]]);
    expect(result.current.range).toEqual({ startMs: 10_000, endMs: 20_000, enabled: true });
    // a point and a loop can share an A
    await act(async () => { await result.current.saveLoop(); });
    expect(result.current.loops.map((l) => l.startMs)).toEqual([0, 10_000]);
  });
});

describe('mixed list operations', () => {
  const mixed = async () => {
    const h = await setup();
    act(() => { h.result.current.setRange({ startMs: 10_000, endMs: 20_000, enabled: true }); });
    await act(async () => { await h.result.current.saveLoop(); });                         // 1: loop
    act(() => { h.result.current.setRange({ startMs: 10_000, endMs: null, enabled: false }); });
    await act(async () => { await h.result.current.saveLoop(); });                         // 2: point sharing the A
    act(() => { h.result.current.setRange({ startMs: 40_000, endMs: 50_000, enabled: true }); });
    await act(async () => { await h.result.current.saveLoop(); });                         // 3: loop
    return h;
  };
  it('numbered recall: a loop arms its range, a point disarms the loop and leaves the markers', async () => {
    const { result } = await mixed();
    act(() => { result.current.dispatch({ type: 'recall', n: 1 }); });
    expect(result.current.range).toEqual({ startMs: 10_000, endMs: 20_000, enabled: true });
    act(() => { result.current.dispatch({ type: 'recall', n: 2 }); });                   // the point
    expect(result.current.range).toEqual({ startMs: 10_000, endMs: 20_000, enabled: false });
    expect(result.current.message).toMatch(/Bookmark “Bookmark 1” at 0:10/);
    act(() => { result.current.dispatch({ type: 'recall', n: 3 }); });                   // back to a loop
    expect(result.current.range).toEqual({ startMs: 40_000, endMs: 50_000, enabled: true });
  });
  it('a row click selects without starting playback; the numbered key is the one that plays (same as loops)', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.bookmarkHere(); });
    const point = result.current.loops[0];
    act(() => { result.current.recall(point, false); });
    expect(result.current.selectedId).toBe(point.id);
    expect(result.current.editingId).toBeNull();            // recall never opens an editor
  });
  it('range → point recall: exactly one current item (the point), even with another editor open', async () => {
    const { result } = await mixed();
    const [loop, point, loop2] = result.current.loops;
    act(() => { result.current.setEditingId(loop2.id); });
    act(() => { result.current.dispatch({ type: 'recall', n: 1 }); });
    expect(currentItemId(result.current.loops, result.current.range, result.current.selectedId)).toBe(loop.id);
    act(() => { result.current.dispatch({ type: 'recall', n: 2 }); });                   // the point; loop 1's A/B stay as markers, disarmed
    expect(result.current.range).toEqual({ startMs: 10_000, endMs: 20_000, enabled: false });
    expect(currentItemId(result.current.loops, result.current.range, result.current.selectedId)).toBe(point.id);
    expect(result.current.editingId).toBe(loop2.id);                                      // editor untouched, and not "current"
  });
  it('recall (click again, digit) never opens an editor; saves and duplicates stay compact; editing a row does not seek or re-arm', async () => {
    const { result } = await mixed();
    expect(result.current.editingId).toBeNull();           // three saves, none opened an editor
    const [a, , c] = result.current.loops;
    act(() => { result.current.recall(a, false); result.current.recall(a, false); });
    act(() => { result.current.dispatch({ type: 'recall', n: 3 }); });
    expect(result.current.editingId).toBeNull();
    await act(async () => { await result.current.saveLoop(); });     // duplicate of loop 3
    expect(result.current.editingId).toBeNull();
    const before = { range: result.current.range, sel: result.current.selectedId, pos: result.current.posMs };
    act(() => { result.current.setEditingId(a.id); });             // explicit edit of a DIFFERENT row
    act(() => { result.current.editLoop(a.id, { notes: 'kept' }); });
    act(() => { result.current.setEditingId(c.id); });             // one editor at a time; closing/switching loses nothing
    expect(result.current.editingId).toBe(c.id);
    expect(result.current.loops[0].notes).toBe('kept');
    expect({ range: result.current.range, sel: result.current.selectedId, pos: result.current.posMs }).toEqual(before);
  });
  it('B is optional in the editor: clearing B makes a point, adding B makes a loop, identity and notes kept', async () => {
    const { result } = await mixed();
    const loop = result.current.loops[0];
    act(() => { result.current.editLoop(loop.id, { notes: 'keep me' }); });
    act(() => { result.current.dispatch({ type: 'recall', n: 1 }); });                   // make it the active range
    act(() => { expect(result.current.editLoopTime(loop.id, 'end', '')).toBeNull(); });
    expect(result.current.loops[0]).toMatchObject({ id: loop.id, endMs: null, notes: 'keep me' });
    expect(result.current.range).toEqual({ startMs: 10_000, endMs: null, enabled: false });   // its loop disarmed
    act(() => { expect(result.current.editLoopTime(loop.id, 'end', '0:25.5')).toBeNull(); });
    expect(result.current.loops[0]).toMatchObject({ id: loop.id, endMs: 25_500 });
    act(() => { expect(result.current.editLoopTime(loop.id, 'end', '5')).toMatch(/after A/); });       // still validated
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    // the clear and the re-add were merged into ONE patch carrying the final state (no stale null sent after it)
    expect(calls.filter((c) => c.startsWith('patch real-1'))).toEqual(['patch real-1 {"notes":"keep me","endMs":25500}']);
  });
  it('a point\'s A is editable, validated against the duration only', async () => {
    const { result } = await setup();
    await act(async () => { await result.current.bookmarkHere(); });
    const p = result.current.loops[0];
    act(() => { expect(result.current.editLoopTime(p.id, 'start', '1:02.5')).toBeNull(); });
    expect(result.current.loops[0]).toMatchObject({ startMs: 62_500, endMs: null });
    act(() => { expect(result.current.editLoopTime(p.id, 'start', '999')).toMatch(/Past the end/); });
  });
  it('deleting a point leaves the loops, and numbering follows the remaining items', async () => {
    const { result } = await mixed();
    const point = result.current.loops[1];
    act(() => { result.current.deleteLoop(point.id); });
    expect(result.current.loops.map((l) => l.name)).toEqual(['Loop 1', 'Loop 2']);
    act(() => { result.current.dispatch({ type: 'recall', n: 2 }); });
    expect(result.current.range.startMs).toBe(40_000);
  });
});

/** A player whose reported clock lags behind a seek until the test lets it land — the review's repro. */
function laggyPlayer(startMs: number) {
  const st = { t: startMs, playing: false, seeks: [] as number[] };
  const a = {
    kind: 'sim', play: () => { st.playing = true; }, pause: () => { st.playing = false; }, seek: (ms: number) => { st.seeks.push(ms); },
    getTimeMs: () => st.t, getDurationMs: () => 100_000, isPlaying: () => st.playing, getState: () => (st.playing ? 1 : 2),
    setRate: () => {}, getRate: () => 1, getRates: () => [1], destroy: () => {},
  } as PlayerAdapter;
  return { st, a };
}

describe('position capture during a pending seek (stale player clock)', () => {
  const withPlayer = async (startMs: number) => {
    const h = await setup();
    const p = laggyPlayer(startMs);
    (h.result.current.adapter as { current: PlayerAdapter | null }).current = p.a;
    return { ...h, p };
  };
  it('Bookmark here and M-with-no-A save the displayed target, not the stale 10 s the player still reports', async () => {
    const { result, p } = await withPlayer(10_000);
    act(() => { result.current.seek(80_000); });                       // the player still says 10 000
    expect(p.st.t).toBe(10_000);
    await act(async () => { await result.current.bookmarkHere(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60); });
    expect(result.current.posMs).toBe(80_000);                        // what the page shows…
    act(() => { result.current.setRange({ startMs: null, endMs: null, enabled: false }); });
    await act(async () => { await result.current.saveLoop(); });      // …and M with neither A nor B at the same moment
    // the second capture is a duplicate of the first (same displayed time) — it must say so rather than save 10 s
    expect(calls).toEqual(['add 80000-point']);
    expect(result.current.message).toMatch(/Already bookmarked/);
  });
  it('resume persistence writes the displayed target, not the stale clock', async () => {
    const { result, p } = await withPlayer(10_000);
    act(() => { result.current.seek(80_000); });
    vi.mocked(practiceApi.patchState).mockClear();
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    const body = vi.mocked(practiceApi.patchState).mock.calls.at(-1)?.[1] as { positionMs: number };
    expect(p.st.t).toBe(10_000);
    expect(body.positionMs).toBe(80_000);
  });
  it('after the player lands (and while playing) captures use its own, accurate time again', async () => {
    const { result, p } = await withPlayer(10_000);
    act(() => { result.current.seek(80_000); });
    p.st.t = 80_100; p.st.playing = true;                              // landed within tolerance, now playing
    await act(async () => { await vi.advanceTimersByTimeAsync(60); });  // the clock tick clears the pending seek
    p.st.t = 82_345;                                                   // playback moved on
    await act(async () => { await result.current.bookmarkHere(); });
    expect(calls).toEqual(['add 82345-point']);
    vi.mocked(practiceApi.patchState).mockClear();
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect((vi.mocked(practiceApi.patchState).mock.calls.at(-1)?.[1] as { positionMs: number }).positionMs).toBe(82_345);
  });
  it('an external seek (YouTube\'s own bar) mid-pending is honoured, not overridden by the old target', async () => {
    const { result, p } = await withPlayer(10_000);
    act(() => { result.current.seek(80_000); });
    p.st.t = 30_000;                                                   // the user dragged YouTube's own seek bar
    await act(async () => { await result.current.bookmarkHere(); });
    expect(calls).toEqual(['add 30000-point']);
  });
});

describe('Restart from A (button and R share one action)', () => {
  /** The real sim player, made ready deterministically with fake timers. */
  const ready = async () => {
    const h = renderHook(() => usePracticeSession({ videoId: VIDEO.videoId, sim: { durationMs: 100_000 }, startOverrideMs: null }));
    (h.result.current.hostRef as { current: HTMLDivElement | null }).current = document.createElement('div');
    await flush(); await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(h.result.current.player.status).toBe('ready');
    return h;
  };
  const player = (h: { result: { current: ReturnType<typeof usePracticeSession> } }) => h.result.current.adapter.current!;

  it('from pause and from outside the range: seeks to the exact A and plays; loop toggle, markers and speed untouched', async () => {
    const h = await ready();
    act(() => { h.result.current.setRange({ startMs: 12_345, endMs: 20_000, enabled: false }); });   // looping OFF
    act(() => { h.result.current.setSpeed(0.5); });
    act(() => { h.result.current.seek(70_000); });                                                    // paused, far outside the range
    expect(player(h).isPlaying()).toBe(false);
    act(() => { h.result.current.dispatch({ type: 'restartA' }); });
    expect(player(h).getTimeMs()).toBe(12_345);
    expect(player(h).isPlaying()).toBe(true);
    expect(h.result.current.range).toEqual({ startMs: 12_345, endMs: 20_000, enabled: false });
    expect(player(h).getRate()).toBe(0.5);
    expect(h.result.current.message).toMatch(/Restarted from A at 0:12/);
  });
  it('works with only A marked, and again while already playing (restarts each press)', async () => {
    const h = await ready();
    act(() => { h.result.current.setRange({ startMs: 30_000, endMs: null, enabled: false }); });
    act(() => { h.result.current.seek(55_000); });
    act(() => { h.result.current.restartFromA(); });
    expect([player(h).getTimeMs(), player(h).isPlaying()]).toEqual([30_000, true]);
    act(() => { h.result.current.seek(60_000); });
    act(() => { h.result.current.restartFromA(); });
    expect([player(h).getTimeMs(), player(h).isPlaying()]).toEqual([30_000, true]);
    expect(h.result.current.range).toEqual({ startMs: 30_000, endMs: null, enabled: false });
  });
  it.each([true, false])('starts the next loop at the previous B (loop enabled: %s)', async (enabled) => {
    const h = await ready();
    act(() => h.result.current.setRange({ startMs: 10_000, endMs: 20_123, enabled }));
    act(() => h.result.current.restartFromB());
    expect(player(h).getTimeMs()).toBe(20_123);
    expect(player(h).isPlaying()).toBe(true);
    expect(h.result.current.range).toEqual({ startMs: 20_123, endMs: null, enabled: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(player(h).getTimeMs()).toBeGreaterThan(20_123);
    act(() => h.result.current.seek(24_000));
    act(() => h.result.current.setB());
    expect(h.result.current.range).toEqual({ startMs: 20_123, endMs: 24_000, enabled: true });
  });
  it('an armed loop stays armed and still wraps normally afterwards', async () => {
    const h = await ready();
    act(() => { h.result.current.setRange({ startMs: 10_000, endMs: 20_000, enabled: true }); });
    act(() => { h.result.current.seek(90_000); });
    act(() => { h.result.current.dispatch({ type: 'restartA' }); });
    expect(h.result.current.range.enabled).toBe(true);
    expect(player(h).getTimeMs()).toBe(10_000);
  });
  it('without A it is harmless: no seek, no play, no state change', async () => {
    const h = await ready();
    act(() => { h.result.current.seek(40_000); });
    const before = { t: player(h).getTimeMs(), playing: player(h).isPlaying(), range: h.result.current.range };
    act(() => { h.result.current.dispatch({ type: 'restartA' }); });
    expect({ t: player(h).getTimeMs(), playing: player(h).isPlaying(), range: h.result.current.range }).toEqual(before);
    act(() => { h.result.current.setRange({ startMs: null, endMs: 9000, enabled: false }); });   // B alone is not an A either
    act(() => { h.result.current.dispatch({ type: 'restartA' }); });
    expect(player(h).isPlaying()).toBe(false);
  });
  it('without a usable player (still loading / blocked) it does nothing', async () => {
    const h = await setup();                                        // no host element: the player never becomes ready
    const fake = laggyPlayer(5000);
    (h.result.current.adapter as { current: PlayerAdapter | null }).current = fake.a;
    act(() => { h.result.current.setRange({ startMs: 30_000, endMs: null, enabled: false }); });
    act(() => { h.result.current.dispatch({ type: 'restartA' }); });
    expect(fake.st.seeks).toEqual([]);
    expect(fake.st.playing).toBe(false);
  });
});
