import { describe, it, expect } from 'vitest';
import {
  activeChapter, canonicalVideoId, chapterRanges, EMPTY_RANGE, loopStep, loopReset, newLoopTrack, matchingLoop, nearestRate,
  currentItemId, nextLoopName, rangeComplete, rangeOf, recallOrder, routeKey, setPointA, setPointB, shelfItem, startFromLink,
  stepRate, newPracticeVideo, fmtTime, type PracticeLoop, parseTimeInput, validateEndpoint, fmtPrecise, enterLoopTarget,
  fullView, clampView, zoomView, panView, viewAround, viewFrac, viewMs, isPoint, isRangeLoop, saveIntent, pointAt, resolveSeek,
} from './practice';

const ID = 'dQw4w9WgXcQ';
const loop = (o: Partial<PracticeLoop>): PracticeLoop => ({
  id: 'l', name: 'Loop 1', notes: '', startMs: 1000, endMs: 5000, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...o,
});

describe('canonicalVideoId', () => {
  it('canonicalizes every link shape to the same id', () => {
    for (const s of [
      `https://www.youtube.com/watch?v=${ID}`, `https://youtu.be/${ID}?t=42`, `youtube.com/watch?v=${ID}&list=PL1`,
      `https://m.youtube.com/watch?v=${ID}`, `https://www.youtube.com/shorts/${ID}`, `  ${ID}  `, `youtu.be/${ID}`,
      `https://www.youtube.com/embed/${ID}`, `//www.youtube.com/watch?v=${ID}`,
    ]) expect(canonicalVideoId(s), s).toBe(ID);
  });
  it('rejects everything else', () => {
    for (const s of ['', 'hello', 'https://vimeo.com/123', 'https://youtube.com/watch?v=short', 'https://youtube.com/']) expect(canonicalVideoId(s), s).toBeNull();
  });
});

describe('startFromLink', () => {
  it('reads t= in seconds and h/m/s forms', () => {
    expect(startFromLink(`https://youtu.be/${ID}?t=90`)).toBe(90_000);
    expect(startFromLink(`https://www.youtube.com/watch?v=${ID}&t=1m30s`)).toBe(90_000);
    expect(startFromLink(`https://www.youtube.com/watch?v=${ID}`)).toBeNull();
    expect(startFromLink(ID)).toBeNull();
  });
});

describe('chapterRanges', () => {
  it('ends every chapter at the next start and the LAST at the video end', () => {
    const r = chapterRanges([{ title: 'B', startMs: 60_000 }, { title: 'A', startMs: 0 }, { title: 'C', startMs: 120_000 }], 200_000);
    expect(r.map((c) => [c.title, c.startMs, c.endMs])).toEqual([['A', 0, 60_000], ['B', 60_000, 120_000], ['C', 120_000, 200_000]]);
  });
  it('drops chapters past the end and duplicate starts', () => {
    const r = chapterRanges([{ title: 'A', startMs: 0 }, { title: 'dup', startMs: 0 }, { title: 'late', startMs: 999_999 }], 100_000);
    expect(r).toHaveLength(1);
    expect(r[0].endMs).toBe(100_000);
  });
  it('finds the active chapter', () => {
    const r = chapterRanges([{ title: 'A', startMs: 5000 }, { title: 'B', startMs: 10_000 }], 20_000);
    expect(activeChapter(r, 0)).toBe(-1);
    expect(activeChapter(r, 5000)).toBe(0);
    expect(activeChapter(r, 19_999)).toBe(1);
  });
});

describe('A/B range', () => {
  it('[ then ] loops immediately; ] then [ too', () => {
    let r = setPointA(EMPTY_RANGE, 10_000, 100_000);
    expect(r).toEqual({ startMs: 10_000, endMs: null, enabled: false });
    r = setPointB(r, 20_000, 100_000);
    expect(r).toEqual({ startMs: 10_000, endMs: 20_000, enabled: true });
    r = setPointA(r, 15_000, 100_000);            // moving A inside keeps B and the loop
    expect(r).toEqual({ startMs: 15_000, endMs: 20_000, enabled: true });
    r = setPointA(r, 30_000, 100_000);            // A past B drops B, loop off
    expect(r).toEqual({ startMs: 30_000, endMs: null, enabled: false });
  });
  it('] with no A opens at the start of the video; B before A restarts the pair', () => {
    expect(setPointB(EMPTY_RANGE, 8000, 100_000)).toEqual({ startMs: 0, endMs: 8000, enabled: true });
    expect(setPointB({ startMs: 50_000, endMs: null, enabled: false }, 10_000, 100_000)).toEqual({ startMs: null, endMs: 10_000, enabled: false });
  });
  it('rejects a degenerate range', () => {
    expect(rangeComplete({ startMs: 1000, endMs: 1050, enabled: true })).toBe(false);
    expect(rangeOf(9000, 3000)).toEqual({ startMs: 3000, endMs: 9000, enabled: true });
  });
  it('the last chapter loops to the media end', () => {
    const last = chapterRanges([{ title: 'A', startMs: 0 }, { title: 'End', startMs: 90_000 }], 100_000)[1];
    const r = rangeOf(last.startMs, last.endMs);
    expect(r).toEqual({ startMs: 90_000, endMs: 100_000, enabled: true });
    expect(loopStep(loopReset(99_950), r, 100_000, 0, true).seekTo).toBe(90_000);
  });
});

describe('loops', () => {
  it('overlapping loops stay distinct and match only their exact range', () => {
    const a = loop({ id: 'a', startMs: 10_000, endMs: 30_000 }), b = loop({ id: 'b', startMs: 20_000, endMs: 40_000 });
    expect(matchingLoop([a, b], rangeOf(20_000, 40_000))?.id).toBe('b');
    expect(matchingLoop([a, b], rangeOf(20_000, 30_000))).toBeNull();
  });
  it('names skip used ones and recall is earliest-start-first', () => {
    expect(nextLoopName([loop({ name: 'Loop 2' })])).toBe('Loop 3');
    expect(nextLoopName([])).toBe('Loop 1');
    const order = recallOrder([loop({ id: 'z', startMs: 1000, createdAt: '2026-02-01' }), loop({ id: 'a', startMs: 1000, createdAt: '2026-01-01' }), loop({ id: 'b', startMs: 1000, createdAt: '2026-01-01' }), loop({ id: 'e', startMs: 500, createdAt: '2026-03-01' })]);
    expect(order.map((l) => l.id)).toEqual(['e', 'a', 'b', 'z']);   // start, then createdAt, then id
  });
});

describe('speed', () => {
  const rates = [0.25, 0.5, 1, 1.5, 2];
  it('steps only through player-supported rates', () => {
    expect(stepRate(rates, 1, -1)).toBe(0.5);
    expect(stepRate(rates, 1, 1)).toBe(1.5);
    expect(stepRate(rates, 2, 1)).toBe(2);
    expect(stepRate(rates, 0.25, -1)).toBe(0.25);
    expect(stepRate(rates, 0.8, 1)).toBe(1);
  });
  it('snaps a restored speed to the nearest supported', () => {
    expect(nearestRate(rates, 0.7)).toBe(0.5);
    expect(nearestRate([], 0.7)).toBe(0.7);
  });
});

describe('shelf', () => {
  it('shows the last loop and a note snippet', () => {
    const v = { ...newPracticeVideo(ID, 'now'), title: 'T', loops: [loop({ id: 'a', name: 'Intro', notes: 'old' }), loop({ id: 'b', name: 'Solo', notes: 'watch the  \n bends '.repeat(10) })], lastLoopId: 'b' };
    const s = shelfItem(v);
    expect(s.lastLoopName).toBe('Solo');
    expect(s.noteSnippet.endsWith('…')).toBe(true);
    expect(s.noteSnippet).not.toMatch(/\n/);
    expect(s.thumbnail).toContain(ID);
    expect(s.loopCount).toBe(2);
  });
});

describe('fmtTime', () => {
  it('formats', () => { expect(fmtTime(65_400)).toBe('1:05'); expect(fmtTime(65_400, true)).toBe('1:05.4'); expect(fmtTime(3_725_000)).toBe('1:02:05'); });
});

describe('routeKey', () => {
  const body = { tag: 'body' };
  const k = (key: string, extra = {}) => routeKey({ key, ...extra }, body);
  it('maps the documented keys', () => {
    expect(k(' ')).toEqual({ type: 'toggle' });
    expect(k('ArrowLeft')).toEqual({ type: 'skim', ms: -5000 });
    expect(k('ArrowRight', { shiftKey: true })).toEqual({ type: 'skim', ms: 1000 });
    expect(k('[')).toEqual({ type: 'setA' });
    expect(k(']')).toEqual({ type: 'setB' });
    expect(k('m')).toEqual({ type: 'save' });
    expect(k('M')).toEqual({ type: 'save' });
    expect(k('3')).toEqual({ type: 'recall', n: 3 });
    expect(k('0')).toBeNull();
    expect(k('-')).toEqual({ type: 'speed', dir: -1 });
  });
  it('stands down while typing', () => {
    for (const t of [{ tag: 'INPUT', type: 'text' }, { tag: 'TEXTAREA' }, { tag: 'SELECT' }, { tag: 'DIV', editable: true }, { tag: 'INPUT' }])
      for (const key of [' ', 'm', '1', '[', 'ArrowLeft']) expect(routeKey({ key }, t), `${t.tag} ${key}`).toBeNull();
  });
  it('keeps Space/Enter for a focused button and arrows for a focused slider', () => {
    expect(routeKey({ key: ' ' }, { tag: 'BUTTON' })).toBeNull();
    expect(routeKey({ key: 'm' }, { tag: 'BUTTON' })).toEqual({ type: 'save' });
    expect(routeKey({ key: 'ArrowLeft' }, { tag: 'DIV', role: 'slider' })).toBeNull();
    expect(routeKey({ key: 'm' }, { tag: 'DIV', role: 'slider' })).toEqual({ type: 'save' });
  });
  it('does not take browser chords, repeats (except skim) or handled events', () => {
    expect(k('r', { metaKey: true })).toBeNull();
    expect(k('1', { ctrlKey: true })).toBeNull();
    expect(k('m', { repeat: true })).toBeNull();
    expect(k(' ', { repeat: true })).toBeNull();
    expect(k('ArrowRight', { repeat: true })).toEqual({ type: 'skim', ms: 5000 });
    expect(k('m', { defaultPrevented: true })).toBeNull();
  });
  it('does not take a checkbox/non-text input as typing', () => {
    expect(routeKey({ key: 'm' }, { tag: 'INPUT', type: 'checkbox' })).toEqual({ type: 'save' });
  });
});

describe('typed timestamps', () => {
  it('parses seconds, m:ss and h:mm:ss with fractions', () => {
    expect(parseTimeInput('83.5')).toBe(83_500);
    expect(parseTimeInput('1:23.5')).toBe(83_500);
    expect(parseTimeInput(' 1:02:03.25 ')).toBe(3_723_250);
    expect(parseTimeInput('.5')).toBe(500);
    expect(parseTimeInput('75')).toBe(75_000);
    expect(parseTimeInput('0:10.123')).toBe(10_123);
  });
  it('rejects non-times and out-of-range sub-units', () => {
    for (const s of ['', 'abc', '1:75', '1:61:00', '-3', '1::2', '1.2.3', '12:']) expect(parseTimeInput(s), s).toBeNull();
  });
  it('round-trips through fmtPrecise', () => {
    for (const ms of [0, 10_000, 10_550, 83_005, 3_723_250]) expect(parseTimeInput(fmtPrecise(ms))).toBe(ms);
    expect(fmtPrecise(10_000)).toBe('0:10.0');
    expect(fmtPrecise(10_550)).toBe('0:10.55');
  });
  it('validates against duration and the other end', () => {
    expect(validateEndpoint('start', '5', 20_000, 100_000)).toEqual({ ok: true, ms: 5000 });
    expect(validateEndpoint('start', '20', 20_000, 100_000)).toMatchObject({ ok: false });
    expect(validateEndpoint('start', '19.9', 20_000, 100_000)).toMatchObject({ ok: false });   // < 200 ms long
    expect(validateEndpoint('end', '5', 10_000, 100_000)).toMatchObject({ ok: false, error: expect.stringContaining('after A') });
    expect(validateEndpoint('end', '101', 10_000, 100_000)).toMatchObject({ ok: false, error: expect.stringContaining('Past the end') });
    expect(validateEndpoint('end', '100', 10_000, 100_000)).toEqual({ ok: true, ms: 100_000 });
    expect(validateEndpoint('end', '101', null, 0)).toEqual({ ok: true, ms: 101_000 });         // duration unknown
    expect(validateEndpoint('start', 'x', null, 100_000)).toMatchObject({ ok: false });
  });
});

describe('enterLoopTarget', () => {
  const r = rangeOf(10_000, 20_000);
  it('jumps to A when outside [A,B) and leaves an in-range playhead alone', () => {
    expect(enterLoopTarget(r, 2000)).toBe(10_000);
    expect(enterLoopTarget(r, 20_000)).toBe(10_000);
    expect(enterLoopTarget(r, 50_000)).toBe(10_000);
    expect(enterLoopTarget(r, 10_000)).toBeNull();
    expect(enterLoopTarget(r, 15_000)).toBeNull();
    expect(enterLoopTarget(r, 19_999)).toBeNull();
    expect(enterLoopTarget({ startMs: 5000, endMs: null, enabled: false }, 0)).toBeNull();
  });
});

describe('timeline view', () => {
  const D = 600_000;
  it('zooms around an anchor, keeping it fixed on screen', () => {
    const v = zoomView(fullView(D), D, 4, 300_000);
    expect(v.endMs - v.startMs).toBe(150_000);
    expect(viewFrac(300_000, v)).toBeCloseTo(0.5, 2);
    const edge = zoomView(fullView(D), D, 4, 0);
    expect(edge.startMs).toBe(0);
  });
  it('never goes past the media or below the minimum window', () => {
    let v = fullView(D);
    for (let i = 0; i < 20; i++) v = zoomView(v, D, 2, 1000);
    expect(v.endMs - v.startMs).toBe(2000);
    expect(zoomView(fullView(D), D, 0.5, 1000)).toEqual(fullView(D));
    expect(panView({ startMs: 0, endMs: 100_000 }, D, -5000).startMs).toBe(0);
    expect(panView({ startMs: 0, endMs: 100_000 }, D, 9_999_999)).toEqual({ startMs: 500_000, endMs: 600_000 });
  });
  it('maps pixels↔ms through the visible window only', () => {
    const v = { startMs: 100_000, endMs: 200_000 };
    expect(viewFrac(150_000, v)).toBe(0.5);
    expect(viewFrac(50_000, v)).toBeLessThan(0);
    expect(viewMs(0.25, v)).toBe(125_000);
    expect(viewMs(2, v)).toBe(200_000);
  });
  it('frames a range with a margin', () => {
    const v = viewAround(100_000, 110_000, D);
    expect(v.startMs).toBeLessThan(100_000); expect(v.endMs).toBeGreaterThan(110_000); expect(v.endMs - v.startMs).toBeLessThan(20_000);
    expect(clampView({ startMs: -5, endMs: 10 }, 0)).toEqual({ startMs: 0, endMs: 0 });
  });
});

/** A fake player + poll loop: deterministic time, a configurable seek latency, no wall clock. */
function simulate(opts: { range: ReturnType<typeof rangeOf>; rate: number; pollMs?: number; seekLagPolls?: number; totalMs: number; startMs: number; userSeekAt?: { atMs: number; to: number } }) {
  const poll = opts.pollMs ?? 50;
  let t = opts.startMs, now = 0, tr = loopReset(opts.startMs);
  let lag = 0, lagTo: number | null = null;
  let wraps = 0;
  const log: number[] = [];
  let userSeekDone = false;
  for (now = 0; now <= opts.totalMs; now += poll) {
    if (opts.userSeekAt && !userSeekDone && now >= opts.userSeekAt.atMs) { t = opts.userSeekAt.to; tr = loopReset(t); userSeekDone = true; }
    // the player: a pending seek lands after `seekLagPolls` polls; until then it keeps playing on from the old time
    if (lagTo !== null) { if (lag-- <= 0) { t = lagTo; lagTo = null; } else t += poll * opts.rate; } else t += poll * opts.rate;
    const step = loopStep(tr, opts.range, t, now, true);
    tr = step.track;
    if (step.seekTo !== null) { wraps++; lagTo = step.seekTo; lag = opts.seekLagPolls ?? 0; }
    log.push(t);
  }
  return { wraps, log, t };
}

describe('loop engine (loopStep) — repeated wraps', () => {
  it('wraps repeatedly for a 200–300 ms loop even with a laggy seek (the 350 ms cooldown bug)', () => {
    for (const len of [200, 250, 300]) {
      const range = rangeOf(10_000, 10_000 + len);
      const { wraps, log } = simulate({ range, rate: 1, startMs: 10_000, totalMs: 5000, seekLagPolls: 3 });
      expect(wraps, `${len} ms loop`).toBeGreaterThan(5);
      // it never runs away: after the first wrap the playhead stays within a few steps of the loop
      expect(Math.max(...log.slice(10))).toBeLessThan(10_000 + len + 600);
    }
  });
  it('is rate-independent: 0.25× … 2× all keep wrapping', () => {
    for (const rate of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
      const range = rangeOf(20_000, 20_300);
      const { wraps, log } = simulate({ range, rate, startMs: 20_000, totalMs: 8000, seekLagPolls: 2 });
      expect(wraps, `rate ${rate}`).toBeGreaterThanOrEqual(Math.floor((8000 * rate) / (450 + 100 * rate)));
      expect(Math.max(...log.slice(8))).toBeLessThan(20_300 + 400);
    }
  });
  it('wraps every pass of an ordinary loop with an instant seek', () => {
    const { wraps } = simulate({ range: rangeOf(10_000, 12_000), rate: 1, startMs: 10_000, totalMs: 20_000 });
    expect(wraps).toBeGreaterThanOrEqual(9);
  });
  it('leaves a deliberate seek past B alone, then wraps when played back through B', () => {
    const range = rangeOf(10_000, 12_000);
    const out = simulate({ range, rate: 1, startMs: 10_500, totalMs: 4000, userSeekAt: { atMs: 500, to: 60_000 } });
    expect(out.wraps).toBe(0);
    expect(out.t).toBeGreaterThan(62_000);
    const back = simulate({ range, rate: 1, startMs: 11_000, totalMs: 4000, userSeekAt: { atMs: 200, to: 11_500 } });
    expect(back.wraps).toBeGreaterThanOrEqual(1);
  });
  it('ignores an external jump over B (a seek in the player\'s own UI) but not normal advance', () => {
    const tr = loopReset(11_900);
    expect(loopStep(tr, rangeOf(10_000, 12_000), 50_000, 0, true).seekTo).toBeNull();
    expect(loopStep(tr, rangeOf(10_000, 12_000), 12_050, 0, true).seekTo).toBe(10_000);
    // a throttled background tab (≈1–2 s between polls) still counts as playback
    expect(loopStep(loopReset(11_000), rangeOf(10_000, 12_000), 13_400, 0, true).seekTo).toBe(10_000);
  });
  it('does not wrap while paused, disabled, or with no range; sends one seek per crossing', () => {
    const r = rangeOf(10_000, 12_000);
    expect(loopStep(loopReset(11_950), r, 12_050, 0, false).seekTo).toBeNull();
    expect(loopStep(loopReset(11_950), { ...r, enabled: false }, 12_050, 0, true).seekTo).toBeNull();
    expect(loopStep(loopReset(11_950), EMPTY_RANGE, 12_050, 0, true).seekTo).toBeNull();
    const first = loopStep(loopReset(11_950), r, 12_050, 0, true);
    expect(first.seekTo).toBe(10_000);
    const stale = loopStep(first.track, r, 12_100, 50, true);          // player still reports the old time
    expect(stale.seekTo).toBeNull(); expect(stale.shownMs).toBe(10_000);
    const landed = loopStep(stale.track, r, 10_080, 100, true);
    expect(landed.seekTo).toBeNull(); expect(landed.track.waitingSince).toBeNull();
    const never = loopStep(stale.track, r, 12_500, 2000, true);        // seek never confirmed: stop waiting, don't spam
    expect(never.seekTo).toBeNull(); expect(never.track.waitingSince).toBeNull();
    expect(newLoopTrack().prevMs).toBeNull();
  });
});

describe('point bookmarks (single timestamp)', () => {
  const lp = (o: Partial<PracticeLoop>): PracticeLoop => ({ id: 'l', name: 'Loop 1', notes: '', startMs: 1000, endMs: 5000, createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x', ...o });
  const pt = (o: Partial<PracticeLoop> = {}): PracticeLoop => lp({ id: 'p', name: 'Bookmark 1', endMs: null, ...o });
  it('tells points from loops; legacy records (always numeric endMs) are loops, a missing end is a point', () => {
    expect(isPoint(lp({}))).toBe(false);
    expect(isPoint(pt())).toBe(true);
    expect(isPoint({ endMs: undefined } as unknown as PracticeLoop)).toBe(true);
    expect(isRangeLoop(lp({}))).toBe(true);
  });
  it('M intent: A+B → loop, only A → point at A, neither → point at the playhead', () => {
    expect(saveIntent(rangeOf(1000, 5000))).toBe('loop');
    expect(saveIntent({ startMs: 1000, endMs: null, enabled: false })).toBe('point-at-a');
    expect(saveIntent(EMPTY_RANGE)).toBe('point-here');
    expect(saveIntent({ startMs: null, endMs: 5000, enabled: false })).toBe('point-here');
  });
  it('a point never matches a range, and a loop and a point may share an A', () => {
    const loop = lp({ id: 'a', startMs: 2000, endMs: 6000 }), point = pt({ id: 'b', startMs: 2000 });
    expect(matchingLoop([point], rangeOf(2000, 6000))).toBeNull();
    expect(matchingLoop([point, loop], rangeOf(2000, 6000))?.id).toBe('a');
    expect(pointAt([loop, point], 2000)?.id).toBe('b');
    expect(pointAt([loop], 2000)).toBeNull();
  });
  it('names each kind in its own sequence and skips used names', () => {
    expect(nextLoopName([], 'point')).toBe('Bookmark 1');
    expect(nextLoopName([lp({ name: 'Loop 1' }), pt({ name: 'Bookmark 1' })], 'point')).toBe('Bookmark 2');
    expect(nextLoopName([lp({ name: 'Loop 1' }), pt({ name: 'Bookmark 1' })], 'loop')).toBe('Loop 2');
    expect(nextLoopName([pt({ name: 'Bookmark 2' })], 'point')).toBe('Bookmark 3');
  });
  it('numbered recall order mixes both kinds by ascending start, not creation', () => {
    const order = recallOrder([pt({ id: 'p', startMs: 50_000, createdAt: '2026-01-02' }), lp({ id: 'a', startMs: 90_000, endMs: 95_000, createdAt: '2026-01-01' }), pt({ id: 'q', startMs: 10_000, createdAt: '2026-01-03' })]);
    expect(order.map((x) => x.id)).toEqual(['q', 'p', 'a']);
  });
  it('the shelf counts loops and bookmarks apart and labels the last item\'s kind', () => {
    const v = { ...newPracticeVideo(ID, 'now'), loops: [lp({ id: 'a' }), pt({ id: 'p', notes: 'the pickup' })], lastLoopId: 'p' };
    const s = shelfItem(v);
    expect([s.loopCount, s.pointCount, s.lastKind, s.lastLoopName, s.noteSnippet]).toEqual([1, 1, 'point', 'Bookmark 1', 'the pickup']);
    expect(shelfItem({ ...v, lastLoopId: 'a' }).lastKind).toBe('loop');
    expect(shelfItem(newPracticeVideo(ID, 'now')).lastKind).toBe('');
  });
});

describe('resolveSeek — the authoritative playhead during a pending seek', () => {
  const pend = { ms: 150_000, at: 1000, from: 10_000 };
  it('no pending seek: the player\'s time, exactly (normal playing capture)', () => {
    expect(resolveSeek(null, 123_456, 5000)).toEqual({ ms: 123_456, pending: null });
  });
  it('while the player still reports the old time, the TARGET is the playhead', () => {
    expect(resolveSeek(pend, 10_000, 1100)).toEqual({ ms: 150_000, pending: pend });
    expect(resolveSeek(pend, 10_300, 1100).ms).toBe(150_000);          // old position plus a little normal playback
  });
  it('once it lands near the target, the player\'s own time is used again', () => {
    expect(resolveSeek(pend, 150_200, 1300)).toEqual({ ms: 150_200, pending: null });
  });
  it('an external seek elsewhere (YouTube\'s own bar) or a timeout ends the pending state', () => {
    expect(resolveSeek(pend, 60_000, 1300)).toEqual({ ms: 60_000, pending: null });
    expect(resolveSeek(pend, 10_000, 9500)).toEqual({ ms: 10_000, pending: null });
  });
});

describe('R — restart from A (key routing)', () => {
  const body = { tag: 'body' };
  it('maps r / R to restartA and respects every existing guard', () => {
    expect(routeKey({ key: 'r' }, body)).toEqual({ type: 'restartA' });
    expect(routeKey({ key: 'R', shiftKey: true }, body)).toEqual({ type: 'restartA' });
    expect(routeKey({ key: 'r', repeat: true }, body)).toBeNull();                       // held key: once only
    expect(routeKey({ key: 'r', metaKey: true }, body)).toBeNull();                      // ⌘R reloads the page
    expect(routeKey({ key: 'r', ctrlKey: true }, body)).toBeNull();
    expect(routeKey({ key: 'r', altKey: true }, body)).toBeNull();
    expect(routeKey({ key: 'r', defaultPrevented: true }, body)).toBeNull();
    for (const t of [{ tag: 'INPUT', type: 'text' }, { tag: 'TEXTAREA' }, { tag: 'SELECT' }, { tag: 'DIV', editable: true }]) expect(routeKey({ key: 'r' }, t), t.tag).toBeNull();
    expect(routeKey({ key: 'r' }, { tag: 'BUTTON' })).toEqual({ type: 'restartA' });      // a focused button keeps only Space/Enter
  });
});

describe('currentItemId — one unambiguous current item', () => {
  const lp = (id: string, a: number, b: number | null): PracticeLoop => ({ id, name: id, notes: '', startMs: a, endMs: b, createdAt: '2026-01-01T00:00:00Z', updatedAt: 'x' });
  const L = lp('loop', 10_000, 20_000), P = lp('pt', 10_000, null), L2 = lp('loop2', 40_000, 50_000);
  const armed = { startMs: 10_000, endMs: 20_000, enabled: true }, disarmed = { ...armed, enabled: false };
  it('an armed range makes its loop current', () => { expect(currentItemId([L, P, L2], armed, null)).toBe('loop'); expect(currentItemId([L, P], armed, 'loop')).toBe('loop'); });
  it('keeps the recalled row current when two loops share endpoints', () => {
    const duplicate = { ...L, id: 'duplicate' };
    expect(currentItemId([L, duplicate], armed, duplicate.id)).toBe(duplicate.id);
  });
  it('range → point recall: only the point is current; the retained, disarmed A/B does not keep the loop current', () => {
    expect(currentItemId([L, P], disarmed, 'pt')).toBe('pt');
    expect(currentItemId([L, P], disarmed, null)).toBeNull();
  });
  it('a recalled loop that was since disarmed is not current; arming another saved loop moves current to it', () => {
    expect(currentItemId([L, P], disarmed, 'loop')).toBeNull();
    expect(currentItemId([L, L2, P], { startMs: 40_000, endMs: 50_000, enabled: true }, 'pt')).toBe('loop2');
  });
});
