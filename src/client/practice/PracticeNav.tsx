import { useLayoutEffect, useRef, useState } from 'react';
import { OpenVideoForm } from './OpenVideoForm';

/** Stable destinations across LoopMe. A player can supply its contextual return to the library. */
export function PracticeNav({ libraryHref = '#/library' }: { libraryHref?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  const path = location.hash.split('?')[0];
  const links = [
    { name: 'Home', href: '#/', active: path === '#/', icon: 'm3 10 9-7 9 7M5 9v12h5v-7h4v7h5V9' },
    { name: 'Loop library', href: libraryHref, active: path === '#/library', icon: 'M3 4h4v16H3zM10 4h4v16h-4zM16 5l4-1 3 15-4 1z' },
    { name: 'My lists', href: '#/lists', active: path === '#/lists' || path.startsWith('#/lists/'), icon: 'M3 5h17M3 11h10M3 17h7m6-5 6 4-6 4z' },
  ];
  return <nav className="practice-nav" aria-label="Practice navigation">
    {links.map(({ name, href, active, icon }) => <a key={name} href={href}
      aria-current={active ? (href.split('?')[0] === path ? 'page' : 'location') : undefined}
      data-testid={name === 'Loop library' ? 'to-library' : undefined}>
      <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={icon}/></svg>
      {name}
    </a>)}
    <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14M5 12h14"/></svg>
      New video
    </button>
    <dialog ref={dialog} className="pr-new-video" aria-label="New video" onClose={() => setOpen(false)}>
      {open && <OpenVideoForm cancel={() => dialog.current?.close()} navigate={route => { dialog.current?.close(); location.hash = route; }} />}
    </dialog>
  </nav>;
}
