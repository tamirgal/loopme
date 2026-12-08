/**
 * Extract the 11-character YouTube video id from the common URL shapes
 * (watch, youtu.be, shorts, embed, live), or null if the input is not a
 * recognizable YouTube video URL.
 */
export function parseYouTubeId(input: string): string | null {
  let url: URL;
  try { url = new URL(input.trim()); } catch { return null; }
  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  const ok = (v: string | null): string | null =>
    v && /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null;

  if (host === 'youtu.be') return ok(url.pathname.slice(1).split('/')[0] || null);
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    if (url.pathname === '/watch') return ok(url.searchParams.get('v'));
    const m = url.pathname.match(/^\/(?:embed|shorts|v|live)\/([^/?#]+)/);
    if (m) return ok(m[1]);
  }
  return null;
}
