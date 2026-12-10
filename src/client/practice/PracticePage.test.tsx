import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PracticePage, countsLabel } from './PracticePage';

const SHELF = [{
  videoId: 'dQw4w9WgXcQ', title: 'Autumn Leaves', channel: 'Chan', thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
  lastPositionMs: 83_000, speed: 0.75, loopCount: 2, pointCount: 1, lastKind: 'point' as const, lastLoopName: 'Solo', noteSnippet: 'watch the bends', lastOpenedAt: 'x',
}];

const LIB = [{ key: 'dQw4w9WgXcQ:l1', videoId: 'dQw4w9WgXcQ', videoTitle: 'Autumn Leaves', channel: 'Chan', artist: '', loopId: 'l1', name: 'Solo', notes: '', tags: ['slow'], startMs: 0, endMs: 3000, kind: 'loop' }];
vi.mock('./api', () => ({ practiceApi: { library: async () => LIB, shelf: async () => SHELF } }));
afterEach(() => { vi.unstubAllGlobals(); });

describe('Practice landing', () => {
  it('rejects a non-YouTube link without navigating', async () => {
    const navigate = vi.fn();
    render(<PracticePage videoId={null} navigate={navigate} />);
    fireEvent.change(screen.getByLabelText('Open a YouTube video'), { target: { value: 'https://vimeo.com/1' } });
    fireEvent.click(screen.getByText('Start practicing'));
    expect(screen.getByRole('alert').textContent).toMatch(/does not look like a YouTube link/);
    expect(navigate).not.toHaveBeenCalled();
  });
  it('canonicalizes a pasted link to /practice/<id>', () => {
    const navigate = vi.fn();
    render(<PracticePage videoId={null} navigate={navigate} />);
    fireEvent.change(screen.getByLabelText('Open a YouTube video'), { target: { value: 'https://youtu.be/dQw4w9WgXcQ?si=zz' } });
    fireEvent.click(screen.getByText('Start practicing'));
    expect(navigate).toHaveBeenCalledWith('#/video/dQw4w9WgXcQ');
  });
  it('shows the Continue practicing shelf with place, speed, last loop and note', async () => {
    render(<PracticePage videoId={null} navigate={() => {}} />);
    const card = (await screen.findByRole('link', { name: 'Resume Autumn Leaves' })).closest('li')!;
    expect(card.textContent).toContain('Resume at 1:23');
    expect(card.textContent).toContain('0.75×');
    expect(card.textContent).toContain('2 loops · 1 bookmark');
    expect(card.textContent).toContain('Last bookmark: Solo');
    expect(card.textContent).toContain('watch the bends');
    await waitFor(() => expect(card.querySelector('img')?.getAttribute('src')).toContain('dQw4w9WgXcQ'));
  });
});

describe('Practice landing — Loop library entry', () => {
  it('has a clearly labelled Loop library section with counts, popular tags and a search that opens the library', async () => {
    const navigate = vi.fn();
    render(<PracticePage videoId={null} navigate={navigate} />);
    const card = await screen.findByTestId('library-card');
    expect(card.textContent).toContain('Loop library');
    await waitFor(() => expect(card.textContent).toContain('1 loop · 1 video'));
    fireEvent.change(screen.getByLabelText('Search saved loops and bookmarks'), { target: { value: 'solo bend' } });
    fireEvent.click(screen.getByTestId('open-library'));
    expect(navigate).toHaveBeenCalledWith('#/library?q=solo+bend');
    fireEvent.click(screen.getByText('#slow'));
    expect(navigate).toHaveBeenLastCalledWith('#/library?tag=slow');
  });
});

describe('countsLabel', () => {
  it('names each kind, drops zeros, and says so when empty', () => {
    expect(countsLabel(1, 0)).toBe('1 loop');
    expect(countsLabel(0, 2)).toBe('2 bookmarks');
    expect(countsLabel(3, 1)).toBe('3 loops · 1 bookmark');
    expect(countsLabel(0, 0)).toBe('nothing saved yet');
  });
});
