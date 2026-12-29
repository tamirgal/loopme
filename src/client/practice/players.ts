import { accountHost } from './youtubeHost';
/**
 * The one seam between the Practice page and a video player. The page only ever talks to a
 * `PlayerAdapter`; the real one wraps the official YouTube IFrame Player (streaming — nothing
 * is downloaded), the other is a clock-driven simulation used by `?sim=1` so loops, shortcuts
 * and resume can be exercised deterministically without a network. The sim is NEVER chosen
 * unless the URL asks for it, and the page labels itself when it is active.
 */
import { FALLBACK_RATES } from '../../shared/practice';

export interface PlayerInfo { durationMs: number; rates: number[]; title: string; channel: string; }
export interface PlayerEvents {
  onReady(info: PlayerInfo): void;
  onPlaying(playing: boolean): void;
  onRateChange?(rate: number): void;
  onEnded(): void;
  /** `blocked` = the owner disallows embedding; `unavailable` = private/removed/invalid; `network` = the API never loaded. */
  onError(kind: 'blocked' | 'unavailable' | 'network', message: string): void;
  /** Later metadata for the loaded video (duration/title arrive after a `loadVideoById`, not at `onReady`). */
  onInfo?(info: PlayerInfo): void;
  /** The browser refused a scripted play (YouTube's `onAutoplayBlocked`). Playback is NOT claimed; the page offers a direct Play. */
  onAutoplayBlocked?(): void;
}

export interface PlayerAdapter {
  kind: 'youtube' | 'sim';
  play(): void;
  playFrom?(ms: number): void;
  pause(): void;
  seek(ms: number): void;
  getTimeMs(): number;
  getDurationMs(): number;
  isPlaying(): boolean;
  /** Raw player state for diagnostics: YouTube's -1 unstarted · 0 ended · 1 playing · 2 paused · 3 buffering · 5 cued. */
  getState(): number;
  /** The video id the player REPORTS it has loaded (YouTube's own `getVideoData`) — for browser checks; '' when unknown. */
  getLoadedVideoId?(): string;
  setRate(rate: number): void;
  getRate(): number;
  getRates(): number[];
  destroy(): void;
}

// ------------------------------------------------------------------ YouTube

interface YTPlayer {
  playVideo(): void; pauseVideo(): void; cueVideoById(o: { videoId: string; startSeconds: number }): void; loadVideoById(o: { videoId: string; startSeconds: number }): void; getIframe?(): HTMLIFrameElement; seekTo(s: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number; getDuration(): number; getPlayerState(): number;
  setPlaybackRate(r: number): void; getPlaybackRate(): number; getAvailablePlaybackRates(): number[];
  getVideoData(): { title?: string; author?: string; video_id?: string }; destroy(): void;
}
interface YTNamespace {
  Player: new (el: HTMLElement | string, opts: object) => YTPlayer;
  PlayerState: { PLAYING: number; PAUSED: number; ENDED: number; BUFFERING: number };
}
declare global { interface Window { YT?: YTNamespace; onYouTubeIframeAPIReady?: () => void; __practiceSim?: SimControls; __practicePlayer?: PlayerAdapter; } }

let apiPromise: Promise<YTNamespace> | null = null;
/** Loads https://www.youtube.com/iframe_api once. Rejects (and resets) if it doesn't arrive. */
export function loadYouTubeApi(timeoutMs = 10_000): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const timer = setTimeout(() => { apiPromise = null; reject(new Error('timeout')); }, timeoutMs);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { prev?.(); clearTimeout(timer); resolve(window.YT as YTNamespace); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.onerror = () => { clearTimeout(timer); apiPromise = null; s.remove(); reject(new Error('script')); };
    document.head.appendChild(s);
  });
  return apiPromise;
}

/** YouTube error codes: 2 invalid id · 5 HTML5 error · 100 removed/private · 101/150 embedding disabled. */
export function classifyYouTubeError(code: number): { kind: 'blocked' | 'unavailable'; message: string } {
  if (code === 101 || code === 150) return { kind: 'blocked', message: 'The owner of this video does not allow it to be played in an embedded player.' };
  if (code === 100) return { kind: 'unavailable', message: 'This video is private or has been removed.' };
  if (code === 2) return { kind: 'unavailable', message: 'YouTube says this video id is not valid.' };
  return { kind: 'unavailable', message: 'The YouTube player could not play this video (error ' + code + ').' };
}

export function createYouTubePlayer(host: HTMLElement, videoId: string, startMs: number, ev: PlayerEvents, embedHost = accountHost): PlayerAdapter {
  let yt: YTPlayer | null = null;
  let destroyed = false;
  let playing = false;
  let wantRate = 1;
  let cuedMs: number | null = startMs;   // offset of a not-yet-started video (what a cue shows)
  void loadYouTubeApi().then((YT) => {
    if (destroyed) return;
    const mount = document.createElement('div');
    host.appendChild(mount);
    yt = new YT.Player(mount, {
      videoId,
      host: embedHost,
      playerVars: {
        // disablekb: the page owns the keyboard (Space/M/1-9 would otherwise be YouTube's mute/seek-to-%).
        // playsinline: iOS plays in place. rel=0: related videos from this channel only.
        disablekb: 1, playsinline: 1, rel: 0, modestbranding: 1, start: Math.floor(startMs / 1000),
        origin: window.location.origin, enablejsapi: 1,
      },
      events: {
        onReady: () => {
          if (destroyed || !yt) return;
          const d = yt.getVideoData();
          const rates = yt.getAvailablePlaybackRates?.() ?? [];
          ev.onReady({ durationMs: Math.round(yt.getDuration() * 1000), rates: rates.length ? rates : FALLBACK_RATES, title: d?.title ?? '', channel: d?.author ?? '' });
          if (startMs % 1000) yt.cueVideoById({ videoId, startSeconds: startMs / 1000 });
          if (wantRate !== 1) yt.setPlaybackRate(wantRate);
        },
        onStateChange: (e: { data: number }) => {
          playing = e.data === YT.PlayerState.PLAYING || e.data === YT.PlayerState.BUFFERING;
          if (playing) cuedMs = null;
          if (e.data === YT.PlayerState.PLAYING && yt) {
            const d = yt.getVideoData();
            ev.onInfo?.({ title: d?.title ?? '', channel: d?.author ?? '', durationMs: Math.round(yt.getDuration() * 1000), rates: yt.getAvailablePlaybackRates?.() ?? [] });
          }
          ev.onPlaying(e.data === YT.PlayerState.PLAYING);
          if (e.data === YT.PlayerState.ENDED) ev.onEnded();
        },
        onPlaybackRateChange: (e: { data: number }) => { if (!destroyed) ev.onRateChange?.(e.data); },
        onAutoplayBlocked: () => ev.onAutoplayBlocked?.(),
        onError: (e: { data: number }) => { const c = classifyYouTubeError(e.data); ev.onError(c.kind, c.message); },
      },
    });
  }, () => { if (!destroyed) ev.onError('network', 'The YouTube player could not be loaded — check your connection.'); });

  return {
    kind: 'youtube',
    play: () => yt?.playVideo(),
    playFrom: (ms) => {
      if (!yt?.getPlayerState) return;
      const state = yt.getPlayerState();
      if (state === -1 || state === 5) {
        cuedMs = ms;
        yt.loadVideoById({ videoId, startSeconds: ms / 1000 });
        if (wantRate !== 1) yt.setPlaybackRate(wantRate);
      } else {
        cuedMs = null;
        yt.seekTo(ms / 1000, true);
        yt.playVideo();
      }
    },
    pause: () => yt?.pauseVideo(),
    seek: (ms) => {
      if (!yt) return;
      const st = yt.getPlayerState?.();
      // Observed with the real player: a seekTo issued BEFORE the first play leaves it stuck in
      // "unstarted" (-1), and a later playVideo() then does nothing (3 of 4 runs). Re-cueing at the
      // wanted offset is the supported way to move a video that has not started yet.
      if (st === -1 || st === 5) { cuedMs = Math.max(0, ms); yt.cueVideoById({ videoId, startSeconds: cuedMs / 1000 }); }
      else { cuedMs = null; yt.seekTo(Math.max(0, ms) / 1000, true); }
    },
    getTimeMs: () => (cuedMs !== null && !playing ? cuedMs : Math.round((yt?.getCurrentTime?.() ?? 0) * 1000)),
    getDurationMs: () => Math.round((yt?.getDuration?.() ?? 0) * 1000),
    isPlaying: () => playing,
    getState: () => yt?.getPlayerState?.() ?? -1,
    getLoadedVideoId: () => yt?.getVideoData?.()?.video_id ?? '',
    setRate: (r) => { wantRate = r; yt?.setPlaybackRate?.(r); },
    getRate: () => yt?.getPlaybackRate?.() ?? wantRate,
    getRates: () => { const r = yt?.getAvailablePlaybackRates?.(); return r && r.length ? r : FALLBACK_RATES; },
    destroy: () => { destroyed = true; try { yt?.destroy(); } catch { /* already gone */ } host.replaceChildren(); },
  };
}

// ------------------------------------------------------------------ persistent library engine

/**
 * ONE YouTube iframe for the whole Loop library, reused across videos. A fresh iframe per selection (the old design) made
 * a cross-video click wait for: record fetch → iframe + API handshake → cue → a late `playVideo()` — by which time the
 * click's user activation was spent and the player showed its poster. Here the iframe is created (blank, no autoplay) when
 * the library opens, and `audition()` — called synchronously from the click/key handler — issues the official
 * `loadVideoById({videoId,startSeconds})` at once. Latest request wins; nothing is muted; a refused play surfaces as
 * `onAutoplayBlocked` and is never reported as playing.
 *
 * Sessions (one per selected video) `attach()` to it and get an ordinary `PlayerAdapter` that is inert once the engine
 * has moved on to another video; whatever the engine already knows (ready, playing, blocked, error) is replayed to them.
 */
export interface LibraryEngine {
  mount(host: HTMLElement): void;
  audition(videoId: string, startMs: number, play: boolean): void;
  /** Stop wanting to play: pause the iframe where it is and turn a held (not yet landed) play request into a silent one. Selection is untouched. */
  halt(): void;
  attach(videoId: string, ev: PlayerEvents): PlayerAdapter;
  currentVideoId(): string | null;
  destroy(): void;
}

export function createLibraryEngine(embedHost = accountHost): LibraryEngine {
  let host: HTMLElement | null = null;
  let yt: YTPlayer | null = null;
  let ytReady = false, building = false;
  let gen = 0;                                    // bumps on every (re)build/destroy so late async results are ignored
  let videoId: string | null = null;              // the video the iframe is on (or about to be)
  let want: { videoId: string; startMs: number; play: boolean } | null = null;   // latest request, held until the player is ready
  let state = -1;
  let cuedMs: number | null = null;               // offset a not-yet-started video will show
  let target = 0;                                 // where a direct Play should start when the video has not started
  let blocked = false;
  let error: { kind: 'blocked' | 'unavailable' | 'network'; message: string } | null = null;
  let listener: { videoId: string; ev: PlayerEvents } | null = null;
  let wantRate = 1, lastDur = 0;
  const departed = new Map<string, number>();     // where each video was when the engine left it (per-video persistence)

  const to = (): PlayerEvents | null => (listener && listener.videoId === videoId ? listener.ev : null);
  const isPlayingState = () => state === 1 || state === 3;
  const nowMs = () => (cuedMs !== null && !isPlayingState() ? cuedMs : Math.round((yt?.getCurrentTime?.() ?? 0) * 1000));
  const info = (): PlayerInfo => {
    const d = yt?.getVideoData?.(); const rates = yt?.getAvailablePlaybackRates?.() ?? [];
    return { durationMs: Math.round((yt?.getDuration?.() ?? 0) * 1000), rates: rates.length ? rates : FALLBACK_RATES, title: d?.title ?? '', channel: d?.author ?? '' };
  };

  function build(initial: { videoId: string; startMs: number; play: boolean } | null) {
    if (!host) return;
    const my = ++gen; building = true; ytReady = false;
    void loadYouTubeApi().then((YT) => {
      if (my !== gen || !host) return;
      const mountEl = document.createElement('div');
      host.appendChild(mountEl);
      yt = new YT.Player(mountEl, {
        ...(initial ? { videoId: initial.videoId } : {}),
        host: embedHost,
        playerVars: { disablekb: 1, playsinline: 1, rel: 0, modestbranding: 1, origin: window.location.origin, enablejsapi: 1,
          ...(initial ? { autoplay: initial.play ? 1 : 0, start: Math.floor(initial.startMs / 1000) } : {}) },
        events: {
          onReady: () => {
            if (my !== gen || !yt) return;
            ytReady = true; building = false;
            if (wantRate !== 1) yt.setPlaybackRate(wantRate);
            if (want) { const w = want; want = null; load(w); }
            to()?.onReady(info());
          },
          onStateChange: (e: { data: number }) => {
            if (my !== gen) return;
            state = e.data;
            if (isPlayingState()) cuedMs = null;
            if (e.data === YT.PlayerState.PLAYING) blocked = false;
            const t = to();
            t?.onPlaying(e.data === YT.PlayerState.PLAYING);
            if (e.data === YT.PlayerState.ENDED) t?.onEnded();
            const d = Math.round((yt?.getDuration?.() ?? 0) * 1000);
            if (d > 0 && d !== lastDur) { lastDur = d; t?.onInfo?.(info()); }
          },
          onPlaybackRateChange: (e: { data: number }) => { if (my === gen) to()?.onRateChange?.(e.data); },
          onAutoplayBlocked: () => { if (my !== gen) return; blocked = true; to()?.onAutoplayBlocked?.(); },
          onError: (e: { data: number }) => { if (my !== gen) return; error = classifyYouTubeError(e.data); to()?.onError(error.kind, error.message); },
        },
      });
    }, () => {
      if (my !== gen) return;
      building = false; error = { kind: 'network', message: 'The YouTube player could not be loaded — check your connection.' };
      to()?.onError(error.kind, error.message);
    });
  }

  /** The synchronous path: runs inside the click/key handler (while the user's activation is fresh). */
  function load(w: { videoId: string; startMs: number; play: boolean }) {
    if (!yt) return;
    const sameLoaded = videoId === w.videoId && state !== -1 && state !== 5 && !error;
    videoId = w.videoId; target = w.startMs; blocked = false; lastDur = 0;
    if (error) {   // a player that errored (blocked/removed video) is rebuilt rather than trusted to recover
      error = null; try { yt.destroy(); } catch { /* gone */ }
      host?.replaceChildren(); yt = null; state = -1; cuedMs = w.play ? null : w.startMs;
      build(w); return;
    }
    if (sameLoaded) { cuedMs = null; yt.seekTo(w.startMs / 1000, true); if (w.play) yt.playVideo(); else yt.pauseVideo(); return; }
    state = -1;
    if (w.play) { cuedMs = null; yt.loadVideoById({ videoId: w.videoId, startSeconds: w.startMs / 1000 }); }
    else { cuedMs = w.startMs; yt.cueVideoById({ videoId: w.videoId, startSeconds: w.startMs / 1000 }); }
  }

  return {
    mount(h) {
      if (host === h && (yt || building)) return;
      if (host && host !== h) this.destroy();
      host = h;
      build(null);
    },
    audition(vid, startMs, play) {
      if (videoId && vid !== videoId && yt && ytReady) departed.set(videoId, nowMs());
      const w = { videoId: vid, startMs, play };
      if (!yt || !ytReady) { want = w; videoId = vid; target = startMs; cuedMs = startMs; state = -1; blocked = false; if (error?.kind !== 'network') error = null; return; }
      want = null;
      load(w);
    },
    halt() {
      if (want) want.play = false;                  // an audition still waiting for its player becomes a cue
      if (yt && ytReady) { try { yt.pauseVideo(); } catch { /* gone */ } }
    },
    attach(vid, ev) {
      listener = { videoId: vid, ev };
      queueMicrotask(() => {   // after the caller has stored the adapter
        if (listener?.ev !== ev || videoId !== vid) return;
        if (error) { ev.onError(error.kind, error.message); return; }
        if (ytReady && !want) {
          ev.onReady(info());
          if (state === 1) ev.onPlaying(true);
          if (blocked) ev.onAutoplayBlocked?.();
        }
      });
      const mine = () => (videoId === vid && yt && ytReady ? yt : null);
      return {
        kind: 'youtube',
        play: () => {
          const y = mine(); if (!y) return;
          if (state === -1 || state === 5) { blocked = false; cuedMs = null; y.loadVideoById({ videoId: vid, startSeconds: target / 1000 }); }
          else y.playVideo();
        },
        playFrom: (ms) => {
          const y = mine(); if (!y) return;
          target = ms;
          blocked = false;
          cuedMs = null;
          if (state === -1 || state === 5) y.loadVideoById({ videoId: vid, startSeconds: ms / 1000 });
          else { y.seekTo(ms / 1000, true); y.playVideo(); }
        },
        pause: () => mine()?.pauseVideo(),
        seek: (ms) => {
          const y = mine(); if (!y) return;
          target = Math.max(0, ms);
          if (state === -1 || state === 5) { cuedMs = target; y.cueVideoById({ videoId: vid, startSeconds: target / 1000 }); }
          else { cuedMs = null; y.seekTo(target / 1000, true); }
        },
        getTimeMs: () => (videoId === vid ? nowMs() : departed.get(vid) ?? 0),
        getDurationMs: () => (mine() ? Math.round((mine()!.getDuration?.() ?? 0) * 1000) : 0),
        isPlaying: () => videoId === vid && isPlayingState(),
        getState: () => (videoId === vid ? state : -1),
        getLoadedVideoId: () => (mine()?.getVideoData?.()?.video_id ?? ''),
        setRate: (r) => { wantRate = r; mine()?.setPlaybackRate?.(r); },
        getRate: () => mine()?.getPlaybackRate?.() ?? wantRate,
        getRates: () => { const r = mine()?.getAvailablePlaybackRates?.(); return r && r.length ? r : FALLBACK_RATES; },
        destroy: () => { if (listener?.ev === ev) listener = null; },   // detaches this session; the iframe lives on
      };
    },
    currentVideoId: () => videoId,
    destroy() {
      gen++; building = false; ytReady = false;
      try { yt?.destroy(); } catch { /* gone */ }
      host?.replaceChildren();
      yt = null; host = null; videoId = null; want = null; state = -1; cuedMs = null; blocked = false; error = null; listener = null; lastDur = 0;
    },
  };
}

// ------------------------------------------------------------------ simulation (?sim=1)

export interface SimControls {
  durationMs: number;
  /** Make the next player construction fail the way a blocked embed does. */
  failWith?: 'blocked' | 'unavailable' | 'network';
  adapter: PlayerAdapter | null;
}

export function createSimPlayer(host: HTMLElement, startMs: number, durationMs: number, ev: PlayerEvents, failWith?: SimControls['failWith']): PlayerAdapter {
  let t = startMs, rate = 1, playing = false, last = performance.now();
  const rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
  const screen = document.createElement('div');
  screen.className = 'sim-screen';
  screen.setAttribute('data-testid', 'sim-player');
  screen.textContent = 'SIMULATED PLAYER — not YouTube';
  host.appendChild(screen);
  const tick = window.setInterval(() => {
    const now = performance.now();
    if (playing) {
      t += (now - last) * rate;
      if (t >= durationMs) { t = durationMs; playing = false; ev.onPlaying(false); ev.onEnded(); }
    }
    last = now;
    screen.textContent = `SIMULATED PLAYER — not YouTube · ${(t / 1000).toFixed(1)}s · ${rate}×${playing ? ' ▶' : ' ❚❚'}`;
  }, 25);
  const readyTimer = window.setTimeout(() => {
    if (failWith) { ev.onError(failWith, failWith === 'blocked' ? 'The owner of this video does not allow it to be played in an embedded player.' : failWith === 'network' ? 'The YouTube player could not be loaded — check your connection.' : 'This video is private or has been removed.'); return; }
    ev.onReady({ durationMs, rates, title: 'Simulated video', channel: 'Simulation' });
  }, 30);
  const a: PlayerAdapter = {
    kind: 'sim',
    play: () => { last = performance.now(); if (!playing) { playing = true; ev.onPlaying(true); } },
    pause: () => { if (playing) { playing = false; ev.onPlaying(false); } },
    seek: (ms) => { t = Math.min(durationMs, Math.max(0, ms)); },
    getTimeMs: () => Math.round(t),
    getDurationMs: () => durationMs,
    isPlaying: () => playing,
    getState: () => (playing ? 1 : 2),
    setRate: (r) => {
      const now = performance.now();
      if (playing) t = Math.min(durationMs, t + (now - last) * rate);
      last = now;
      rate = r;
    },
    getRate: () => rate,
    getRates: () => rates,
    destroy: () => { clearInterval(tick); clearTimeout(readyTimer); host.replaceChildren(); },
  };
  return a;
}
