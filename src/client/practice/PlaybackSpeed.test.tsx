// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it } from 'vitest';
import { PlaybackSpeed } from './PlaybackSpeed';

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
  fireEvent.change(screen.getByLabelText('Playback speed'), { target: { value: '1' } });
  expect((bpm as HTMLInputElement).value).toBe('120');
  expect(screen.queryByText(/Original/)).toBeNull();
});
