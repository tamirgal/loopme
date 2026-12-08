import { namespace } from './deployment';
/**
 * Practice page themes — the pure layer (no DOM). The browser-local preference is one string; `system` is resolved to
 * a concrete theme from the OS colour scheme at render time and is never written as anything but `system`.
 */
export const THEME_KEY = namespace + ':theme:v1';

export type ThemeId = 'studio' | 'amber' | 'midnight' | 'paper' | 'contrast' | 'sage' | 'riviera' | 'mulberry';
export type ThemePref = ThemeId | 'system';

export interface ThemeOption {
  id: ThemePref;
  label: string;
  /** One-line description, shown under the name. */
  hint: string;
  /** Swatch colours: [background, text, accent]. `system` shows Paper and Midnight side by side. */
  swatch: [string, string, string];
  swatch2?: [string, string, string];
}

export const DEFAULT_THEME: ThemeId = 'studio';

export const THEMES: readonly ThemeOption[] = [
  { id: 'studio', label: 'Studio', hint: 'Warm black, ivory, golden amber', swatch: ['#1d1c1a', '#f9f2e7', '#ffb748'] },
  { id: 'amber', label: 'Amber', hint: 'Warm paper, charcoal player', swatch: ['#f3eee6', '#2b2620', '#f2a93b'] },
  { id: 'midnight', label: 'Midnight', hint: 'Deep navy, soft white, cyan', swatch: ['#0b1220', '#e8eef9', '#22d3ee'] },
  { id: 'paper', label: 'Paper', hint: 'White, near-black, cobalt', swatch: ['#ffffff', '#111827', '#1d4ed8'] },
  { id: 'sage', label: 'Sage', hint: 'Pale linen, eucalyptus, forest green', swatch: ['#f1f3ec', '#24352c', '#92b39c'] },
  { id: 'riviera', label: 'Riviera', hint: 'Chalk white, marine blue, sea glass', swatch: ['#eef3f5', '#203646', '#8ebdc6'] },
  { id: 'mulberry', label: 'Mulberry', hint: 'Deep plum, pearl, dusty rose', swatch: ['#221d25', '#f2e9ee', '#d2a1ae'] },
  { id: 'contrast', label: 'High contrast', hint: 'Black, white, yellow', swatch: ['#000000', '#ffffff', '#ffeb3b'] },
  { id: 'system', label: 'System', hint: 'Paper or Midnight, follows your device', swatch: ['#ffffff', '#111827', '#1d4ed8'], swatch2: ['#0b1220', '#e8eef9', '#22d3ee'] },
];

/** Anything stored that is not a known option falls back to the default (Studio). */
export function parseThemePref(raw: unknown): ThemePref {
  return THEMES.some((t) => t.id === raw) ? (raw as ThemePref) : DEFAULT_THEME;
}

/** The concrete theme to paint. `system` follows the OS: dark → Midnight, otherwise Paper. */
export function resolveTheme(pref: ThemePref, systemDark: boolean): ThemeId {
  return pref === 'system' ? (systemDark ? 'midnight' : 'paper') : pref;
}

export const themeLabel = (pref: ThemePref): string => THEMES.find((t) => t.id === pref)?.label ?? 'Studio';
