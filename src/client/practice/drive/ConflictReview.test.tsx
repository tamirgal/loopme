// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ConflictReview } from './ConflictReview';

it('reviews one of 120 conflicts by identity and preserves full multiline alternatives', async () => {
  const note = 'Practice slowly.\n'.repeat(100);
  const conflicts = Array.from({ length: 120 }, (_, i) => ({
    key: JSON.stringify(['aaaaaaaaaaa', String(i), 'notes']),
    label: 'Exercise ' + i + ' · notes',
    values: [note + i, 'Alternate ' + i],
    versions: ['a', 'b'],
  }));
  const apply = vi.fn().mockResolvedValue(undefined);
  const props = { conflicts, active: true, message: '', returnTo: '#/library', apply };
  const { rerender } = render(<ConflictReview {...props} />);
  const picker = screen.getByRole('combobox') as HTMLSelectElement;
  fireEvent.change(picker, { target: { value: picker.options[99].value } });
  rerender(<ConflictReview {...props} conflicts={conflicts.slice(1)} />);
  expect(screen.getByRole('heading', { name: conflicts[99].label })).toBeTruthy();
  expect(screen.getAllByRole('button', { name: /^Use version/ })).toHaveLength(2);
  expect(document.querySelector('.drive-versions p')?.textContent).toBe(note + 99);
  fireEvent.click(screen.getByRole('button', { name: 'Use version 2' }));
  await waitFor(() => expect(apply).toHaveBeenCalledWith(conflicts[99], 'Alternate 99', false));
});
