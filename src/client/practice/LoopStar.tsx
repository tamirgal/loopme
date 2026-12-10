export function LoopStar({ name, kind, starred, toggle }: { name: string; kind: 'bookmark' | 'loop'; starred: boolean; toggle: () => void }) {
  return <button type="button" className="pr-loop-star" aria-pressed={starred}
    aria-label={`Star ${kind} “${name}”`} title={starred ? 'Remove star' : `Star ${kind}`} onClick={toggle}>
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"
      fill={starred ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
      <path d="m12 3 2.8 5.7 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3L3 9.6l6.2-.9Z"/>
    </svg>
  </button>;
}
