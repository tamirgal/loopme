vi.mock('./api', () => ({ practiceApi: { recordPlayback: async () => {}, open: async () => RECORD, shelf: async () => [], library: async () => LIB, tags: async () => [], patchState: async () => RECORD } }));
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { PracticePage as Page } from './PracticePage';
import { PracticeTools } from './PracticeTools';
function PracticePage(props: React.ComponentProps<typeof Page>) {
  return <><PracticeTools /><Page {...props} /></>;
}
import { Library } from './Library';
import { MetronomeControl } from './Metronome';
import { metronome } from './metronomeEngine';
import { DEFAULT_SETTINGS, METRONOME_KEY } from '../../shared/metronome';
import type { LibraryEntry } from '../../shared/practiceLibrary';
import type { PlayerViewProps } from './PracticePage';

const hoisted = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('./players', async (orig) => ({
  ...(await orig<typeof import('./players')>()),
  createLibraryEngine: () => ({
    mount: () => undefined, attach: () => { throw new Error('unused'); }, currentVideoId: () => null, destroy: () => undefined,
    audition: (v: string, ms: number, play: boolean) => { hoisted.calls.push(`audition ${v}@${ms}${play ? '' : ' silent'}`); },
    halt: () => { hoisted.calls.push('halt'); },
  }),
}));

// ---- a minimal Web Audio double whose clock is real time (so the beat display can be watched)
let contexts = 0; let t0 = 0;
const param = () => ({ value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
const node = () => ({ connect() {}, disconnect() {}, gain: param(), frequency: param(), type: '', start() {}, stop() {}, onended: null });
class FakeAudioContext {
  state = 'running'; destination = node();
  constructor() { contexts++; t0 = performance.now(); }
  get currentTime() { return (performance.now() - t0) / 1000; }
  resume() { return Promise.resolve(); } close() { return Promise.resolve(); }
  createGain() { return node(); } createOscillator() { return node(); } createBiquadFilter() { return node(); }
}

const LIB: LibraryEntry[] = [
  { key: 'vidAAAAAAAA:a1', videoId: 'vidAAAAAAAA', videoTitle: 'A', channel: '', artist: '', loopId: 'a1', name: 'one', notes: '', tags: [], videoTags: [], ownTags: [], startMs: 10_000, endMs: 20_000, kind: 'loop' },
  { key: 'vidBBBBBBBB:b1', videoId: 'vidBBBBBBBB', videoTitle: 'B', channel: '', artist: '', loopId: 'b1', name: 'two', notes: '', tags: [], videoTags: [], ownTags: [], startMs: 5_000, endMs: null, kind: 'point' },
];
const RECORD = {
  videoId: 'vidAAAAAAAA', title: 'A', channel: 'C', durationMs: 240_000, lastPositionMs: 12_000, speed: 1, range: { startMs: 10_000, endMs: 20_000, enabled: true },
  lastLoopId: null, loops: [{ id: 'a1', name: 'one', notes: '', startMs: 10_000, endMs: 20_000, createdAt: 'x', updatedAt: 'x' }], createdAt: 'x', lastOpenedAt: 'x', updatedAt: 'x',
};

beforeEach(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, String(v)); }, removeItem: (k: string) => { mem.delete(k); }, clear: () => mem.clear() });
  vi.stubGlobal('AudioContext', FakeAudioContext); (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  contexts = 0;
  metronome.dispose(); metronome.update({ ...DEFAULT_SETTINGS, trainer: { ...DEFAULT_SETTINGS.trainer } });
  Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  sessionStorage.clear();
});
afterEach(() => { cleanup(); metronome.dispose(); vi.unstubAllGlobals(); });

const openPanel = () => { fireEvent.click(screen.getByTestId('metronome-toggle')); return screen.getByTestId('metronome-panel'); };

describe('metronome control — explicit start only', () => {
  it('opening the panel, tapping tempo and editing settings make no sound and create no audio context', () => {
    render(<MetronomeControl />);
    openPanel();
    fireEvent.click(screen.getByTestId('metronome-tap')); fireEvent.click(screen.getByTestId('metronome-tap'));
    fireEvent.click(screen.getByTestId('metronome-plus'));
    fireEvent.click(screen.getAllByTestId('metronome-beat')[1]);
    expect(metronome.getSnapshot().running).toBe(false); expect(contexts).toBe(0);
    expect(screen.queryByTestId('metronome-stop')).toBeNull();
  });
  it('Start: the bar shows the live BPM and a one-tap Stop; closing the panel keeps ticking; Stop stops', () => {
    render(<MetronomeControl />);
    openPanel(); fireEvent.click(screen.getByTestId('metronome-start'));
    expect(screen.getByTestId('metronome-bpm').textContent).toContain(String(DEFAULT_SETTINGS.bpm));
    fireEvent.click(screen.getByTestId('metronome-close'));
    expect(screen.queryByTestId('metronome-panel')).toBeNull();
    expect(metronome.getSnapshot().running).toBe(true);
    expect(screen.getByTestId('metronome-stop')).toBeTruthy();
    fireEvent.click(screen.getByTestId('metronome-stop'));
    expect(metronome.getSnapshot().running).toBe(false); expect(screen.queryByTestId('metronome-stop')).toBeNull();
  });
  it('the current beat is highlighted distinctly from the accent marker, and follows the audio clock', async () => {
    metronome.update({ bpm: 300 });
    render(<MetronomeControl />); openPanel(); fireEvent.click(screen.getByTestId('metronome-start'));
    await waitFor(() => expect(document.querySelectorAll('[data-testid=metronome-beat][data-current="1"]').length).toBe(1));
    const seen = new Set<string>();
    await waitFor(() => { const i = [...document.querySelectorAll('[data-testid=metronome-beat]')].findIndex((b) => b.getAttribute('data-current') === '1'); seen.add(String(i)); expect(seen.size).toBeGreaterThan(2); });
    const accented = document.querySelector('[data-testid=metronome-beat][data-accent="1"]')!;
    expect(accented.className).toContain('acc'); expect(accented.getAttribute('aria-pressed')).toBe('true');
  });
  it('the trigger shows an inline currentColor metronome glyph whose pendulum alternates sides per beat while running', async () => {
    metronome.update({ bpm: 300 });
    render(<MetronomeControl />);
    const ico = () => document.querySelector('.pr-metro-ico')!;
    expect(ico().querySelector('svg .pr-mi-arm')).not.toBeNull(); expect(ico().querySelector('svg [stroke="currentColor"]')).not.toBeNull();
    expect(ico().getAttribute('data-side')).toBe('rest');
    expect(screen.getByTestId('metronome-toggle').getAttribute('aria-label')).toBe('Metronome. Open settings');
    openPanel(); fireEvent.click(screen.getByTestId('metronome-start'));
    const seen = new Set<string>();
    await waitFor(() => { seen.add(ico().getAttribute('data-side')!); expect(seen.has('l') && seen.has('r')).toBe(true); });
  });
  it('beats per bar and per-beat accents: any, or none, and the pattern is persisted', () => {
    render(<MetronomeControl />); openPanel();
    fireEvent.click(screen.getByTestId('metronome-beats-plus'));      // 5
    expect(screen.getAllByTestId('metronome-beat')).toHaveLength(5);
    fireEvent.click(screen.getAllByTestId('metronome-beat')[0]);       // beat 1 off → no accents at all
    fireEvent.click(screen.getAllByTestId('metronome-beat')[2]);       // beat 3 on
    expect(metronome.getSnapshot().settings.accents).toEqual([false, false, true, false, false]);
    expect(JSON.parse(localStorage.getItem(METRONOME_KEY) as string).accents).toEqual([false, false, true, false, false]);
    fireEvent.click(screen.getAllByTestId('metronome-beat')[2]);
    expect(metronome.getSnapshot().settings.accents.some(Boolean)).toBe(false);
  });
  it('BPM: typed value commits on Enter/blur, bad input is refused, arrows and ± step, tap sets it silently', () => {
    render(<MetronomeControl />); openPanel();
    const input = screen.getByTestId('metronome-bpm-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '133' } }); fireEvent.keyDown(input, { key: 'Enter' });
    expect(metronome.getSnapshot().settings.bpm).toBe(133);
    fireEvent.change(input, { target: { value: '5' } }); expect(screen.getByRole('alert').textContent).toBe('20–300');
    fireEvent.blur(input); expect(metronome.getSnapshot().settings.bpm).toBe(133); expect(input.value).toBe('133');
    fireEvent.keyDown(input, { key: 'ArrowUp', shiftKey: true }); expect(metronome.getSnapshot().settings.bpm).toBe(138);
    fireEvent.click(screen.getByTestId('metronome-minus')); expect(metronome.getSnapshot().settings.bpm).toBe(137);
    expect(contexts).toBe(0);
  });
  it('sets a fresh target each time the speed trainer is enabled', () => {
    metronome.update({ bpm: 100, trainer: { ...DEFAULT_SETTINGS.trainer, enabled: false, target: 180 } });
    render(<MetronomeControl />); openPanel();
    const toggle = screen.getByTestId('metronome-trainer');
    fireEvent.click(toggle);
    const target = screen.getByTestId('trainer-target') as HTMLInputElement;
    expect(target.value).toBe('130');
    fireEvent.change(target, { target: { value: '155' } });
    fireEvent.blur(target);
    fireEvent.click(toggle);
    expect(metronome.getSnapshot().settings.trainer.target).toBe(155);
    fireEvent.click(toggle);
    expect((screen.getByTestId('trainer-target') as HTMLInputElement).value).toBe('130');
  });
  it('speed trainer: fields appear when enabled, validate (positive), persist, and the start tempo stays distinct while running', () => {
    render(<MetronomeControl />); openPanel();
    expect(screen.queryByTestId('trainer-step')).toBeNull();
    fireEvent.click(screen.getByTestId('metronome-trainer'));
    const step = screen.getByTestId('trainer-step') as HTMLInputElement;
    fireEvent.change(step, { target: { value: '0' } }); fireEvent.blur(step);
    expect(metronome.getSnapshot().settings.trainer.step).toBe(DEFAULT_SETTINGS.trainer.step);
    fireEvent.change(step, { target: { value: '8' } }); fireEvent.blur(step);
    fireEvent.change(screen.getByTestId('trainer-bars'), { target: { value: '2' } }); fireEvent.blur(screen.getByTestId('trainer-bars'));
    expect(JSON.parse(localStorage.getItem(METRONOME_KEY) as string).trainer).toMatchObject({ enabled: true, step: 8, everyBars: 2 });
    fireEvent.click(screen.getByTestId('metronome-start'));
    expect(screen.getByTestId('metronome-live').textContent).toContain(`started at ${DEFAULT_SETTINGS.bpm}`);
  });
  it('keys typed in the panel never reach the page shortcuts; Esc closes the panel and returns focus', () => {
    const page = vi.fn(); window.addEventListener('keydown', page);
    render(<MetronomeControl />); const panel = openPanel();
    const range = screen.getByTestId('metronome-volume');
    for (const key of [' ', 'ArrowLeft', '1', 'm']) fireEvent.keyDown(range, { key });
    expect(page).not.toHaveBeenCalled();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(page).not.toHaveBeenCalled(); expect(screen.queryByTestId('metronome-panel')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('metronome-toggle'));
    window.removeEventListener('keydown', page);
  });
  it('a new visit shows the saved settings and is NOT running', () => {
    metronome.update({ bpm: 61, beats: 3 });
    cleanup(); render(<MetronomeControl />);
    expect(metronome.getSnapshot().running).toBe(false);
    openPanel(); expect((screen.getByTestId('metronome-bpm-input') as HTMLInputElement).value).toBe('61');
    expect(screen.getAllByTestId('metronome-beat')).toHaveLength(3);
  });
});

describe('failed audio start (UI)', () => {
  it('a blocked audio device shows an actionable alert, never "running", and does not pause the video', async () => {
    class Blocked extends FakeAudioContext { state = 'suspended'; resume() { return Promise.reject(new Error('blocked')); } }
    (window as unknown as { AudioContext: unknown }).AudioContext = Blocked;
    window.history.replaceState(null, '', '/#/video/vidAAAAAAAA?sim=1');
    render(<PracticePage videoId="vidAAAAAAAA" navigate={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Loading player…')).toBeNull());
    fireEvent.click(screen.getByTestId('play')); await waitFor(() => expect(window.__practicePlayer?.isPlaying()).toBe(true));
    openPanel(); fireEvent.click(screen.getByTestId('metronome-start'));
    await waitFor(() => expect(screen.getByTestId('metronome-error').textContent).toMatch(/Tap Start again/));
    expect(metronome.getSnapshot().running).toBe(false); expect(screen.queryByTestId('metronome-stop')).toBeNull();
    expect(window.__practicePlayer?.isPlaying()).toBe(true);
  });
});

describe('handoff on the player page (simulated player)', () => {
  const mountPlayer = async () => {
    window.history.replaceState(null, '', '/#/video/vidAAAAAAAA?sim=1');
    render(<PracticePage videoId="vidAAAAAAAA" navigate={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText('Loading player…')).toBeNull());   // the sim player is ready
    await waitFor(() => expect(window.__practicePlayer?.getDurationMs()).toBeGreaterThan(0));
  };
  const adapter = () => window.__practicePlayer!;
  it('video → metronome: starting pauses the video where it is, keeps range and selection; opening the panel alone does not', async () => {
    await mountPlayer();
    fireEvent.click(screen.getByTestId('play'));
    await waitFor(() => expect(adapter().isPlaying()).toBe(true));
    openPanel();
    expect(adapter().isPlaying()).toBe(true);                       // panel open / tap tempo: playback unchanged
    fireEvent.click(screen.getByTestId('metronome-tap'));
    expect(adapter().isPlaying()).toBe(true);
    const at = adapter().getTimeMs();
    fireEvent.click(screen.getByTestId('metronome-start'));
    await waitFor(() => expect(adapter().isPlaying()).toBe(false));
    expect(Math.abs(adapter().getTimeMs() - at)).toBeLessThan(500);
    expect(metronome.getSnapshot().running).toBe(true);
    expect((screen.getByTestId('loop-toggle') as HTMLElement).getAttribute('aria-pressed')).toBe('true');   // the A/B loop is still armed
  });
  it('metronome → video: Play button, Space, restart-from-A and a loop recall each stop it', async () => {
    await mountPlayer();
    const run = () => { metronome.start(); expect(metronome.getSnapshot().running).toBe(true); };
    run(); fireEvent.click(screen.getByTestId('play'));
    expect(metronome.getSnapshot().running).toBe(false); expect(metronome.getSnapshot().stoppedBy).toBe('video');
    await waitFor(() => expect(adapter().isPlaying()).toBe(true)); adapter().pause();
    run(); fireEvent.keyDown(window, { key: ' ' });
    expect(metronome.getSnapshot().running).toBe(false); await waitFor(() => expect(adapter().isPlaying()).toBe(true)); adapter().pause();
    run(); fireEvent.click(screen.getByTestId('restart-a'));
    expect(metronome.getSnapshot().running).toBe(false); adapter().pause();
    run(); fireEvent.keyDown(window, { key: '1' });             // recall slot 1
    expect(metronome.getSnapshot().running).toBe(false);
  });
  it('a NATIVE play (the iframe reports playing with no click of ours) stops it too', async () => {
    await mountPlayer();
    metronome.start();
    act(() => { adapter().play(); });                            // what a click inside the YouTube iframe amounts to
    await waitFor(() => expect(metronome.getSnapshot().running).toBe(false));
  });
  it('the metronome survives moving between Practice routes (one engine) and is released when leaving Practice', async () => {
    const { rerender, unmount } = render(<PracticePage videoId={null} navigate={vi.fn()} />);
    fireEvent.click(screen.getByTestId('metronome-toggle')); fireEvent.click(screen.getByTestId('metronome-start'));
    expect(contexts).toBe(1);
    window.history.replaceState(null, '', '/#/video/vidAAAAAAAA?sim=1');
    rerender(<PracticePage videoId="vidAAAAAAAA" navigate={vi.fn()} />);
    expect(metronome.getSnapshot().running).toBe(true); expect(contexts).toBe(1);
    expect(screen.getByTestId('metronome-stop')).toBeTruthy();   // the player header shows it too
    rerender(<PracticePage videoId="library" navigate={vi.fn()} />);
    expect(metronome.getSnapshot().running).toBe(true); expect(contexts).toBe(1);
    unmount();
    expect(metronome.getSnapshot().running).toBe(false);
  });
  it('it is reachable from landing, player and library headers', async () => {
    const a = render(<PracticePage videoId={null} navigate={vi.fn()} />); expect(screen.getByTestId('metronome-toggle')).toBeTruthy(); a.unmount();
    window.history.replaceState(null, '', '/#/video/vidAAAAAAAA?sim=1');
    const b = render(<PracticePage videoId="vidAAAAAAAA" navigate={vi.fn()} />); expect(screen.getByTestId('metronome-toggle')).toBeTruthy(); b.unmount();
    render(<PracticePage videoId="library" navigate={vi.fn()} />); expect(screen.getByTestId('metronome-toggle')).toBeTruthy();
  });
});

describe('handoff in the Loop library (persistent engine, cross-video)', () => {
  const { calls } = hoisted;
  let lastSel: PlayerViewProps['audition'] = null;
  const Stub = ({ audition }: PlayerViewProps) => { lastSel = audition; return <div data-testid="stub-player">{audition?.loopId}|{String(audition?.play)}</div>; };
  const rows = () => screen.getAllByTestId('lib-row').map((r) => r.querySelector('[data-row]')!);
  const open = async () => { calls.length = 0; window.history.replaceState(null, '', '/#/library'); render(<Library navigate={vi.fn()} Player={Stub} />); await screen.findAllByTestId('lib-row'); };

  it('starting while something is loading/playing halts the shared player and cancels the pending play, keeping the selection', async () => {
    await open();
    fireEvent.click(rows()[0]);                                     // video A selected, playing requested
    expect(lastSel?.play).toBe(true);
    act(() => { metronome.start(); });
    expect(calls).toContain('halt');
    await waitFor(() => expect(screen.getByTestId('stub-player').textContent).toBe('a1|false'));   // still selected, no longer asked to play
    expect(rows()[0].getAttribute('aria-current')).toBe('true');
  });
  it('every audition path (row, Next, Prev, Enter) stops it — including a cross-video selection — and a silent deep-link restore does not', async () => {
    await open();
    for (const act1 of [() => fireEvent.click(rows()[1]), () => fireEvent.click(screen.getByTestId('lib-prev')), () => fireEvent.click(screen.getByTestId('lib-next')), () => fireEvent.keyDown(screen.getByTestId('lib-search'), { key: 'Enter' })]) {
      act(() => { metronome.start(); });
      expect(metronome.getSnapshot().running).toBe(true);
      act1();
      expect(metronome.getSnapshot().running).toBe(false);
      expect(calls.at(-1)).toMatch(/^audition vid[AB]{8}@\d+$/);
    }
    cleanup(); calls.length = 0;
    metronome.start();
    window.history.replaceState(null, '', '/#/library?v=vidBBBBBBBB&i=b1');
    render(<Library navigate={vi.fn()} Player={Stub} />);
    await waitFor(() => expect(calls).toContain('audition vidBBBBBBBB@5000 silent'));
    expect(metronome.getSnapshot().running).toBe(true);             // a cue is not playback
  });
  it('the same cross-video tap is ordered: metronome stops BEFORE the engine is told to load', async () => {
    await open();
    const order: string[] = [];
    const off = metronome.subscribe(() => { if (!metronome.getSnapshot().running) order.push('metronome-stopped'); });
    act(() => { metronome.start(); });
    const before = calls.length;
    fireEvent.click(rows()[1]);
    off();
    expect(order[0]).toBe('metronome-stopped');
    expect(calls.slice(before)).toEqual(['audition vidBBBBBBBB@5000']);
  });
});
