import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DEFAULT_THEME, THEMES, THEME_KEY, parseThemePref, resolveTheme, themeLabel, type ThemePref } from '../../shared/practiceTheme';

/**
 * One browser-local theme preference shared by every Practice route. It lives in a tiny external store (not in a
 * page's state) so switching it re-styles the page in place: nothing remounts, so playback, search text and editors
 * are untouched. Other tabs follow through the `storage` event; `system` follows the OS live through matchMedia.
 */
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

let memory: ThemePref | null = null;   // only used when localStorage is unavailable (private mode)
const readPref = (): ThemePref => { try { const raw = window.localStorage.getItem(THEME_KEY); return raw === null && memory ? memory : parseThemePref(raw); } catch { return memory ?? DEFAULT_THEME; } };
const dark = () => (typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null);

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => { if (e.key === THEME_KEY || e.key === null) cb(); };
  const mq = dark();
  window.addEventListener('storage', onStorage);
  mq?.addEventListener?.('change', cb);
  return () => { listeners.delete(cb); window.removeEventListener('storage', onStorage); mq?.removeEventListener?.('change', cb); };
}

export function setThemePref(pref: ThemePref) {
  memory = null;
  try { window.localStorage.setItem(THEME_KEY, pref); } catch { memory = pref; /* private mode: the choice still applies until reload */ }
  notify();
}
export function usePracticeTheme() {
  const stored = useSyncExternalStore(subscribe, readPref, () => DEFAULT_THEME);
  const systemDark = useSyncExternalStore(subscribe, () => !!dark()?.matches, () => false);
  return { pref: stored, theme: resolveTheme(stored, systemDark) };
}

/** Attributes for every `.pr` root: the tokens are keyed on `data-theme`. */
export function useThemeAttrs() {
  const { pref, theme } = usePracticeTheme();
  return { 'data-theme': theme, 'data-theme-pref': pref } as const;
}

/**
 * Called once by PracticePage: marks <html> while a Practice route is mounted, so the canvas and <body> (outside `.pr`)
 * take the theme too.
 */
export function useThemeRoot() {
  const { theme } = usePracticeTheme();
  useLayoutEffect(() => { document.documentElement.setAttribute('data-practice-theme', theme); }, [theme]);
  useLayoutEffect(() => () => { document.documentElement.removeAttribute('data-practice-theme'); }, []);
}

function Swatch({ c }: { c: [string, string, string] }) {
  return (
    <span className="pr-sw" aria-hidden="true" style={{ background: c[0], borderColor: c[1] }}>
      <i style={{ background: c[1] }} /><i style={{ background: c[2] }} />
    </span>
  );
}

/** Labelled top-bar control: a button that opens a radio group of named options with swatches. Roving arrows, Esc, outside-click. */
export function ThemePicker() {
  const { pref } = usePracticeTheme();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const close = (refocus: boolean) => { setOpen(false); if (refocus) trigger.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    items.current[Math.max(0, THEMES.findIndex((t) => t.id === pref))]?.focus();
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKey = (e: React.KeyboardEvent, i: number) => {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (step || e.key === 'Escape' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault(); e.stopPropagation();   // the page's own keys (skim, clear range) must not hear these
      if (e.key === 'Escape') return close(true);
      const to = e.key === 'Home' ? 0 : e.key === 'End' ? THEMES.length - 1 : (i + step + THEMES.length) % THEMES.length;
      items.current[to]?.focus();
    }
  };

  return (
    <div className="pr-theme" ref={root} data-testid="theme-picker">
      <button ref={trigger} type="button" className="pr-theme-btn" aria-label={'Theme: ' + themeLabel(pref)} aria-haspopup="true" aria-expanded={open} aria-controls="pr-theme-list"
        onClick={() => setOpen((o) => !o)} onKeyDown={(e) => { if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); } }}>
        <span aria-hidden="true">◐</span><span>Theme<span className="pr-theme-cur">: {themeLabel(pref)}</span></span>
      </button>
      {open && (
        <div id="pr-theme-list" className="pr-theme-pop" role="radiogroup" aria-label="Theme">
          {THEMES.map((t, i) => (
            <button key={t.id} type="button" role="radio" aria-checked={pref === t.id} ref={(el) => { items.current[i] = el; }} tabIndex={pref === t.id ? 0 : -1}
              className={`pr-theme-opt${pref === t.id ? ' on' : ''}`} data-theme-option={t.id}
              onClick={() => { setThemePref(t.id); close(true); }} onKeyDown={(e) => onKey(e, i)}>
              <Swatch c={t.swatch} />{t.swatch2 && <Swatch c={t.swatch2} />}
              <span className="pr-theme-txt"><b>{t.label}</b><small>{t.hint}</small></span>
              <span className="pr-theme-tick" aria-hidden="true">{pref === t.id ? '✓' : ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
