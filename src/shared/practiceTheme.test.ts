import { describe, it, expect } from 'vitest';
import { DEFAULT_THEME, THEMES, parseThemePref, resolveTheme } from './practiceTheme';

describe('practice themes', () => {
  it('offers the named options and defaults to Studio', () => {
    expect(THEMES.map((t) => t.label)).toEqual(['Studio', 'Amber', 'Midnight', 'Paper', 'Sage', 'Riviera', 'Mulberry', 'High contrast', 'System']);
    expect(DEFAULT_THEME).toBe('studio');
  });
  it('parses stored values, falling back to Studio for anything unknown', () => {
    for (const t of THEMES) expect(parseThemePref(t.id)).toBe(t.id);
    for (const bad of [null, undefined, '', 'neon', 42]) expect(parseThemePref(bad)).toBe('studio');
  });
  it('resolves System to Midnight when the OS is dark and Paper otherwise; others are unchanged', () => {
    expect(resolveTheme('system', true)).toBe('midnight');
    expect(resolveTheme('system', false)).toBe('paper');
    expect(resolveTheme('contrast', true)).toBe('contrast');
    expect(resolveTheme('amber', true)).toBe('amber');
  });
});
