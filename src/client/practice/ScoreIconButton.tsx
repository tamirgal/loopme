import type { ReactNode } from 'react';

const icons = {
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.6 2.6 0 1 1 4 2.2c-1 .6-1.5 1.1-1.5 2.7m0 3h.01" /></>,
  previous: <path d="m14.5 5-7 7 7 7" />,
  next: <path d="m9.5 5 7 7-7 7" />,
  undo: <path d="m8 4-5 5 5 5M4 9h10a6 6 0 0 1 0 12" />,
  redo: <path d="m16 4 5 5-5 5m4-5H10a6 6 0 0 0 0 12" />,
  listen: <><path d="M3 10h4l5-4v12l-5-4H3zM16 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12" /></>,
  video: <><rect x="2.5" y="5" width="19" height="14" rx="3" /><path d="m10 9 5 3-5 3z" /></>,
  check: <path d="m4 12 5 5L20 6" />,
  trash: <path d="M4 6h16M9 6V3h6v3M6 7l1 14h10l1-14M10 10v7m4-7v7" />,
  select: <><rect x="3" y="3" width="17" height="17" rx="2" strokeDasharray="3 3" /><path d="m9 12 3 3 6-7" /></>,
  all: <><rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 2" /><path d="M7 8h6m-3 4h7m-10 4h5" /></>,
  clear: <path d="m6 6 12 12M18 6 6 18" />,
  fit: <path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4" />,
  up: <path d="M12 20V4m-6 6 6-6 6 6" />,
  down: <path d="M12 4v16m-6-6 6 6 6-6" />,
  chord: <><path d="M15 16V3" /><ellipse cx="12" cy="17" rx="3" ry="2" /><ellipse cx="12" cy="12" rx="3" ry="2" /><ellipse cx="12" cy="7" rx="3" ry="2" /></>,
  grace: <><path d="M14 17V5q5 2 5 6M8 13l8-5" /><ellipse cx="11.5" cy="17.5" rx="2.5" ry="1.7" /></>,
  phones: <><path d="M4 15v-4a8 8 0 0 1 16 0v4" /><rect x="3" y="12" width="4" height="8" rx="2"/><rect x="17" y="12" width="4" height="8" rx="2"/></>,

  play: <path fill="currentColor" stroke="none" d="M7 3.8v16.4L20 12z" />,
  pause: <path fill="currentColor" stroke="none" d="M6 4h4v16H6zm8 0h4v16h-4z" />,
  loop: <path d="M4 5v14m14-13-10 6 10 6z" />,
  barline: <path d="M4 5h12M4 10h12M4 15h12M4 20h12M10 5v15m10-11v6m-3-3h6" />,
  section: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M8 6v12m8-9-4 3 4 3" /></>,
  last: <><path d="M3 5v5h5m-4.5-1A9 9 0 1 1 4 16" /><path d="m11 8 5 4-5 4z" /></>,
  back: <><path d="M4 3v5h5m-4.8-.5a9 9 0 1 1-1 8" /><path d="m10 11 2-1v6" /></>,
  forward: <><path d="M20 3v5h-5m4.8-.5a9 9 0 1 0 1 8" /><path d="m10 11 2-1v6" /></>,
  score: <><path d="M10 16V5l10-2v11M10 8l10-2" /><ellipse cx="7" cy="17" rx="3" ry="2" /><ellipse cx="17" cy="15" rx="3" ry="2" /></>,
  stop: <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none" />,
} satisfies Record<string, ReactNode>;

export function ScoreIcon({ icon }: { icon: keyof typeof icons }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{icons[icon]}</svg>;
}

export function ScoreIconButton({ icon, label, hint = label, disabled, onClick, primary, pressed, submit }:
  { icon: keyof typeof icons; label: string; hint?: string; disabled?: boolean; onClick?: () => void; primary?: boolean; pressed?: boolean; submit?: boolean }) {
  return <button type={submit ? "submit" : "button"} className="sc-icon-button" aria-pressed={pressed} aria-label={label} title={hint} disabled={disabled} onClick={onClick} data-primary={primary || undefined}>
    <ScoreIcon icon={icon} />
  </button>;
}
