import { useState } from 'react';
import { namespace } from '../../shared/deployment';

const key = namespace + 'compact-video';

export function useCompactVideo() {
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem(key) === '1'; }
    catch { return false; }
  });
  function toggle() {
    const next = !compact;
    setCompact(next);
    try { localStorage.setItem(key, next ? '1' : '0'); }
    catch { /* The current view can still change size. */ }
  }
  return { compact, toggle };
}

export function CompactVideoButton({ compact, toggle }: ReturnType<typeof useCompactVideo>) {
  return <button type="button" className="pr-compact-video" aria-label="Compact video" aria-pressed={compact} onClick={toggle}
    title={compact ? 'Restore full-size video' : 'Shrink the video while practicing'}>
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d={compact ? 'M8 14V9h5m-5 0 7 7' : 'M16 9v6h-6m6 0L9 8'} />
    </svg>
  </button>;
}
