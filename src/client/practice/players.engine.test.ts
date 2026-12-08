import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createLibraryEngine, type PlayerEvents } from './players';

/** A scripted stand-in for the official YT.Player — records the calls the engine makes and lets the test fire its events. */
let calls: string[];
let instances: FakePlayer[];
class FakePlayer {
  events: Record<string, (e?: { data: number }) => void>;
  state = -1; time = 0;
  constructor(_el: unknown, opts: { events: FakePlayer['events']; videoId?: string; playerVars?: Record<string, unknown> }) {
    this.events = opts.events; instances.push(this);
    calls.push(`new${opts.videoId ? `(${opts.videoId} autoplay=${opts.playerVars?.autoplay})` : '(blank)'}`);
  }
  loadVideoById(o: { videoId: string; startSeconds: number }) { calls.push(`load ${o.videoId}@${o.startSeconds}`); }
  cueVideoById(o: { videoId: string; startSeconds: number }) { calls.push(`cue ${o.videoId}@${o.startSeconds}`); }
  seekTo(s: number) { calls.push(`seek ${s}`); }
  playVideo() { calls.push('play'); } pauseVideo() { calls.push('pause'); }
  getCurrentTime() { return this.time; } getDuration() { return 100; } getPlayerState() { return this.state; }
  setPlaybackRate(r: number) { calls.push(`rate ${r}`); } getPlaybackRate() { return 1; } getAvailablePlaybackRates() { return [0.5, 1]; }
  getVideoData() { return { title: 't', author: 'a' }; } destroy() { calls.push('destroy'); } getIframe() { return document.createElement('iframe'); }
  fire(name: string, data?: number) { if (data !== undefined) this.state = data; this.events[name]?.({ data: data ?? 0 }); }
}
const evs = (): PlayerEvents & { log: string[] } => {
  const log: string[] = [];
  return { log, onReady: () => log.push('ready'), onPlaying: (p) => log.push(`playing:${p}`), onEnded: () => log.push('ended'),
    onError: (k) => log.push(`error:${k}`), onAutoplayBlocked: () => log.push('blocked'), onInfo: () => log.push('info') };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  calls = []; instances = [];
  (window as unknown as { YT: unknown }).YT = { Player: FakePlayer, PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0, BUFFERING: 3 } };
});
const warm = async () => {   // library opens: a BLANK iframe, no autoplay, nothing selected
  const eng = createLibraryEngine(); eng.mount(document.createElement('div')); await tick();
  instances[0].fire('onReady'); return eng;
};

describe('library engine — one persistent iframe, loadVideoById on selection', () => {
  it('opening the library creates a blank iframe and plays nothing', async () => {
    await warm();
    expect(calls).toEqual(['new(blank)']);
  });
  it('the FIRST selection issues loadVideoById at once (no cue + late play) on the already-ready iframe', async () => {
    const eng = await warm();
    eng.audition('vidAAAAAAAA', 12_500, true);
    expect(calls).toEqual(['new(blank)', 'load vidAAAAAAAA@12.5']);
    expect(instances).toHaveLength(1);
  });
  it('a cross-video selection reuses the same iframe: load, never a rebuild, never mute', async () => {
    const eng = await warm();
    eng.audition('vidAAAAAAAA', 1_000, true); instances[0].fire('onStateChange', 1);
    eng.audition('vidBBBBBBBB', 5_000, true);
    expect(calls.filter((c) => c.startsWith('new'))).toEqual(['new(blank)']);
    expect(calls.at(-1)).toBe('load vidBBBBBBBB@5');
    expect(calls.join()).not.toMatch(/mute/i);
  });
  it('same-video audition seeks and plays on the loaded player', async () => {
    const eng = await warm();
    eng.audition('vidAAAAAAAA', 1_000, true); instances[0].fire('onStateChange', 1);
    calls.length = 0; eng.audition('vidAAAAAAAA', 9_000, true);
    expect(calls).toEqual(['seek 9', 'play']);
  });
  it('latest wins when the player is not ready yet — only the newest request is applied, once, on ready', async () => {
    const eng = createLibraryEngine(); eng.mount(document.createElement('div')); await tick();
    eng.audition('vidAAAAAAAA', 1_000, true); eng.audition('vidBBBBBBBB', 2_000, true); eng.audition('vidCCCCCCCC', 3_000, false);
    expect(calls).toEqual(['new(blank)']);
    instances[0].fire('onReady');
    expect(calls).toEqual(['new(blank)', 'cue vidCCCCCCCC@3']);   // a silent request (deep link) cues, never plays
  });
  it('a silent (deep-link/reload) selection cues; it never loads-and-plays', async () => {
    const eng = await warm(); eng.audition('vidAAAAAAAA', 7_000, false);
    expect(calls.at(-1)).toBe('cue vidAAAAAAAA@7'); expect(calls.join()).not.toMatch(/load|play/);
  });
  it('autoplay blocked is reported as blocked — never as playing — and replayed to a session that attaches late', async () => {
    const eng = await warm(); eng.audition('vidAAAAAAAA', 1_000, true);
    instances[0].fire('onAutoplayBlocked');
    const ev = evs(); eng.attach('vidAAAAAAAA', ev); await tick();
    expect(ev.log).toEqual(['ready', 'blocked']);
    expect(ev.log).not.toContain('playing:true');
  });
  it('a direct Play after a block restarts at the selected time (the video never started)', async () => {
    const eng = await warm(); eng.audition('vidAAAAAAAA', 42_000, true);
    instances[0].state = 5;   // blocked load leaves it cued / unstarted
    const a = eng.attach('vidAAAAAAAA', evs()); calls.length = 0;
    a.play();
    expect(calls).toEqual(['load vidAAAAAAAA@42']);
  });
  it('playing events clear the block and reach only the session of the CURRENT video', async () => {
    const eng = await warm(); eng.audition('vidAAAAAAAA', 1_000, true);
    const evA = evs(); eng.attach('vidAAAAAAAA', evA); await tick();
    eng.audition('vidBBBBBBBB', 2_000, true);
    const evB = evs(); eng.attach('vidBBBBBBBB', evB); await tick();
    instances[0].fire('onStateChange', 1);
    expect(evB.log).toContain('playing:true');
    expect(evA.log).not.toContain('playing:true');
  });
  it('an adapter for a video the engine has left is inert and reports where it left off (per-video persistence)', async () => {
    const eng = await warm(); eng.audition('vidAAAAAAAA', 1_000, true);
    const a = eng.attach('vidAAAAAAAA', evs()); instances[0].state = 1; instances[0].time = 33.4;
    eng.audition('vidBBBBBBBB', 5_000, true); calls.length = 0;
    a.play(); a.seek(9_999); a.pause();
    expect(calls).toEqual([]);
    expect(a.getTimeMs()).toBe(33_400);
    expect(a.isPlaying()).toBe(false);
  });
  it('blocked/unavailable errors stay distinct and the next selection rebuilds the errored player', async () => {
    const eng = await warm(); eng.audition('vidAAAAAAAA', 1_000, true);
    const ev = evs(); eng.attach('vidAAAAAAAA', ev); await tick();
    instances[0].fire('onError', 150); instances[0].fire('onError', 100);
    expect(ev.log.filter((l) => l.startsWith('error'))).toEqual(['error:blocked', 'error:unavailable']);
    eng.audition('vidBBBBBBBB', 2_000, true); await tick();
    expect(calls).toContain('destroy'); expect(calls.at(-1)).toBe('new(vidBBBBBBBB autoplay=1)');
  });
  it('destroy tears the iframe down and a re-mount (StrictMode) builds a fresh blank one', async () => {
    const eng = await warm(); const host = document.createElement('div');
    eng.destroy(); eng.mount(host); await tick();
    expect(calls.filter((c) => c === 'new(blank)')).toHaveLength(2);
  });
  it('mount is idempotent for the same host', async () => {
    const eng = createLibraryEngine(); const h = document.createElement('div');
    eng.mount(h); eng.mount(h); await tick();
    expect(instances).toHaveLength(1);
  });
});
void vi;
