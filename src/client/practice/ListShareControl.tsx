import { useEffect, useRef, useState } from 'react';
import { routineLink } from './routineShare';
import type { Routine } from './routines';
import type { LibraryEntry } from '../../shared/practiceLibrary';

export function ListShareControl({ list, entries }: { list: Routine; entries: Map<string, LibraryEntry> }) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState('');
  const [status, setStatus] = useState('');
  const [manual, setManual] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!panel.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false);
        panel.current?.querySelector('button')?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  async function toggle() {
    setOpen(!open);
    if (open) return;
    setLink(''); setStatus(''); setManual(false);
    try { setLink(await routineLink(list, entries)); }
    catch (e) { setStatus(e instanceof Error ? e.message : 'Could not prepare this link.'); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(link); setStatus('Link copied.'); }
    catch { setManual(true); setStatus('Select and copy the link below.'); }
  }
  return <div className="routine-share" ref={panel}>
    <button aria-expanded={open} onClick={() => void toggle()}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 15V3m-5 5 5-5 5 5M6 11H4v10h16V11h-2"/></svg>
      Share list
    </button>
    {open && <div className="routine-share-options">
      <p>Anyone with this link can practice a copy of this list.</p>
      {link && <div className="routine-actions">
        <a href={'https://wa.me/?text=' + encodeURIComponent(list.name + '\n' + link)} target="_blank" rel="noreferrer">Send on WhatsApp</a>
        <button onClick={() => void copy()}>Copy link</button>
      </div>}
      <span role="status">{status || (!link ? 'Preparing link…' : '')}</span>
      {manual && <input aria-label="Practice list link" value={link} readOnly onFocus={e => e.target.select()} />}
    </div>}
  </div>;
}
