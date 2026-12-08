import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TimeField } from './TimeField';
import { Timeline } from './Timeline';
import { chapterRanges, rangeOf, fullView, centerView } from '../../shared/practice';

const setup = (onCommit = vi.fn<(t: string) => string | null>(() => null), valueMs: number | null = 10_550) => {
  render(<TimeField label="A" valueMs={valueMs} onCommit={onCommit} />);
  return { input: screen.getByRole('textbox') as HTMLInputElement, onCommit };
};

describe('TimeField', () => {
  it('shows fractional seconds and commits on Enter', () => {
    const { input, onCommit } = setup();
    expect(input.value).toBe('0:10.55');
    fireEvent.focus(input); fireEvent.change(input, { target: { value: '12.25' } }); fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('12.25');
  });
  it('Escape cancels without committing and restores the value', () => {
    const { input, onCommit } = setup();
    fireEvent.focus(input); fireEvent.change(input, { target: { value: '99' } }); fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(input.value).toBe('0:10.55');
  });
  it('a refused value shows its reason and keeps the draft on Enter', () => {
    const { input } = setup(vi.fn(() => 'B must be after A'));
    fireEvent.focus(input); fireEvent.change(input, { target: { value: '1' } }); fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toBe('B must be after A');
    expect(input.value).toBe('1');
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });
  it('blur with a refused value explains, then restores', () => {
    const { input } = setup(vi.fn(() => 'nope'));
    fireEvent.focus(input); fireEvent.change(input, { target: { value: 'zz' } }); fireEvent.blur(input);
    expect(screen.getByRole('alert').textContent).toBe('nope');
    expect(input.value).toBe('0:10.55');
  });
  it('an unchanged blur commits nothing', () => {
    const { input, onCommit } = setup();
    fireEvent.focus(input); fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('Timeline zoom controls', () => {
  const base = { durationMs: 600_000, posMs: 300_000, range: rangeOf(100_000, 110_000), chapters: chapterRanges([], 600_000), activeIdx: -1, onSeek: () => {}, onRange: () => {} };
  it('zoom in asks for a narrower window around the playhead; Full video is disabled when whole', () => {
    const onView = vi.fn();
    render(<Timeline {...base} view={fullView(600_000)} onView={onView} />);
    expect((screen.getByTestId('zoom-full') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('zoom-in'));
    expect(onView).toHaveBeenCalledWith({ startMs: 150_000, endMs: 450_000 });
  });
  it('hides handles outside the window and shows the window label; Full video resets', () => {
    const onView = vi.fn();
    render(<Timeline {...base} view={{ startMs: 200_000, endMs: 260_000 }} onView={onView} />);
    expect(screen.queryByTestId('handle-a')).toBeNull();
    expect(screen.getByTestId('zoom-label').textContent).toBe('Showing 3:20–4:20');
    fireEvent.click(screen.getByTestId('zoom-full'));
    expect(onView).toHaveBeenCalledWith(null);
  });
  it('places a handle by the visible window, not the whole video', () => {
    render(<Timeline {...base} view={{ startMs: 90_000, endMs: 130_000 }} onView={() => {}} />);
    expect((screen.getByTestId('handle-a') as HTMLElement).style.left).toBe('25%');   // 100s in a 90–130s window
  });
});

describe('Show playhead', () => {
  const base = { durationMs: 600_000, range: rangeOf(100_000, 110_000), chapters: chapterRanges([], 600_000), activeIdx: -1, onRange: () => {} };
  it('centers on the playhead, keeps width, never seeks', () => {
    const onView = vi.fn(), onSeek = vi.fn();
    render(<Timeline {...base} posMs={300_000} onSeek={onSeek} view={{ startMs: 10_000, endMs: 70_000 }} onView={onView} />);
    fireEvent.click(screen.getByTestId('show-playhead'));
    expect(onView).toHaveBeenCalledWith({ startMs: 270_000, endMs: 330_000 });
    expect(onSeek).not.toHaveBeenCalled();
  });
  it('uses the position at the instant of the click (moving playhead), from either side', () => {
    const onView = vi.fn();
    const props = { ...base, onSeek: () => {}, view: { startMs: 400_000, endMs: 460_000 }, onView };
    const r = render(<Timeline {...props} posMs={100_000} />);
    r.rerender(<Timeline {...props} posMs={101_500} />);
    fireEvent.click(screen.getByTestId('show-playhead'));
    expect(onView).toHaveBeenLastCalledWith({ startMs: 71_500, endMs: 131_500 });
  });
  it('clamps at both edges; disabled when whole or no duration', () => {
    const v = { startMs: 200_000, endMs: 260_000 };
    expect(centerView(v, 600_000, 5_000)).toEqual({ startMs: 0, endMs: 60_000 });
    expect(centerView(v, 600_000, 599_000)).toEqual({ startMs: 540_000, endMs: 600_000 });
    render(<Timeline {...base} posMs={0} onSeek={() => {}} view={fullView(600_000)} onView={() => {}} />);
    expect((screen.getByTestId('show-playhead') as HTMLButtonElement).disabled).toBe(true);
  });
});
