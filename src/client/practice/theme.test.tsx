vi.mock('./api', () => ({ practiceApi: { library: async () => [], shelf: async () => [] } }));
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { PracticePage as Page } from './PracticePage';
import { PracticeTools } from './PracticeTools';
function PracticePage(props: React.ComponentProps<typeof Page>) {
  return <><PracticeTools /><Page {...props} /></>;
}
import { THEME_KEY } from '../../shared/practiceTheme';

let dark = false; const mqls = new Set<() => void>();
beforeEach(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, String(v)); }, removeItem: (k: string) => { mem.delete(k); }, clear: () => mem.clear() });
  dark = false; mqls.clear();
  vi.stubGlobal('matchMedia', (q: string) => ({ get matches() { return dark && q.includes('dark'); }, media: q, addEventListener: (_: string, cb: () => void) => mqls.add(cb), removeEventListener: (_: string, cb: () => void) => mqls.delete(cb) }));

});
afterEach(() => { vi.unstubAllGlobals(); });
const root = () => document.querySelector('main.pr') as HTMLElement;
const pick = (name: string) => { fireEvent.click(screen.getByRole('button', { name: /^Theme/ })); fireEvent.click(screen.getByRole('radio', { name: new RegExp(`^${name}`) })); };

describe('Practice theme picker', () => {
  it('defaults to Studio, labels the control, and lists nine named options', () => {
    render(<PracticePage videoId={null} navigate={() => {}} />);
    expect(root().dataset.theme).toBe('studio');
    expect(document.documentElement.dataset.practiceTheme).toBe('studio');
    fireEvent.click(screen.getByRole('button', { name: /^Theme/ }));
    const opts = screen.getAllByRole('radio');
    expect(opts).toHaveLength(9);
    expect(screen.getByRole('radio', { name: /^Studio/ }).getAttribute('aria-checked')).toBe('true');
  });
  it('applies immediately, persists, and keeps typed search text (no remount)', () => {
    render(<PracticePage videoId={null} navigate={() => {}} />);
    const q = screen.getByLabelText('Search saved loops and bookmarks') as HTMLInputElement;
    fireEvent.change(q, { target: { value: 'dorian' } });
    pick('Midnight');
    expect(root().dataset.theme).toBe('midnight');
    expect(document.documentElement.dataset.practiceTheme).toBe('midnight');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('midnight');
    expect(screen.getByLabelText('Search saved loops and bookmarks')).toBe(q);
    expect(q.value).toBe('dorian');
  });
  it('restores a stored choice and falls back to Studio for junk', () => {
    window.localStorage.setItem(THEME_KEY, 'paper');
    const { unmount } = render(<PracticePage videoId={null} navigate={() => {}} />);
    expect(root().dataset.theme).toBe('paper'); unmount();
    window.localStorage.setItem(THEME_KEY, 'bogus');
    render(<PracticePage videoId={null} navigate={() => {}} />);
    expect(root().dataset.theme).toBe('studio');
  });
  it('System follows the OS live', () => {
    render(<PracticePage videoId={null} navigate={() => {}} />);
    pick('System');
    expect(root().dataset.theme).toBe('paper'); expect(root().dataset.themePref).toBe('system');
    act(() => { dark = true; mqls.forEach((f) => f()); });
    expect(root().dataset.theme).toBe('midnight');
    act(() => { dark = false; mqls.forEach((f) => f()); });
    expect(root().dataset.theme).toBe('paper');
  });
  it('follows a change made in another tab', () => {
    render(<PracticePage videoId={null} navigate={() => {}} />);
    act(() => { window.localStorage.setItem(THEME_KEY, 'contrast'); window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY })); });
    expect(root().dataset.theme).toBe('contrast');
  });
  it('is keyboard usable: Escape closes and refocuses the button; arrows move between options', () => {
    render(<PracticePage videoId={null} navigate={() => {}} />);
    const btn = screen.getByRole('button', { name: /^Theme/ });
    fireEvent.click(btn);
    const studio = screen.getByRole('radio', { name: /^Studio/ });
    expect(document.activeElement).toBe(studio);
    fireEvent.keyDown(studio, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /^Amber/ }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });
  it('clears the <html> marker when Practice unmounts, so nothing leaks to other pages', () => {
    const { unmount } = render(<PracticePage videoId={null} navigate={() => {}} />);
    expect(document.documentElement.hasAttribute('data-practice-theme')).toBe(true);
    unmount();
    expect(document.documentElement.hasAttribute('data-practice-theme')).toBe(false);
  });
  it('landing no longer carries the old boilerplate paragraph and has distinct labelled search areas', async () => {
    render(<PracticePage videoId={null} navigate={() => {}} />);
    expect(document.body.textContent).not.toContain('Streams through YouTube');
    expect(screen.getByLabelText('Open a YouTube video').getAttribute('placeholder')).toMatch(/YouTube URL/);
    expect(screen.getByRole('heading', { name: /Loop library/ })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('library-counts').textContent).toMatch(/Nothing saved yet/));
  });
});
