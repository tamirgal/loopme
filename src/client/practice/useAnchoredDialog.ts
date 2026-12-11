import { useLayoutEffect, type RefObject } from 'react';

export function useAnchoredDialog(panel: RefObject<HTMLDialogElement>, anchor: HTMLButtonElement | null) {
  useLayoutEffect(() => {
    const dropdown = panel.current;
    if (!anchor || !dropdown) return;
    function position() {
      if (!dropdown || !anchor) return;
      const rect = anchor.getBoundingClientRect();
      if (!anchor.isConnected || rect.bottom <= 0 || rect.top >= window.innerHeight) {
        dropdown.close();
        return;
      }
      const below = window.innerHeight - rect.bottom - 14;
      const above = rect.top - 14;
      const flip = below < dropdown.scrollHeight + 2 && above > below;
      dropdown.style.maxHeight = Math.max(0, flip ? above : below) + 'px';
      dropdown.style.top = flip ? 'auto' : rect.bottom + 6 + 'px';
      dropdown.style.bottom = flip ? window.innerHeight - rect.top + 6 + 'px' : 'auto';
      dropdown.style.left =
        Math.max(
          8,
          Math.min(
            rect.right - dropdown.offsetWidth,
            document.documentElement.clientWidth - dropdown.offsetWidth - 8,
          ),
        ) + 'px';
    }
    function dismiss(event: Event) {
      const target = event.target;
      if (target instanceof Node && !dropdown?.contains(target) && !anchor?.contains(target))
        dropdown?.close();
    }
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    });
    observer.observe(anchor);
    observer.observe(dropdown);
    position();
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    window.addEventListener('hashchange', closePanel);
    function closePanel() {
      dropdown?.close();
    }
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('hashchange', closePanel);
    };
  }, [anchor, panel]);
}
