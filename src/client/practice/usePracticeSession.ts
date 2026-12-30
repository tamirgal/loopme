import type { ScoreUpdate } from '../../shared/scoreTransfer';
import type { ScoreChange, SelectionCommand } from '../../shared/score';
import { useYouTubeHost } from './youtubeHost';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isPoint, isRangeLoop, pointAt, saveIntent,
  EMPTY_RANGE, FALLBACK_RATES, loopReset, loopStep, matchingLoop, nextLoopName,
  rangeComplete, rangeOf, recallOrder, resolveSeek, setPointA, setPointB, stepRate, fmtTime, enterLoopTarget, validateEndpoint,
  type PendingSeek, type PracticeAction, type PracticeLoop, type PracticeVideo, type Range,
} from '../../shared/practice';
import { normalizeTags } from '../../shared/practiceLibrary';
import { practiceApi } from './api';
import { createSimPlayer, createYouTubePlayer, type LibraryEngine, type PlayerAdapter } from './players';
import { VideoTagSync, localPendingStore, type TagSyncState } from './tagSync';
import { LoopSync, reconcileCreated, type LoopPatch } from './loopSync';
import { metronome } from './metronomeEngine';

export type PlayerState = { status: 'loading' } | { status: 'ready' } | { status: 'error'; kind: 'blocked' | 'unavailable' | 'network'; message: string };

function boundedSpeed(rates: number[], requested: number) {
  const bounds = rates.length ? rates : FALLBACK_RATES;
  return Math.min(Math.max(...bounds), Math.max(Math.min(...bounds), requested));
}

interface SpeedRequest {
  player: PlayerAdapter;
  requested: number;
  save: boolean;
  timer: number;
}

const POLL_MS = 50;       // loop/position poll; YouTube has no timeupdate event

/**
 * `videoId: null` = nothing selected yet (the Loop library keeps ONE session mounted so its YouTube iframe survives
 * selections; `engine` is that persistent iframe). A change of `videoId` resets every per-video piece of state.
 */
export interface SessionOptions { snapshot?: PracticeVideo; videoId: string | null; engine?: LibraryEngine | null; sim: { durationMs: number; failWith?: 'blocked' | 'unavailable' | 'network' } | null; startOverrideMs: number | null; }

/**
 * Everything stateful about one practice session: the persisted record, the player, the A/B loop
 * engine and saved items. The page only renders this.
 */
export function usePracticeSession({ videoId: videoIdOrNull, engine = null, sim, startOverrideMs, snapshot }: SessionOptions) {
  const embedHost = useYouTubeHost();
  const videoId = videoIdOrNull ?? '';
  // The detached player can change its transport in memory. It has no writable library API.
  const api = useMemo(() => {
    if (!snapshot) return practiceApi;
    const readOnly = async (): Promise<never> => { throw new Error('Add this video to your library to edit passages.'); };
    return {
      open: async () => snapshot, video: async () => snapshot, patchState: async () => snapshot,
      writeScoreChanges: readOnly, addLoop: readOnly, patchLoop: readOnly, deleteLoop: readOnly,
    };
  }, [snapshot]);
  const shared = sim ? null : engine;
  const [video, setVideo] = useState<PracticeVideo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [player, setPlayer] = useState<PlayerState>({ status: 'loading' });
  const [playing, setPlaying] = useState(false);
  const [posMs, setPosMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [rate, setRateState] = useState(1);
  const [rates, setRates] = useState<number[]>(FALLBACK_RATES);
  const [range, setRangeState] = useState<Range>(EMPTY_RANGE);
  const [loops, setLoops] = useState<PracticeLoop[]>([]);
  const [message, setMessage] = useState('');
  const [flashId, setFlashId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);   // the item last RECALLED (row click / digit) — never opens an editor
  const [editingId, setEditingId] = useState<string | null>(null);     // the one item whose editor (name, times, note) is open — only an explicit Edit sets it
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);   // the browser refused a scripted play; the page offers a direct Play

  const adapter = useRef<PlayerAdapter | null>(null);
  const playerReady = useRef<boolean>(false);   // true only once a player is ready (not while loading, not after an error)
  const hostRef = useRef<HTMLDivElement | null>(null);
  playerReady.current = player.status === 'ready';
  const rangeRef = useRef(range); rangeRef.current = range;
  const loopsRef = useRef(loops); loopsRef.current = loops;
  const durRef = useRef(durationMs); durRef.current = durationMs;
  const rateRef = useRef(rate); rateRef.current = rate;
  const ratesRef = useRef(rates); ratesRef.current = rates;
  const pendingSeek = useRef<PendingSeek | null>(null);   // far seeks take a while to land; show the target meanwhile
  /** The authoritative playhead right now: the pending seek target until the player lands, else the player's time. */
  const currentMs = useRef<() => number>(() => 0);
  currentMs.current = () => {
    const a = adapter.current;
    if (!a || track.current.waitingSince !== null) return posRef.current;   // (a wrap to A is still landing: the readout shows A)
    return resolveSeek(pendingSeek.current, a.getTimeMs(), performance.now()).ms;
  };
  const track = useRef(loopReset(0));   // loop engine state (see loopStep): wraps on CROSSING B, deliberate seeks reset it
  const posRef = useRef(0);
  const persistTimer = useRef<number | undefined>(undefined);
  const recordFor = useRef<string | null>(null);   // the video whose record is loaded: nothing is persisted for a video before this

  const pendingRate = useRef<SpeedRequest | null>(null);
  const confirmRate = useCallback((request: SpeedRequest, actual: number) => {
    if (pendingRate.current !== request || adapter.current !== request.player) return;
    window.clearTimeout(request.timer);
    pendingRate.current = null;
    if (!Number.isFinite(actual) || actual <= 0) return;
    setRateState(actual);
    if (!request.save || recordFor.current !== videoId) return;
    void api.patchState(videoId, { speed: actual }).catch(e => setMessage('Could not save speed: ' + e.message));
    const percent = (value: number) => Number((value * 100).toFixed(2)) + '%';
    setMessage(Math.abs(actual - request.requested) < 1e-6
      ? 'Speed ' + percent(actual)
      : 'Player applied ' + percent(actual) + ' for requested ' + percent(request.requested));
  }, [api, videoId]);

  const applyRate = useCallback((player: PlayerAdapter, requested: number, save: boolean) => {
    if (pendingRate.current) window.clearTimeout(pendingRate.current.timer);
    const request: SpeedRequest = { player, requested, save, timer: 0 };
    pendingRate.current = request;
    setRateState(requested);
    // YouTube can accept rates absent from its advertised presets. Reconcile
    // against its confirmed rate, including a request that leaves it unchanged.
    request.timer = window.setTimeout(() => confirmRate(request, player.getRate()), 500);
    player.setRate(requested);
    if (player.kind === 'sim') confirmRate(request, player.getRate());
  }, [confirmRate]);

  // ---- load the record (and bump "recently opened")
  useEffect(() => {
    // A different video (library selection): forget everything that belonged to the previous one before its record arrives.
    recordFor.current = null;
    setVideo(null); setLoops([]); setRangeState(EMPTY_RANGE); rangeRef.current = EMPTY_RANGE; setLoadError(null);
    setSelectedId(null); setEditingId(null);
    setPlayer({ status: 'loading' });   // the previous video's 'ready' must not satisfy the next selection
    setAutoplayBlocked(false); setDurationMs(0); setPosMs(0); posRef.current = 0; pendingSeek.current = null; track.current = loopReset(0);
    if (!videoIdOrNull) return;
    let alive = true;
    api.open(videoId, startOverrideMs).then((v) => {
      if (!alive) return;
      recordFor.current = videoId;
      setVideo(v); setLoops(v.loops); setRangeState(startOverrideMs === null ? v.range : { ...v.range, enabled: false });
      setPosMs(startOverrideMs ?? v.lastPositionMs); posRef.current = startOverrideMs ?? v.lastPositionMs;
      if (v.durationMs) setDurationMs(v.durationMs);
    }, (e: Error) => { if (alive) setLoadError(e.message); });
    return () => { alive = false; };
  }, [api, videoId, startOverrideMs]);

  // ---- persistence of the view state (debounced; flushed when the page hides)
  const persistNow = useCallback(() => {
    window.clearTimeout(persistTimer.current);
    if (!videoId || recordFor.current !== videoId) return;   // never write a video's state before its own record has been read
    const a = adapter.current;
    const pos = currentMs.current();   // the displayed position, not a stale player clock mid-seek
    const body = { positionMs: pos };
    api.patchState(videoId, body).catch(e => setMessage('Could not save your place: ' + e.message));
  }, [api, videoId]);
  const persistSoon = useCallback(() => { window.clearTimeout(persistTimer.current); persistTimer.current = window.setTimeout(() => persistNow(), 800); }, [persistNow]);
  useEffect(() => {
    const flush = () => persistNow();
    const vis = () => { if (document.visibilityState === 'hidden') flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', vis);
    const every = window.setInterval(() => { if (adapter.current?.isPlaying()) persistNow(); }, 4000);
    return () => { window.removeEventListener('pagehide', flush); document.removeEventListener('visibilitychange', vis); window.clearInterval(every); flush(); };
  }, [persistNow]);

  // The library's persistent iframe is created as soon as its host exists (blank, no autoplay) — before anything is selected —
  // so the first selection can `loadVideoById` straight away instead of waiting for the YouTube API and a new iframe.
  useEffect(() => { if (shared && hostRef.current) shared.mount(hostRef.current); }, [shared]);

  // ---- the player: created once the record is known, so the restored position is its start
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !video) return;
    setPlayer({ status: 'loading' });
    const startMs = startOverrideMs ?? video.lastPositionMs;
    const cacheInfo = (info: import('./players').PlayerInfo) => {
      const patch = {
        ...(info.title ? { title: info.title } : {}),
        ...(info.channel ? { channel: info.channel } : {}),
        ...(info.durationMs > 0 ? { durationMs: info.durationMs } : {}),
      };
      if (!Object.keys(patch).length) return;
      if (info.durationMs > 0) setDurationMs(info.durationMs);
      setVideo(v => v?.videoId === videoId ? { ...v, ...patch } : v);
      void api.patchState(videoId, patch).catch(e => setMessage('Could not cache video details: ' + e.message));
    };
    let recordedPlayback = false;
    const ev: import('./players').PlayerEvents = {
      onReady: (info: { durationMs: number; rates: number[]; title: string; channel: string }) => {
        setRates(info.rates);
        if (info.durationMs > 0) setDurationMs(info.durationMs);
        const want = boundedSpeed(info.rates, video.speed);
        if (adapter.current) applyRate(adapter.current, want, false);
        setPlayer({ status: 'ready' });
        cacheInfo(info);
        if (sim) adapter.current?.seek(startMs);
      },
      onInfo: (info) => {
        if (info.rates.length) setRates(info.rates);
        cacheInfo(info);
      },
      onRateChange: (actual) => {
        const request = pendingRate.current;
        if (request && Math.abs(actual - request.requested) < 1e-6) confirmRate(request, actual);
        else if (!request && Number.isFinite(actual) && actual > 0) setRateState(actual);
      },
      onAutoplayBlocked: () => setAutoplayBlocked(true),
      onPlaying: (p: boolean) => {
        setPlaying(p);
        if (!p) {
          if (adapter.current?.getState() === 2) recordedPlayback = false;
          return;
        }
        setAutoplayBlocked(false);
        metronome.videoStarted();
        if (!snapshot && !recordedPlayback) {
          recordedPlayback = true;
          void practiceApi.recordPlayback(videoId).catch(e => setMessage(e.message));
        }
      },
      onEnded: () => {
        const r = rangeRef.current;
        if (r.enabled && rangeComplete(r)) { adapter.current?.seek(r.startMs); adapter.current?.play(); }   // (the video was playing: the metronome is already off)
      },
      onError: (kind: 'blocked' | 'unavailable' | 'network', message: string) => setPlayer({ status: 'error', kind, message }),
    };
    const a = sim
      ? createSimPlayer(host, startMs, sim.durationMs, ev, sim.failWith)
      : shared ? shared.attach(videoId, ev)
      : createYouTubePlayer(host, videoId, startMs, ev, embedHost);
    adapter.current = a;
    if (sim) window.__practiceSim = { durationMs: sim.durationMs, adapter: a };
    window.__practicePlayer = a;   // inspection handle for browser checks (read-only use)
    return () => {
      if (pendingRate.current?.player === a) {
        window.clearTimeout(pendingRate.current.timer);
        pendingRate.current = null;
      }
      a.destroy(); if (adapter.current === a) adapter.current = null; setPlaying(false);
    };
  }, [video?.videoId, sim?.durationMs, sim?.failWith, embedHost]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the metronome's handoff: starting it pauses THIS player where it is (position, A/B range and selection untouched)
  useEffect(() => metronome.registerVideo({ pause: () => { adapter.current?.pause(); } }), []);

  // ---- the clock: position readout + loop enforcement
  useEffect(() => {
    const id = window.setInterval(() => {
      const a = adapter.current;
      if (!a) return;
      const now = performance.now();
      const r0 = resolveSeek(pendingSeek.current, a.getTimeMs(), now);
      pendingSeek.current = r0.pending;
      const t = r0.ms;
      if (pendingSeek.current) { posRef.current = t; setPosMs(t); return; }   // a deliberate seek is still landing
      const step = loopStep(track.current, rangeRef.current, t, now, a.isPlaying());
      track.current = step.track;
      if (step.seekTo !== null) a.seek(step.seekTo);
      posRef.current = step.shownMs; setPosMs(step.shownMs);
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, []);

  // ---- commands
  const flash = (m: string) => setMessage(m);
  const seek = useCallback((ms: number, play = false) => {
    const a = adapter.current; if (!a) return;
    const clamped = Math.max(0, durRef.current > 0 ? Math.min(ms, durRef.current) : ms);
    pendingSeek.current = { ms: clamped, at: performance.now(), from: a.getTimeMs() };
    if (play) metronome.videoStarted();
    if (play && a.playFrom) a.playFrom(clamped);
    else {
      a.seek(clamped);
      if (play) a.play();
    }
    posRef.current = clamped; track.current = loopReset(clamped); setPosMs(clamped); persistSoon();
  }, [persistSoon]);
  /** Every deliberate play goes through here: the metronome stops FIRST (its click would otherwise overlap the video until the iframe reports back). */
  const playNow = useCallback(() => { const a = adapter.current; if (!a) return; metronome.videoStarted(); a.play(); }, []);
  const togglePlay = useCallback(() => { const a = adapter.current; if (!a) return; if (a.isPlaying()) a.pause(); else playNow(); }, [playNow]);
  const setRange = useCallback((r: Range) => { setRangeState(r); rangeRef.current = r;
    if (recordFor.current === videoId) void api.patchState(videoId, { range: r }).catch(e => setMessage('Could not save loop range: ' + e.message));
  }, [api, videoId]);
  const setA = useCallback(() => {
    const r = setPointA(rangeRef.current, posRef.current, durRef.current);
    setRange(r); flash(rangeComplete(r) ? `Looping ${fmtTime(r.startMs as number, true)} → ${fmtTime(r.endMs as number, true)}` : `A set at ${fmtTime(r.startMs as number, true)} — press ] to set B`);
  }, [setRange]);
  const setB = useCallback(() => {
    const r = setPointB(rangeRef.current, posRef.current, durRef.current);
    setRange(r);
    flash(rangeComplete(r) ? `Looping ${fmtTime(r.startMs as number, true)} → ${fmtTime(r.endMs as number, true)}` : `B set at ${fmtTime(r.endMs as number, true)} — press [ to set A before it`);
    if (rangeComplete(r) && adapter.current && posRef.current >= (r.endMs as number)) seek(r.startMs as number);
  }, [setRange, seek]);
  /**
   * Install a range. When it turns looping ON (or is a freshly completed pair) and the playhead is outside
   * [A,B), jump to A — paused or playing, the play state is never touched; an in-range playhead stays put.
   */
  const applyRange = useCallback((next: Range, wasEnabled: boolean) => {
    setRange(next);
    if (next.enabled && !wasEnabled) {
      const t = enterLoopTarget(next, posRef.current);
      if (t !== null) seek(t);
    }
  }, [setRange, seek]);
  const toggleLoop = useCallback(() => {
    const r = rangeRef.current;
    if (!rangeComplete(r)) { flash('Set A with [ and B with ] first'); return; }
    applyRange({ ...r, enabled: !r.enabled }, r.enabled); flash(r.enabled ? 'Loop off' : 'Loop on');
  }, [applyRange]);
  /** A typed A (`start`) or B (`end`). Returns an error message when refused (shown in the field). */
  const commitEndpoint = useCallback((which: 'start' | 'end', text: string): string | null => {
    const r = rangeRef.current;
    const res = validateEndpoint(which, text, which === 'start' ? r.endMs : r.startMs, durRef.current);
    if (!res.ok) return res.error;
    const a = which === 'start' ? res.ms : r.startMs, b = which === 'end' ? res.ms : r.endMs;
    const done = a !== null && b !== null;
    applyRange({ startMs: a, endMs: b, enabled: done ? (rangeComplete(r) ? r.enabled : true) : false }, r.enabled && rangeComplete(r));
    flash(`${which === 'start' ? 'A' : 'B'} set to ${fmtTime(res.ms, true)}`);
    return null;
  }, [applyRange]);
  /**
   * Restart from A — the one action behind both the button and the R key. Seeks to the EXACT current A and plays,
   * from pause, from outside the range, with only A marked, or with looping off. The loop toggle, both markers
   * and the speed are left alone. With no A, or no usable player, it does nothing at all.
   */
  const restartFromA = useCallback(() => {
    const a = adapter.current, r = rangeRef.current;
    if (!a || playerReady.current !== true || r.startMs === null) return;
    seek(r.startMs);
    playNow();
    flash(`Restarted from A at ${fmtTime(r.startMs, true)}`);
  }, [seek, playNow]);
  const restartFromB = useCallback(() => {
    const r = rangeRef.current;
    if (!adapter.current || !playerReady.current || r.endMs === null) return;
    setRange(setPointA(r, r.endMs, durRef.current));
    seek(r.endMs, true);
    flash(`New A at ${fmtTime(r.endMs, true)} · Set B to finish the next loop`);
  }, [setRange, seek]);
  const clearRange = useCallback(() => { setRange({ ...EMPTY_RANGE }); flash('Loop cleared'); }, [setRange]);
  const loopOver = useCallback((startMs: number, endMs: number, label: string, play = true) => {
    const r = rangeOf(startMs, endMs, true);
    setRange(r); seek(r.startMs as number, play);
    flash(`Looping ${label}`);
  }, [setRange, seek]);

  const setSpeed = useCallback((r: number) => {
    const a = adapter.current; if (!a) return;
    if (!Number.isFinite(r)) return;
    applyRate(a, boundedSpeed(ratesRef.current, r), true);
  }, [applyRate]);
  const stepSpeed = useCallback((dir: 1 | -1) => setSpeed(stepRate(ratesRef.current, rateRef.current, dir)), [setSpeed]);

  // Loop edits show at once; LoopSync tells the database (ordered, create-aware, delete-aware) — see loopSync.ts.
  const [tagsEpoch, setTagsEpoch] = useState(0);
  const bumpTags = useCallback(() => setTagsEpoch((n) => n + 1), []);
  const [tagState, setTagState] = useState<TagSyncState>({ dirty: false, saving: false, error: null });
  const sync = useMemo(() => new LoopSync({
    add: (body) => api.addLoop(videoId, body),
    patch: (id, patch) => api.patchLoop(videoId, id, patch).then(
      (r) => {
        if (patch.tags) bumpTags();
        if (patch.starred !== undefined && recordFor.current === videoId) {
          setLoops(loops => loops.map(loop => loop.id === id ? { ...loop, starred: patch.starred } : loop));
        }
        return r;
      },
      (e: Error) => {
        // The chips showed the edit at once; if the database refused it, show what is REALLY saved instead of a tag that is not.
        if (patch.tags) void api.video(videoId).then((v) => setLoops((l) => l.map((x) => {
          const saved = v.loops.find((q) => q.id === id); if (!saved || x.id !== id) return x;
          const n = { ...x }; if (saved.tags?.length) n.tags = saved.tags; else delete n.tags; return n;
        })), () => undefined);
        throw e;
      }),
    del: (id) => api.deleteLoop(videoId, id),
  }, (m) => setMessage(m)), [api, videoId, bumpTags]);
  useEffect(() => {
    const all = () => { void sync.flushAll(); };
    window.addEventListener('pagehide', all);
    return () => { window.removeEventListener('pagehide', all); all(); };
  }, [sync]);

  const tmpCounter = useRef(0);
  /**
   * Create a saved item at A (and B, for a loop). Optimistic: the row shows at once; edits made before the database
   * answers are kept and replayed, and a delete in that window removes the database item (LoopSync).
   */
  const createItem = useCallback(async (startMs: number, endMs: number | null) => {
    const kind = endMs === null ? 'point' : 'loop';
    const tmpId = `tmp-${++tmpCounter.current}-${Date.now()}`;
    const t = new Date().toISOString();
    const optimistic: PracticeLoop = { id: tmpId, name: nextLoopName(loopsRef.current, kind), notes: '', startMs, endMs, createdAt: t, updatedAt: t };
    loopsRef.current = [...loopsRef.current, optimistic];   // visible to the duplicate checks before React re-renders
    setLoops((l) => [...l, optimistic]);
    flash('Saving…');
    const saved = await sync.create(optimistic);
    if (!saved) { setLoops((l) => l.filter((x) => x.id !== tmpId)); setEditingId((c) => (c === tmpId ? null : c)); return; }   // failed (message shown) or deleted meanwhile
    setLoops((l) => l.map((x) => (x.id === tmpId ? reconcileCreated(saved, x) : x)));
    setEditingId((cur) => (cur === tmpId ? saved.id : cur));
    setSelectedId((cur) => (cur === tmpId ? saved.id : cur));
    flash(`${kind === 'loop' ? 'Saved loop' : 'Bookmarked'} “${optimistic.name}” at ${fmtTime(startMs, true)} — use the pencil to rename it`);
    setFlashId(saved.id);
    return saved.id;
  }, [sync]);

  const bookmarkLinked = async (ms: number) => {
    const existing = pointAt(loopsRef.current, ms);
    const id = existing?.id ?? await createItem(ms, null);
    if (id) { setSelectedId(id); setFlashId(id); }
  };
  const nowMs = () => Math.round(currentMs.current());
  /**
   * The Save action (key M / button): A+B → a loop; only A → a bookmark at A; neither → a bookmark at the playhead.
   * The working range and the play state are left exactly as they were.
   */
  const saveLoop = useCallback(async () => {
    const r = rangeRef.current;
    const intent = saveIntent(r);
    if (intent === 'loop' && rangeComplete(r)) {
      const dup = matchingLoop(loopsRef.current, r);
      if (dup) { flash(`Already saved as “${dup.name}”`); setFlashId(dup.id); return; }
      await createItem(r.startMs, r.endMs);
      return;
    }
    const at = intent === 'point-at-a' ? (r.startMs as number) : nowMs();
    const dup = pointAt(loopsRef.current, at);
    if (dup) { flash(`Already bookmarked as “${dup.name}”`); setFlashId(dup.id); return; }
    await createItem(at, null);
  }, [createItem]);
  /** One-tap capture of the CURRENT position as a bookmark — works with a range active and never touches playback. */
  const bookmarkHere = useCallback(async () => {
    const at = nowMs();
    const dup = pointAt(loopsRef.current, at);
    if (dup) { flash(`Already bookmarked as “${dup.name}”`); setFlashId(dup.id); return; }
    await createItem(at, null);
  }, [createItem]);

  /**
   * `positioned`: the player was ALREADY sent to this item's start (and told to play) by the library's synchronous
   * `engine.audition` — only the page's own state (A/B, loop engine, selection) is brought into line; no second seek/play.
   */
  const recall = useCallback((loop: PracticeLoop, play = true, positioned = false) => {
    setAutoplayBlocked(false);
    const settle = (ms: number) => {   // the playhead readout shows the target until the player lands there
      pendingSeek.current = { ms, at: performance.now(), from: adapter.current?.getTimeMs() ?? 0 };
      posRef.current = ms; track.current = loopReset(ms); setPosMs(ms); persistSoon();
    };
    if (isRangeLoop(loop)) {
      if (positioned) { setRange(rangeOf(loop.startMs, loop.endMs, true)); settle(loop.startMs); flash(`Looping “${loop.name}”`); }
      else loopOver(loop.startMs, loop.endMs, `“${loop.name}”`, play);
    } else {
      // A bookmark: disarm the previous loop (looping off, markers kept), go to A, and let playback carry on past it.
      const r = rangeRef.current;
      if (r.enabled) setRange({ ...r, enabled: false });
      if (positioned) settle(loop.startMs); else seek(loop.startMs, play);
      flash(`Bookmark “${loop.name}” at ${fmtTime(loop.startMs, true)}`);
    }
    if (!sync.isTemp(loop.id)) api.patchState(videoId, { lastLoopId: sync.realId(loop.id) }).catch(() => undefined);
    setFlashId(loop.id); setSelectedId(loop.id);
  }, [api, loopOver, videoId, sync, setRange, seek, persistSoon]);

  const editLoop = useCallback((id: string, patch: Partial<Pick<PracticeLoop, 'name' | 'notes' | 'tags' | 'starred'>>, immediate = false) => {
    const { starred, ...optimistic } = patch;
    if (Object.keys(optimistic).length) {
      setLoops(loops => loops.map(loop => loop.id === id ? { ...loop, ...optimistic } : loop));
    }
    sync.edit(id, patch, immediate);
    if (starred !== undefined) void sync.flush(id);
  }, [sync]);
  /** The performer of this video (optional; '' clears it). Saved at once — it is a discrete edit, not typing. */
  const setArtist = useCallback((artist: string) => {
    const a = artist.replace(/\s+/g, ' ').trim();
    setVideo((v) => { if (!v) return v; const n = { ...v }; if (a) n.artist = a; else delete n.artist; return n; });
    api.patchState(videoId, { artist: a }).catch((e: Error) => setMessage(`Could not save the artist: ${e.message}`));
  }, [api, videoId]);
  /**
   * Video-level tags (inherited by every item). Shown at once; VideoTagSync writes them strictly in order and
   * coalesced, reports unsaved/failed state, and flushes on navigation. `tagsEpoch` ticks on every CONFIRMED tag
   * write (video or item) — the page refreshes the autocomplete vocabulary from that, never from a timer.
   */
  const tagSync = useMemo(() => new VideoTagSync(
    (tags, rev) => api.patchState(videoId, { tags, tagsRev: rev }),
    (st) => setTagState(st),
    () => bumpTags(),
    snapshot ? undefined : localPendingStore(videoId),
  ), [api, videoId, bumpTags]);
  useEffect(() => {
    const out = () => { tagSync.flushOnLeave(); };
    window.addEventListener('pagehide', out);
    return () => { window.removeEventListener('pagehide', out); out(); };
  }, [tagSync]);
  // A video-tag edit that was durable but unconfirmed when the page last went away is replayed (ordered by revision) once the record loads.
  const replayed = useRef<VideoTagSync | null>(null);
  useEffect(() => {
    if (!video || replayed.current === tagSync) return;
    replayed.current = tagSync;
    const again = tagSync.restore(video.tagsRev ?? 0);
    if (again) setVideo((v) => { if (!v) return v; const n = { ...v }; if (again.length) n.tags = again; else delete n.tags; return n; });
  }, [video, tagSync]);
  useEffect(() => {
    if (snapshot || !videoIdOrNull) return;
    let alive = true;
    const refresh = () => {
      void api.video(videoId).then(v => {
        if (!alive || recordFor.current !== videoId) return;
        setVideo(v); setLoops(v.loops); tagSync.restore(v.tagsRev ?? 0);
        setSelectedId(selected => v.loops.some(l => l.id === selected) ? selected : null);
        setEditingId(editing => v.loops.some(l => l.id === editing) ? editing : null);
        bumpTags();
      }, () => {
        if (!alive) return;
        recordFor.current = null;
        setLoops([]); setSelectedId(null); setEditingId(null);
        setMessage('This video was removed from the synced library.');
      });
    };
    const flush = (event: Event) => {
      const pending = (event as CustomEvent<Promise<unknown>[]>).detail;
      pending.push(sync.flushAll(), tagSync.flush());
    };
    window.addEventListener('loopme-drive-applied',refresh);
    window.addEventListener('loopme-drive-flush',flush);
    return () => { alive=false; window.removeEventListener('loopme-drive-applied',refresh); window.removeEventListener('loopme-drive-flush',flush); };
  }, [snapshot,videoIdOrNull,videoId,api,sync,tagSync,bumpTags]);
  const setVideoTags = useCallback((tags: string[]) => {
    const t = normalizeTags(tags);
    setVideo((v) => { if (!v) return v; const n = { ...v }; if (t.length) n.tags = t; else delete n.tags; return n; });
    tagSync.set(t);
  }, [tagSync]);
  const retryVideoTags = useCallback(() => { void tagSync.retry(); }, [tagSync]);
  const flushLoop = useCallback((id: string) => sync.flush(id), [sync]);

  /**
   * Edit one end of a SAVED loop by typing. Persisted at once; if that loop is what the working A/B currently
   * is, the live range follows (looping state kept) so playback and the amber band agree with the row.
   */
  const editLoopTime = useCallback((id: string, which: 'start' | 'end', text: string): string | null => {
    const loop = loopsRef.current.find((x) => x.id === id);
    if (!loop) return 'That item no longer exists';
    const r = rangeRef.current;
    const wasActive = isRangeLoop(loop) && rangeComplete(r) && r.startMs === loop.startMs && r.endMs === loop.endMs;
    // B is optional: clearing it turns a loop into a point bookmark (A stays; the live loop, if it was this one, disarms).
    if (which === 'end' && text.trim() === '') {
      if (isPoint(loop)) return null;
      setLoops((l) => l.map((x) => (x.id === id ? { ...x, endMs: null } : x)));
      sync.edit(id, { endMs: null }, true);
      if (wasActive) setRange({ startMs: r.startMs, endMs: null, enabled: false });
      flash(`“${loop.name}” is now a bookmark at ${fmtTime(loop.startMs, true)} (B cleared)`);
      return null;
    }
    const res = validateEndpoint(which, text, which === 'start' ? loop.endMs : loop.startMs, durRef.current);
    if (!res.ok) return res.error;
    const patch: LoopPatch = which === 'start' ? { startMs: res.ms } : { endMs: res.ms };
    setLoops((l) => l.map((x) => (x.id === id ? { ...x, ...patch } : x)));
    sync.edit(id, patch, true);
    if (wasActive) setRange({ startMs: which === 'start' ? res.ms : r.startMs, endMs: which === 'end' ? res.ms : r.endMs, enabled: r.enabled });
    flash(which === 'end' && isPoint(loop) ? `“${loop.name}” is now a loop (B added at ${fmtTime(res.ms, true)})` : `“${loop.name}” ${which === 'start' ? 'start' : 'end'} set to ${fmtTime(res.ms, true)}`);
    return null;
  }, [sync, setRange]);
  async function writeScoreChanges(loopId: string, changes: ScoreChange[] | SelectionCommand | ScoreUpdate) {
    const { score, edits } = await api.writeScoreChanges(videoId, loopId, changes);
    if (recordFor.current === videoId) setLoops(rows => rows.map(row => row.id === loopId ? { ...row, score } : row));
    return edits;
  }
  const deleteLoop = useCallback((id: string) => {
    setSelectedId((c) => (c === id ? null : c)); setEditingId((c) => (c === id ? null : c));
    setLoops((l) => l.filter((x) => x.id !== id));
    sync.remove(id);
  }, [sync]);

  const dispatch = useCallback((a: PracticeAction) => {
    switch (a.type) {
      case 'toggle': togglePlay(); break;
      case 'skim': seek(posRef.current + a.ms); break;
      case 'setA': setA(); break;
      case 'setB': setB(); break;
      case 'save': void saveLoop(); break;
      case 'recall': { const l = recallOrder(loopsRef.current)[a.n - 1]   /* same list as the visible slots, pending creates included */; if (l) recall(l); else flash(`No loop saved in slot ${a.n}`); break; }
      case 'speed': stepSpeed(a.dir); break;
      case 'toggleLoop': toggleLoop(); break;
      case 'clearRange': clearRange(); break;
      case 'restartA': restartFromA(); break;
    }
  }, [togglePlay, seek, setA, setB, saveLoop, recall, stepSpeed, toggleLoop, clearRange, restartFromA]);

  return {
    video, loadError, player, playing, posMs, durationMs, rate, rates, range, loops, message, flashId,
    hostRef, adapter, selectedId, setSelectedId, editingId, setEditingId,
    autoplayBlocked, seek, togglePlay, play: playNow, setRange, setA, setB, toggleLoop, commitEndpoint, clearRange, restartFromA, restartFromB, loopOver, setSpeed, stepSpeed, saveLoop, bookmarkHere, recall,
    editLoop, flushLoop, editLoopTime, deleteLoop, setArtist, setVideoTags, retryVideoTags, tagState, tagsEpoch,
    dispatch, bookmarkLinked, writeScoreChanges, currentMs,
  };
}
