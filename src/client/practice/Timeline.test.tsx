import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Timeline } from './Timeline';
import { chapterRanges, rangeOf, EMPTY_RANGE, fullView } from '../../shared/practice';

const base = { durationMs: 100_000, posMs: 0, view: fullView(100_000), onView: () => {}, chapters: chapterRanges([{ title: 'A', startMs: 0 }, { title: 'B', startMs: 50_000 }], 100_000), activeIdx: 0 };

describe('Timeline', () => {
  it('exposes A and B as labelled sliders with their time', () => {
    render(<Timeline {...base} range={rangeOf(10_000, 20_000)} onSeek={() => {}} onRange={() => {}} />);
    expect(screen.getByRole('slider', { name: 'Loop start (A)' }).getAttribute('aria-valuenow')).toBe('10000');
    expect(screen.getByRole('slider', { name: 'Loop end (B)' }).getAttribute('aria-valuetext')).toBe('0:20.0');
  });
  it('nudges a focused handle by 1s (0.1s with Shift) and keeps the loop on', () => {
    const onRange = vi.fn();
    render(<Timeline {...base} range={rangeOf(10_000, 20_000)} onSeek={() => {}} onRange={onRange} />);
    const b = screen.getByRole('slider', { name: 'Loop end (B)' });
    fireEvent.keyDown(b, { key: 'ArrowRight' });
    expect(onRange).toHaveBeenLastCalledWith({ startMs: 10_000, endMs: 21_000, enabled: true });
    fireEvent.keyDown(b, { key: 'ArrowLeft', shiftKey: true });
    expect(onRange).toHaveBeenLastCalledWith({ startMs: 10_000, endMs: 19_900, enabled: true });
  });
  it('dragging a handle past the other swaps them instead of inverting', () => {
    const onRange = vi.fn();
    render(<Timeline {...base} range={rangeOf(10_000, 12_000)} onSeek={() => {}} onRange={onRange} />);
    const a = screen.getByRole('slider', { name: 'Loop start (A)' });
    fireEvent.keyDown(a, { key: 'End' });   // A → the end of the media, past B (12s)
    expect(onRange).toHaveBeenLastCalledWith({ startMs: 12_000, endMs: 100_000, enabled: true });
  });
  it('shows only A when the range is partial, and no handles when empty', () => {
    const { rerender } = render(<Timeline {...base} range={{ startMs: 5000, endMs: null, enabled: false }} onSeek={() => {}} onRange={() => {}} />);
    expect(screen.queryByRole('slider', { name: 'Loop end (B)' })).toBeNull();
    expect(screen.getByRole('slider', { name: 'Loop start (A)' })).toBeTruthy();
    rerender(<Timeline {...base} range={EMPTY_RANGE} onSeek={() => {}} onRange={() => {}} />);
    expect(screen.queryByTestId('handle-a')).toBeNull();
    expect(screen.queryByTestId('handle-b')).toBeNull();
  });
});
