// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ConflictReview } from './ConflictReview';

it('stages a filtered batch, preserves overrides and exclusions, and applies only reviewed versions', async () => {
  const conflicts = Array.from({ length: 120 }, (_, i) => ({
    key: JSON.stringify(['video', String(i), 'notes']),
    label: 'Exercise ' + i + ' · notes',
    values: ['Local ' + i, 'Alternate ' + i],
    displayed: 'Local ' + i,
    versions: ['a', 'b'],
  }));
  const apply = vi.fn().mockResolvedValue(undefined);
  const props = { conflicts, active: true, message: '', returnTo: '#/library', apply };
  const { rerender } = render(<ConflictReview {...props} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Exercise 1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Set for 31 changes' }));
  fireEvent.click(screen.getByRole('button', { name: /^Exercise 1 notes / }));
  fireEvent.click(screen.getByRole('button', { name: 'Use other version', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: /^Exercise 10 notes / }));
  fireEvent.click(screen.getByRole('button', { name: 'Decide later', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Set for 29 changes' }));
  rerender(
    <ConflictReview
      {...props}
      conflicts={conflicts.map((c, i) => (i === 11 ? { ...c, versions: ['a', 'c'] } : c))}
    />,
  );
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Preview decisions (29)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply 29 decisions' }));
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  const choices = apply.mock.calls[0][0];
  expect(choices).toHaveLength(29);
  expect(choices[0].choice).toBe('Alternate 1');
  expect(choices.slice(1).every((d: { choice: string }) => d.choice.startsWith('Local'))).toBe(
    true,
  );
});
