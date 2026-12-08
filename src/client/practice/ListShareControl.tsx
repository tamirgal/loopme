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
    const preparing = routineLink(list, entries);
    try {
      // Start the clipboard request during the tap, while Safari still has user activation.
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': preparing.then(url => new Blob([url], { type: 'text/plain' })),
        })]);
      } else {
        await navigator.clipboard.writeText(await preparing);
      }
      setStatus('Link copied. Paste it into a message to your student.');
    } catch {
      try {
        setLink(await preparing);
        setManual(true);
        setStatus('Select and copy the practice link.');
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Could not prepare this link.');
      }
    }
  }
  return <div className="routine-share" ref={panel}>
    <button aria-expanded={open} onClick={() => void toggle()}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 15V3m-5 5 5-5 5 5M6 11H4v10h16V11h-2"/></svg>
      Share list
    </button>
    {open && <div className="routine-share-options">
      <span role="status">{status || 'Preparing link…'}</span>
      {manual && <input aria-label="Practice list link" value={link} readOnly onFocus={e => e.target.select()} />}
    </div>}
  </div>;
}
