import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { TagInput } from './TagInput';
import type { TagCount } from '../../shared/practiceLibrary';

const VOCAB: TagCount[] = [...Array.from({ length: 12 }, (_, i) => ({ tag: `common ${i}`, count: 50 - i })), { tag: 'rare zebra', count: 1 }, { tag: 'slow', count: 5 }];

function Host({ initial = [], onSpy }: { initial?: string[]; onSpy?: (t: string[]) => void }) {
  const [tags, setTags] = useState(initial);
  return <TagInput label="Video tags" inputLabel="Add a video tag" testId="vt" tags={tags} vocab={VOCAB} onChange={(t) => { setTags(t); onSpy?.(t); }} />;
}
const input = () => screen.getByTestId('vt-input') as HTMLInputElement;
const chips = () => screen.queryAllByTestId('vt-chip').map((c) => c.textContent!.replace('×', ''));
const opts = () => screen.queryAllByTestId('vt-option').map((o) => o.textContent);
const type = (v: string) => { fireEvent.focus(input()); fireEvent.change(input(), { target: { value: v } }); };

describe('TagInput', () => {
  it('filters by the real query across the whole vocabulary, not only the first few', () => {
    render(<Host />);
    type('zeb');
    expect(opts()[0]).toBe('#rare zebra');
  });
  it('exposes combobox/listbox semantics and moves with arrows; Enter picks the highlighted option', () => {
    render(<Host />);
    type('slo');
    expect(input().getAttribute('role')).toBe('combobox');
    expect(input().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(input().getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[0].id);
    expect(screen.getAllByRole('option')[0].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(chips()).toEqual(['#slow']);
    expect(input().value).toBe('');
  });
  it('ArrowUp from nothing wraps to the last option; Escape closes the list first and clears the text second', () => {
    render(<Host />);
    type('common');
    fireEvent.keyDown(input(), { key: 'ArrowUp' });
    const all = screen.getAllByRole('option');
    expect(all[all.length - 1].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(input().value).toBe('common');
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(input().value).toBe('');
  });
  it('Enter with nothing highlighted creates the typed free text — multi-word, case-folded, no duplicates', () => {
    const spy = vi.fn();
    render(<Host onSpy={spy} />);
    type('  Alt   Picking ');
    expect(opts()).toContain('Create tag “alt picking”');
    fireEvent.keyDown(input(), { key: 'Enter' });
    type('ALT picking'); fireEvent.keyDown(input(), { key: 'Enter' });
    type('a, b'); // a comma commits immediately
    expect(chips()).toEqual(['#alt picking', '#a', '#b']);
    expect(spy).toHaveBeenCalledTimes(2);
  });
  it('already applied tags are not suggested again; a chip × removes only that tag', () => {
    render(<Host initial={['slow', 'x']} />);
    type('slo');
    expect(opts().every((o) => !o!.startsWith('#slow'))).toBe(true);
    fireEvent.click(screen.getByLabelText('Remove video tags slow'));
    expect(chips()).toEqual(['#x']);
  });
  it('a pointer/touch press on an option adds it without needing the keyboard', () => {
    render(<Host />);
    type('zeb');
    fireEvent.pointerDown(screen.getAllByRole('option')[0]);
    expect(chips()).toEqual(['#rare zebra']);
  });
  it('typing keys never bubble to page shortcuts (Space, M, [ ])', () => {
    const onWin = vi.fn(); window.addEventListener('keydown', onWin);
    render(<Host />);
    for (const key of [' ', 'm', '[', ']', 'ArrowDown', 'Enter', 'Escape']) fireEvent.keyDown(input(), { key });
    window.removeEventListener('keydown', onWin);
    expect(onWin).not.toHaveBeenCalled();
  });
});
