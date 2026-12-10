import { routeSearch } from '../../shared/deployment';
import { canonicalVideoId, startFromLink } from '../../shared/practice';

export const practiceNav = (id: string, t?: number | null, edit?: string | null) => {
  const q = new URLSearchParams();
  if (t != null) q.set('t', String(t / 1000));
  if (edit) q.set('edit', edit);
  for (const k of ['sim', 'dur', 'fail']) { const v = new URLSearchParams(routeSearch()).get(k); if (v) q.set(k, v); }
  const qs = q.toString();
  return `#/video/${id}${qs ? `?${qs}` : ''}`;
};

export function videoLinkRoute(link: string) {
  const id = canonicalVideoId(link);
  return id ? practiceNav(id, startFromLink(link)) : null;
}

export function openPastedVideo(event: ClipboardEvent) {
  if (event.defaultPrevented || event.composedPath().some(target => target instanceof HTMLElement &&
    (target.isContentEditable || target.matches('input, textarea, select, [role="textbox"]')))) return;
  const link = event.clipboardData?.getData('text/plain').trim();
  if (!link || !link.includes('/') || /\s/.test(link)) return;
  const route = videoLinkRoute(link);
  if (route) {
    event.preventDefault();
    location.hash = route;
  }
}
