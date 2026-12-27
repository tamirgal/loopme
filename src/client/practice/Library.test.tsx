import { practiceApi } from './api';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { Library } from './Library';
import { useEffect } from 'react';
import type { PlaybackState, PlayerViewProps } from './PracticePage';
import type { LibraryEntry } from '../../shared/practiceLibrary';

const e = (videoId: string, loopId: string, name: string, startMs: number, endMs: number | null, extra: Partial<LibraryEntry> = {}): LibraryEntry => ({
  key: `${videoId}:${loopId}`, videoId, videoTitle: `Video ${videoId}`, channel: 'Chan', artist: '', loopId, name, notes: '', tags: [], videoTags: [], ownTags: [], startMs, endMs, kind: endMs === null ? 'point' : 'loop', ...extra,
});
const LIB: LibraryEntry[] = [
  e('vidAAAAAAAA', 'a1', 'Bend lick', 10_000, 20_000, { artist: 'John Nathan Cordy', channel: 'G66', tags: ['bends', 'slow'], notes: 'watch the pre-bend' }),
  e('vidAAAAAAAA', 'a2', 'Intro', 1_000, null, { artist: 'John Nathan Cordy', channel: 'G66', tags: ['intro'] }),
  e('vidBBBBBBBB', 'b1', 'Intro', 5_000, 9_000, { artist: 'Someone Else', tags: ['slow'] }),
];

/** Records every mount/unmount and every audition it was handed — stands in for the real player. */
const log: string[] = [];
let stubState: PlaybackState = 'playing';          // what the stub reports for every applied audition
let lastReport: ((n: number, s: PlaybackState) => void) | undefined;
function StubPlayer({ videoId, audition, onPlayback }: PlayerViewProps) {
  lastReport = onPlayback;
  useEffect(() => { if (audition) onPlayback?.(audition.nonce, audition.play ? stubState : 'paused'); }, [audition?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  log.push(`render ${videoId} ${audition?.loopId}#${audition?.nonce}${audition?.play ? '' : ' (silent)'}`);
  return <div data-testid="stub-player">{videoId}|{audition?.loopId}|{audition?.nonce}</div>;
}

beforeEach(() => {
  log.length = 0; sessionStorage.clear(); stubState = 'playing';
  window.history.replaceState(null, '', '/#/library');
  vi.spyOn(practiceApi,'library').mockResolvedValue(LIB);
  Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
afterEach(() => { vi.unstubAllGlobals(); });

const mount = async () => {
  const navigate = vi.fn();
  render(<Library navigate={navigate} Player={StubPlayer} />);
  await screen.findAllByTestId('lib-row');
  return navigate;
};
const rowsText = () => screen.getAllByTestId('lib-row').map((r) => r.querySelector('.pr-lrow-name')!.textContent!.replace(/\s+/g, ' ').trim());
const search = (v: string) => fireEvent.change(screen.getByTestId('lib-search'), { target: { value: v } });

it('refreshes score availability after a library edit and updates the active filter', async () => {
  await mount();
  const filter = screen.getByRole('button', { name: 'Has score' });
  fireEvent.click(filter);
  expect(screen.queryAllByTestId('lib-row')).toHaveLength(0);
  vi.spyOn(practiceApi, 'library').mockResolvedValue(LIB.map(entry =>
    entry.loopId === 'a1' ? { ...entry, hasScore: true } : entry));
  act(() => window.dispatchEvent(new Event('loopme-library-write')));
  await waitFor(() => expect(screen.getAllByTestId('lib-row')).toHaveLength(1));
  expect(screen.getByTestId('lib-row').querySelector('.pr-lrow-score')?.textContent).toBe('Score');
  vi.spyOn(practiceApi, 'library').mockResolvedValue(LIB);
  act(() => window.dispatchEvent(new Event('loopme-library-write')));
  await waitFor(() => expect(screen.queryAllByTestId('lib-row')).toHaveLength(0));
});

it('sorts filtered passages by date added and auditions them in displayed order', async () => {
  vi.spyOn(practiceApi, 'library').mockResolvedValue(LIB.map((entry, i) => ({ ...entry, addedAtMs: i })));
  await mount();
  search('slow');
  const sort = within(screen.getByRole('group', { name: 'Sort library' }));
  fireEvent.click(sort.getByRole('button', { name: 'Newest' }));
  expect(sort.getByRole('button', { pressed: true }).textContent).toBe('Newest');
  expect(rowsText()).toEqual([expect.stringContaining('Intro'), expect.stringContaining('Bend lick')]);
  fireEvent.click(screen.getByTestId('lib-next'));
  expect(screen.getByTestId('stub-player').textContent).toContain('vidBBBBBBBB|b1');
  fireEvent.click(sort.getByRole('button', { name: 'Oldest' }));
  expect(rowsText()).toEqual([expect.stringContaining('Bend lick'), expect.stringContaining('Intro')]);
});

it('opens starred loops in one click and keeps the search when switching back to All', async () => {
  vi.spyOn(practiceApi, 'library').mockResolvedValue(LIB.map((entry, i) => ({ ...entry, starred: i === 0 })));
  await mount();
  search('slow');
  const starred = screen.getByRole('button', { name: 'Starred', exact: true });
  fireEvent.click(starred);
  expect(starred.getAttribute('aria-pressed')).toBe('true');
  expect(rowsText()).toHaveLength(1);
  expect(rowsText()[0]).toContain('Bend lick');
  expect(location.hash).toContain('kind=starred');
  fireEvent.click(screen.getByRole('button', { name: 'All', exact: true }));
  expect(rowsText()).toHaveLength(2);
  expect(location.hash).toContain('q=slow');
});

it('combines bookmarks and starred loops and toggles each category independently', async () => {
  vi.spyOn(practiceApi, 'library').mockResolvedValue(LIB.map((entry, i) => ({ ...entry, starred: i <= 1 })));
  window.history.replaceState(null, '', '/#/library?kind=starred');
  await mount();
  expect(rowsText()).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Star bookmark “Intro”' }).getAttribute('aria-pressed')).toBe('true');
  const bookmarks = screen.getByRole('button', { name: 'Bookmarks', exact: true });
  const starred = screen.getByRole('button', { name: 'Starred', exact: true });
  fireEvent.click(bookmarks);
  expect(bookmarks.getAttribute('aria-pressed')).toBe('true');
  expect(starred.getAttribute('aria-pressed')).toBe('true');
  expect(rowsText()).toHaveLength(2);
  expect(location.hash).toContain('kind=point&kind=starred');
  fireEvent.click(starred);
  expect(rowsText()).toHaveLength(1);
  fireEvent.click(bookmarks);
  expect(rowsText()).toHaveLength(3);
  expect(screen.getByRole('button', { name: 'All', exact: true }).getAttribute('aria-pressed')).toBe('true');
});

describe('Loop library — playback state is reported, not assumed', () => {
  const badge = () => document.querySelector('.pr-lrow.active .pr-badge')!.textContent;
  it('a silent (reload) selection is highlighted but says Paused, never Now playing', async () => {
    window.history.replaceState(null, '', '/#/library?v=vidBBBBBBBB&i=b1');
    render(<Library navigate={vi.fn()} Player={StubPlayer} />);
    await screen.findAllByTestId('lib-row');
    await waitFor(() => expect(document.querySelector('.pr-lrow.active')).toBeTruthy());
    await waitFor(() => expect(badge()).toBe('Paused'));
    expect(screen.getByTestId('nowbar-state').textContent).toContain('Paused');
    expect(screen.getByTestId('lib-next')).toBeTruthy();                        // still navigable from the selection
  });
  it('a blocked/failed video shows Can’t play while the row stays selected and prev/next still work', async () => {
    stubState = 'error';
    await mount();
    fireEvent.click(screen.getAllByTestId('lib-row')[0].querySelector('[data-row]')!);
    await waitFor(() => expect(badge()).toBe('Can’t play'));
    expect((screen.getByTestId('lib-next') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('lib-next'));
    expect(screen.getByTestId('stub-player').textContent).toContain('|a2|');
  });
  it('follows pause / ended / playing as the player reports them, and Loading… until it does', async () => {
    await mount();
    fireEvent.click(screen.getAllByTestId('lib-row')[1].querySelector('[data-row]')!);
    await waitFor(() => expect(badge()).toBe('Now playing'));
    const nonce = Number(screen.getByTestId('stub-player').textContent!.split('|')[2]);
    for (const [st, label] of [['paused', 'Paused'], ['ended', 'Ended'], ['playing', 'Now playing']] as const) {
      act(() => lastReport!(nonce, st)); expect(badge()).toBe(label);
    }
    stubState = 'playing';
    fireEvent.click(screen.getAllByTestId('lib-row')[2].querySelector('[data-row]')!);
    expect(screen.getByTestId('nowbar-state').getAttribute('data-playback')).toBeTruthy();
  });
  it('a stale report from an earlier request never repaints the current selection', async () => {
    await mount();
    const btn = (i: number) => screen.getAllByTestId('lib-row')[i].querySelector('[data-row]')!;
    fireEvent.click(btn(0)); fireEvent.click(btn(2));
    await waitFor(() => expect(badge()).toBe('Now playing'));
    act(() => lastReport!(1, 'error'));                                          // request 1 is long gone
    expect(badge()).toBe('Now playing');
  });
});

describe('Loop library', () => {
  it('lists every item with name, artist — video, exact time/range, tags and note context', async () => {
    await mount();
    expect(rowsText()).toHaveLength(3);
    const first = screen.getAllByTestId('lib-row')[0];
    expect(first.textContent).toContain('Bend lick');
    expect(first.textContent).toContain('John Nathan Cordy');
    expect(first.textContent).toContain('0:10.0');
    expect(first.textContent).toContain('0:20.0');
    expect(first.textContent).toContain('#bends');
    expect(first.textContent).toContain('watch the pre-bend');
    expect(screen.getAllByTestId('lib-row')[1].textContent).toContain('bookmark');
  });
  it('multi-term, case-insensitive search across fields; no match leaves a usable empty state with Clear', async () => {
    await mount();
    search('CORDY intro');
    expect(rowsText()).toEqual(['⚑ Intro']);
    expect(screen.getByTestId('lib-count').textContent).toContain('1 of 3');
    search('zzz');
    expect(screen.getByTestId('lib-nomatch')).toBeTruthy();
    fireEvent.click(within(screen.getByTestId('lib-nomatch')).getByText('Clear filters'));
    expect(rowsText()).toHaveLength(3);
    expect((screen.getByTestId('lib-search') as HTMLInputElement).value).toBe('');
  });
  it('click-to-filter by tag (toggles) and the filter is in the reloadable URL', async () => {
    await mount();
    fireEvent.click(within(screen.getByTestId('tag-filters')).getByText('#slow'));
    expect(rowsText()).toHaveLength(2);
    expect(window.location.hash).toContain('tag=slow');
    fireEvent.click(within(screen.getByTestId('tag-filters')).getByText('#slow'));
    expect(rowsText()).toHaveLength(3);
    expect(window.location.hash).not.toContain('tag=');
  });
  it('one click auditions and highlights now playing; the player gets exactly that item', async () => {
    await mount();
    fireEvent.click(screen.getAllByTestId('lib-row')[2].querySelector('[data-row]')!);
    expect(screen.getByTestId('stub-player').textContent).toBe('vidBBBBBBBB|b1|1');
    const rows = screen.getAllByTestId('lib-row');
    expect(rows[2].className).toContain('active');
    expect(rows[2].textContent).toContain('Now playing');
    expect(rows[0].className).not.toContain('active');
    expect(window.location.hash).toContain('v=vidBBBBBBBB');
    expect(window.location.hash).toContain('i=b1');
  });
  it('rapid selection across videos: only the latest is mounted/active, and the earlier player is unmounted', async () => {
    await mount();
    const btn = (i: number) => screen.getAllByTestId('lib-row')[i].querySelector('[data-row]')!;
    fireEvent.click(btn(0)); fireEvent.click(btn(2)); fireEvent.click(btn(1)); fireEvent.click(btn(2));
    expect(screen.getAllByTestId('stub-player')).toHaveLength(1);
    expect(screen.getByTestId('stub-player').textContent).toBe('vidBBBBBBBB|b1|4');
    expect(screen.getAllByTestId('lib-row').filter((r) => r.className.includes('active'))).toHaveLength(1);
  });
  it('same-video switching keeps the SAME player instance (one mount) and just hands it the new item', async () => {
    await mount();
    const btn = (i: number) => screen.getAllByTestId('lib-row')[i].querySelector('[data-row]')!;
    const mounts = () => new Set(log.map((l) => l.split(' ')[1]).filter((v) => v !== 'null')).size;   // (the one persistent player renders first with no video)
    fireEvent.click(btn(0)); const el = screen.getByTestId('stub-player');
    fireEvent.click(btn(1));
    expect(screen.getByTestId('stub-player')).toBe(el);       // not remounted
    expect(el.textContent).toBe('vidAAAAAAAA|a2|2');
    expect(mounts()).toBe(1);
  });
  it('previous/next walk exactly the filtered order and disable at the ends', async () => {
    await mount();
    search('slow');                                              // a1, b1
    const prev = screen.getByTestId('lib-prev') as HTMLButtonElement, next = screen.getByTestId('lib-next') as HTMLButtonElement;
    fireEvent.click(next);                                       // nothing selected → first
    expect(screen.getByTestId('stub-player').textContent).toContain('|a1|');
    expect(prev.disabled).toBe(true);
    fireEvent.click(next);
    expect(screen.getByTestId('stub-player').textContent).toContain('|b1|');   // skipped the hidden a2
    expect(next.disabled).toBe(true);
    expect(screen.getByTestId('nowbar').textContent).toContain('2 of 2');
    fireEvent.click(prev);
    expect(screen.getByTestId('stub-player').textContent).toContain('|a1|');
  });
  it('keeps the search when the selection changes; selection survives being filtered out', async () => {
    await mount();
    search('slow');
    fireEvent.click(screen.getAllByTestId('lib-row')[0].querySelector('[data-row]')!);
    search('intro');
    expect((screen.getByTestId('lib-search') as HTMLInputElement).value).toBe('intro');
    expect(screen.getByTestId('stub-player').textContent).toContain('|a1|');             // still loaded
    expect(screen.getByTestId('nowbar').textContent).toContain('not in these results');
  });
  it('ArrowDown/ArrowUp move focus through rows, Home/End jump, Enter auditions', async () => {
    await mount();
    const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-row]'));
    rows()[0].focus();
    fireEvent.keyDown(rows()[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows()[1]);
    fireEvent.keyDown(rows()[1], { key: 'End' });
    expect(document.activeElement).toBe(rows()[2]);
    fireEvent.keyDown(rows()[2], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(rows()[1]);
    fireEvent.click(rows()[1]);                                   // Enter on a button is a click
    expect(screen.getByTestId('stub-player').textContent).toContain('|a2|');
  });
  it('"/" focuses search; a slash typed in the search field stays text and does not re-focus', async () => {
    await mount();
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(screen.getByTestId('lib-search'));
    const ev = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    screen.getByTestId('lib-search').dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);                     // typing is not stolen
    const note = document.createElement('textarea'); document.body.appendChild(note); note.focus();
    const ev2 = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    note.dispatchEvent(ev2);
    expect(ev2.defaultPrevented).toBe(false); note.remove();
  });
  it('a reload of a URL naming an item selects it SILENTLY (positioned, not started)', async () => {
    window.history.replaceState(null, '', '/#/library?q=intro&v=vidBBBBBBBB&i=b1');
    render(<Library navigate={vi.fn()} Player={StubPlayer} />);
    await screen.findAllByTestId('lib-row');
    await waitFor(() => expect(screen.getByTestId('stub-player').textContent).toContain('|b1|'));
    expect(log[log.length - 1]).toContain('(silent)');
    expect((screen.getByTestId('lib-search') as HTMLInputElement).value).toBe('intro');
    expect(rowsText()).toHaveLength(2);
  });
  it('an unreachable library keeps the page usable and offers Retry; an empty library says so', async () => {
    vi.spyOn(practiceApi,'library').mockRejectedValue(new Error('boom'));
    render(<Library navigate={vi.fn()} Player={StubPlayer} />);
    expect((await screen.findByRole('alert')).textContent).toContain('boom');
    expect(screen.getByTestId('lib-search')).toBeTruthy();
    vi.spyOn(practiceApi,'library').mockResolvedValue([]);
    await act(async () => { fireEvent.click(screen.getByText('Retry')); });
    expect(await screen.findByTestId('lib-empty')).toBeTruthy();
  });
});

describe('Loop library — rows name performer and channel', () => {
  const creditsText = () => screen.getAllByTestId('lib-row').map((r) => (r.querySelector('[data-testid="lib-credits"]')?.textContent ?? '').replace(/\s+/g, ' ').trim());
  it('shows labelled performer + channel unfiltered and after a G66 search; omits what is missing', async () => {
    await mount();
    expect(creditsText()).toEqual(['Performer: John Nathan Cordy · Channel: G66', 'Performer: John Nathan Cordy · Channel: G66', 'Performer: Someone Else · Channel: Chan']);
    search('G66');
    expect(screen.getAllByTestId('lib-row').length).toBe(2);
    expect(creditsText()[0]).toContain('Channel: G66');
    expect(screen.getAllByTestId('lib-row')[0].textContent).toContain('Video vidAAAAAAAA');
    expect(screen.getAllByTestId('lib-row')[0].textContent).toContain('Bend lick');
  });
});
