// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlaybackSpeed } from './PlaybackSpeed';

vi.mock('./useAnchoredDialog', () => ({ useAnchoredDialog: () => undefined }));
beforeEach(() => {
  HTMLDialogElement.prototype.show = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(cleanup);

it('keeps decimal percentage and target BPM synchronized, with presets retained', () => {
  function Harness() {
    const [rate, setSpeed] = useState(1);
    return <PlaybackSpeed rate={rate} rates={[0.25, 0.75, 1, 2]} tempo={{ bpm: 120, variable: false }}
      disabled={false} setSpeed={setSpeed} stepSpeed={() => {}} />;
  }
  render(<Harness />);
  const percent = screen.getByLabelText('Playback speed percentage');
  const bpm = screen.getByLabelText('Estimated current BPM');
  expect(screen.queryByText(/Original/)).toBeNull();
  fireEvent.focus(percent);
  fireEvent.change(percent, { target: { value: '82.5' } });
  fireEvent.blur(percent);
  expect((bpm as HTMLInputElement).value).toBe('99');
  expect(screen.getByText('Original ≈ 120')).toBeTruthy();
  fireEvent.focus(bpm);
  fireEvent.change(bpm, { target: { value: '90' } });
  fireEvent.blur(bpm);
  expect((percent as HTMLInputElement).value).toBe('75');
  fireEvent.click(screen.getByRole('button', { name: 'Speed presets' }));
  fireEvent.click(screen.getByRole('button', { name: '100%' }));
  expect((bpm as HTMLInputElement).value).toBe('120');
  expect(screen.queryByText(/Original/)).toBeNull();
});

it('rounds BPM displays without rounding playback speed or the tempo conversion', () => {
  const setSpeed = vi.fn();
  render(<PlaybackSpeed rate={0.825} rates={[0.25, 0.75, 1, 2]}
    tempo={{ bpm: 119.6, variable: false }} disabled={false}
    setSpeed={setSpeed} stepSpeed={() => {}} />);
  const bpm = screen.getByLabelText('Estimated current BPM') as HTMLInputElement;
  expect(bpm.value).toBe('99');
  expect(screen.getByText('Original ≈ 120')).toBeTruthy();
  expect((screen.getByLabelText('Playback speed percentage') as HTMLInputElement).value).toBe('82.5');
  fireEvent.focus(bpm);
  fireEvent.blur(bpm);
  expect(setSpeed).not.toHaveBeenCalled();
  fireEvent.focus(bpm);
  fireEvent.change(bpm, { target: { value: '90' } });
  fireEvent.blur(bpm);
  expect(setSpeed).toHaveBeenCalledWith(90 / 119.6);
});

it('offers Custom in the preset menu and focuses the percentage field', () => {
  const setSpeed = vi.fn();
  render(<PlaybackSpeed rate={1} rates={[0.25, 0.75, 1, 2]} tempo={{ bpm: 120, variable: false }}
    disabled={false} setSpeed={setSpeed} stepSpeed={() => {}} />);
  const presets = screen.getByRole('button', { name: 'Speed presets' });
  const percent = screen.getByLabelText('Playback speed percentage');
  fireEvent.click(presets);
  fireEvent.click(screen.getByRole('button', { name: 'Custom…' }));
  expect(document.activeElement).toBe(percent);
  expect(presets.getAttribute('aria-expanded')).toBe('false');
  expect(setSpeed).not.toHaveBeenCalled();
  fireEvent.change(percent, { target: { value: '82.5' } });
  fireEvent.blur(percent);
  expect(setSpeed).toHaveBeenCalledWith(0.825);
});
