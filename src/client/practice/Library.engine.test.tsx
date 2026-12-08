import { practiceApi } from './api';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Library } from './Library';
import type { PlayerViewProps } from './PracticePage';
import type { LibraryEntry } from '../../shared/practiceLibrary';

const auditions: string[] = [];
let ctxAtClick = '';
vi.mock('./players', async (orig) => ({
  ...(await orig<typeof import('./players')>()),
  createLibraryEngine: () => ({
    mount: () => undefined, attach: () => { throw new Error('unused'); }, currentVideoId: () => null, destroy: () => undefined,
    audition: (v: string, ms: number, play: boolean) => { auditions.push(`${v}@${ms}${play ? '' : ' silent'}`); ctxAtClick = String(document.querySelector('[data-testid=stub-player]')?.textContent); },
  }),
}));

const e = (v: string, i: string, s: number, end: number | null): LibraryEntry => ({ key: `${v}:${i}`, videoId: v, videoTitle: v, channel: '', artist: '', loopId: i, name: `n-${i}`, notes: '', tags: [], videoTags: [], ownTags: [], startMs: s, endMs: end, kind: end === null ? 'point' : 'loop' });
const LIB = [e('vidAAAAAAAA', 'a1', 10_000, 20_000), e('vidBBBBBBBB', 'b1', 5_000, null), e('vidCCCCCCCC', 'c1', 7_000, 9_000)];
const seenVideos: (string | null)[] = [];
function Stub({ videoId }: PlayerViewProps) { seenVideos.push(videoId); return <div data-testid="stub-player">{videoId}</div>; }

beforeEach(() => {
  auditions.length = 0; seenVideos.length = 0; sessionStorage.clear();
  window.history.replaceState(null, '', '/#/library');
  vi.spyOn(practiceApi,'library').mockResolvedValue(LIB);
  Element.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
});
const btn = (i: number) => screen.getAllByTestId('lib-row')[i].querySelector('[data-row]')!;
const open = async () => { render(<Library navigate={vi.fn()} Player={Stub} />); await screen.findAllByTestId('lib-row'); };

describe('Loop library → persistent engine', () => {
  it('a click audits the engine synchronously in the handler — before React has rendered the selection', async () => {
    await open();
    fireEvent.click(btn(2));
    expect(auditions).toEqual(['vidCCCCCCCC@7000']);
    expect(ctxAtClick).toBe('');   // the player view had not even been handed the new video when the iframe was told to load
  });
  it('Enter in the search box, Next and Previous all go through the same one-step path (latest wins, in order)', async () => {
    await open();
    fireEvent.click(btn(0)); fireEvent.click(screen.getByTestId('lib-next')); fireEvent.click(screen.getByTestId('lib-next'));
    fireEvent.click(screen.getByTestId('lib-prev'));
    fireEvent.keyDown(screen.getByTestId('lib-search'), { key: 'Enter' });
    expect(auditions).toEqual(['vidAAAAAAAA@10000', 'vidBBBBBBBB@5000', 'vidCCCCCCCC@7000', 'vidBBBBBBBB@5000', 'vidAAAAAAAA@10000']);
  });
  it('the player view is mounted once and never keyed per video (that is what keeps one iframe)', async () => {
    await open();
    const el0 = screen.getByTestId('stub-player');
    fireEvent.click(btn(0)); fireEvent.click(btn(1)); fireEvent.click(btn(2));
    expect(screen.getByTestId('stub-player')).toBe(el0);
    expect(seenVideos.at(0)).toBeNull(); expect(seenVideos.at(-1)).toBe('vidCCCCCCCC');
  });
  it('page open plays nothing: no audition without a click; a deep link is a SILENT audition (cue only)', async () => {
    await open();
    expect(auditions).toEqual([]);
    window.history.replaceState(null, '', '/#/library?v=vidBBBBBBBB&i=b1');
    render(<Library navigate={vi.fn()} Player={Stub} />);
    await vi.waitFor(() => expect(auditions).toEqual(['vidBBBBBBBB@5000 silent']));
  });
});
