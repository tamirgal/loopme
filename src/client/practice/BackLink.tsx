import type { MouseEvent } from 'react';

const field = 'loopmePreviousHash';

// Hash links create a fresh browser entry. Mark it once so reload and browser
// Back/Forward keep its original predecessor, including library filters.
export function markNavigation(previous: string | null) {
  if (Object.hasOwn(history.state ?? {}, field)) return;
  history.replaceState({ ...history.state, [field]: previous }, '');
}

function destination(hash: string) {
  const path = hash.split('?')[0];
  if (path.startsWith('#/practice-video/')) return 'video practice';
  if (path.startsWith('#/assignment/')) return 'shared list';
  if (path === '#/lists') return 'My lists';
  if (path.startsWith('#/lists/')) return 'practice list';
  if (path === '#/library') return 'loop library';
  if (path.startsWith('#/video/')) return 'video';
  if (/^#[sz]\d/.test(path)) return 'shared link';
  if (!path || path === '#/demo') return 'demo';
  return 'home';
}

export function BackLink({ fallback = '#/', root = false }: { fallback?: string; root?: boolean }) {
  const previous = history.state?.[field];
  const hasPrevious = typeof previous === 'string';
  if (root && !hasPrevious) return null;
  const target = hasPrevious ? previous : fallback;
  const label = 'Back to ' + destination(target);
  function back(e: MouseEvent<HTMLAnchorElement>) {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (hasPrevious) { history.back(); return; }
    // A direct link has no prior LoopMe page. Replace it with its parent
    // without adding an entry that would immediately send Back in a circle.
    const oldURL = location.href;
    history.replaceState({ ...history.state, [field]: null }, '', target);
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
  }
  return <a className="loopme-back" href={target || location.pathname + location.search} onClick={back} aria-label={label} title={label}>
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none">
      <path d="m14.5 5.5-6.5 6.5 6.5 6.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </a>;
}
