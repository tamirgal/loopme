/**
 * The global Loop library: every saved loop and bookmark across ALL Practice videos, searchable and ordered
 * like a playlist. Pure — no DOM, no network. The practice store stays the single source of truth; a library
 * entry is a flattened read of it, so there is nothing to migrate and nothing to keep in sync.
 */
import { fmtTime, isPoint, type PracticeLoop, type PracticeVideo } from './practice';

export const hasLoopScore = (loop?: Pick<PracticeLoop, 'endMs' | 'score'> | null) =>
  loop?.endMs != null && !!loop.score?.length;

export interface LibraryEntry {
  /** `<videoId>:<loopId>` — unique across videos. */
  key: string;
  videoId: string;
  videoTitle: string;
  channel: string;
  artist: string;
  loopId: string;
  starred?: boolean;
  hasScore?: boolean;
  addedAtMs?: number;
  name: string;
  notes: string;
  /** Effective tags: the de-duplicated union of `videoTags` (inherited) and `ownTags` (assigned to this item). */
  tags: string[];
  videoTags: string[];
  ownTags: string[];
  startMs: number;
  /** null = point bookmark. */
  endMs: number | null;
  kind: 'loop' | 'point';
}

export const MAX_TAGS = 12;
export const MAX_TAG_LEN = 32;

/** One tag: NFC, no leading '#', whitespace collapsed, lower-case, bounded. '' means "drop it". */
export function normalizeTag(raw: string): string {
  return String(raw ?? '').normalize('NFC').trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, MAX_TAG_LEN).trim();
}

/** A tag list from anything stored or typed: normalised, de-duplicated (first wins), bounded. */
export function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const t of raw) {
    if (typeof t !== 'string') continue;
    const n = normalizeTag(t);
    if (n && !out.includes(n)) out.push(n);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** "slow, #Alt Picking ,slow" → ['slow','alt picking'] — what a comma/Enter separated field commits. */
export const parseTagInput = (text: string): string[] => normalizeTags(text.split(','));

/** Add `raw` (one or many, comma-separated) to a list, normalised and without duplicates. */
export const addTags = (list: string[] | undefined, raw: string): string[] => normalizeTags([...(list ?? []), ...raw.split(',')]);
export const removeTag = (list: string[] | undefined, tag: string): string[] => (list ?? []).filter((t) => t !== tag);

/** Union of tag lists, first spelling wins, NOT capped (an item may show up to video + item caps). */
export const unionTags = (...lists: (string[] | undefined)[]): string[] => {
  const out: string[] = [];
  for (const l of lists) for (const t of normalizeTags(l)) if (!out.includes(t)) out.push(t);
  return out.sort();
};

const compareTags = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

/** The performer if one was set, else the uploader — what a row shows next to the video title. */
export const whoOf = (e: Pick<LibraryEntry, 'artist' | 'channel'>): string => e.artist || e.channel;

export interface Credit { label: string; value: string }
export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Labelled credits for a row: the performer AND the YouTube channel, each named for what it is.
 * Missing → omitted; same name → one entry "Performer & channel" so the channel stays identifiable without doubling.
 */
export function creditsOf(e: Pick<LibraryEntry, 'artist' | 'channel'>): Credit[] {
  const artist = (e.artist ?? '').trim(), channel = (e.channel ?? '').trim();
  if (artist && channel) return sameName(artist, channel)
    ? [{ label: 'Performer & channel', value: artist }]
    : [{ label: 'Performer', value: artist }, { label: 'Channel', value: channel }];
  if (artist) return [{ label: 'Performer', value: artist }];
  if (channel) return [{ label: 'Channel', value: channel }];
  return [];
}

/**
 * Flatten the store. The order is the PLAYLIST order and is deliberately independent of "recently opened":
 * auditioning a video bumps its open time, and a list that re-sorted under your finger would break prev/next.
 * performer → video title → video → start → end → name → id.
 */
export function buildLibrary(videos: PracticeVideo[]): LibraryEntry[] {
  const out: LibraryEntry[] = [];
  for (const v of videos) {
    for (const l of v.loops ?? []) out.push(entryOf(v, l));
  }
  return out.sort((a, b) =>
    cmp(whoOf(a), whoOf(b)) || cmp(a.videoTitle, b.videoTitle) || cmp(a.videoId, b.videoId)
    || a.startMs - b.startMs || (a.endMs ?? -1) - (b.endMs ?? -1) || cmp(a.name, b.name) || cmp(a.loopId, b.loopId));
}

export function entryOf(v: PracticeVideo, l: PracticeLoop): LibraryEntry {
  return {
    key: `${v.videoId}:${l.id}`, videoId: v.videoId,
    videoTitle: v.title || v.videoId, channel: v.channel || '', artist: (v.artist ?? '').trim(),
    loopId: l.id, addedAtMs: Date.parse(l.createdAt), starred: !!l.starred, name: l.name, notes: l.notes ?? '',
    ...(hasLoopScore(l) ? { hasScore: true } : {}),
    tags: unionTags(v.tags, l.tags), videoTags: normalizeTags(v.tags), ownTags: normalizeTags(l.tags),
    startMs: l.startMs, endMs: isPoint(l) ? null : (l.endMs as number), kind: isPoint(l) ? 'point' : 'loop',
  };
}

const passageKinds = ['loop', 'point', 'starred'] as const;
export type PassageKind = typeof passageKinds[number];
export function normalizeKinds(values: readonly unknown[]): PassageKind[] {
  return passageKinds.filter(value => values.includes(value));
}
export interface LibraryQuery { q: string; tags: string[]; kinds: PassageKind[]; hasScore?: boolean; }
export const EMPTY_QUERY: LibraryQuery = { q: '', tags: [], kinds: [] };
export const hasFilters = (f: LibraryQuery) => f.q.trim() !== '' || f.tags.length > 0 || f.kinds.length > 0 || !!f.hasScore;

const haystack = (e: LibraryEntry) => [
  e.artist, e.channel, e.videoTitle, e.name, e.notes, e.key,
  ...e.tags.map(tag => '#' + tag),
  fmtTime(e.startMs, true), e.endMs === null ? '' : fmtTime(e.endMs, true),
].join('\n').toLowerCase();

/**
 * Case-insensitive, every whitespace-separated term must occur somewhere across artist, channel, video title,
 * item name, notes and tags (order and field are free). Selected tags are ANDed on top. Order is preserved.
 */
export function searchLibrary(entries: LibraryEntry[], f: LibraryQuery): LibraryEntry[] {
  const terms = f.q.toLowerCase().split(/\s+/).filter(Boolean);
  const tags = normalizeTags(f.tags);
  return entries.filter((e) => {
    if (f.kinds.length && !f.kinds.includes(e.kind) &&
        !(f.kinds.includes('starred') && e.starred)) return false;
    if (f.hasScore && !e.hasScore) return false;
    if (tags.some((t) => !e.tags.includes(t))) return false;
    if (!terms.length) return true;
    const h = haystack(e);
    return terms.every((t) => h.includes(t));
  });
}

/**
 * The entry before/after `currentKey` in exactly this (already filtered) list. No wrap-around: the ends are
 * ends. When the current item is not in the list (filtered out, deleted) next = first and previous = last,
 * so the buttons still do something sensible.
 */
export function neighbour(list: LibraryEntry[], currentKey: string | null, dir: 1 | -1): LibraryEntry | null {
  if (!list.length) return null;
  const i = currentKey ? list.findIndex((e) => e.key === currentKey) : -1;
  if (i < 0) return dir === 1 ? list[0] : list[list.length - 1];
  return list[i + dir] ?? null;
}

/** Tags in use, most used first (then A→Z); `prefix` narrows, `exclude` hides ones already chosen. */
export function tagSuggestions(entries: LibraryEntry[], prefix = '', exclude: string[] = [], limit = 8): string[] {
  const counts = new Map<string, number>();
  for (const e of entries) for (const t of e.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  const p = normalizeTag(prefix);
  return [...counts.entries()]
    .filter(([t]) => !exclude.includes(t) && (!p || t.includes(p)))
    .sort((a, b) => b[1] - a[1] || compareTags(a[0], b[0]))
    .slice(0, limit).map(([t]) => t);
}

export interface TagCount { tag: string; count: number }

/**
 * The shared tag vocabulary across ALL videos — video tags and item tags alike, including videos that have no
 * items yet. `count` = places the tag is assigned (a video tag counts once for the video, an item tag once per
 * item). Most used first, then A→Z.
 */
export function tagVocabulary(videos: PracticeVideo[]): TagCount[] {
  const counts = new Map<string, number>();
  const bump = (t: string) => counts.set(t, (counts.get(t) ?? 0) + 1);
  for (const v of videos) {
    normalizeTags(v.tags).forEach(bump);
    for (const l of v.loops ?? []) normalizeTags(l.tags).forEach(bump);
  }
  return [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || compareTags(a.tag, b.tag));
}

/**
 * Autocomplete: filter by the ACTUAL query over the whole vocabulary first (substring, case-insensitive,
 * already-chosen tags hidden), rank prefix matches before inner matches, and only then apply `limit`.
 */
export function suggestTags(vocab: TagCount[], query = '', exclude: string[] = [], limit = 8): string[] {
  const q = normalizeTag(query);
  const skip = new Set(exclude.map((t) => normalizeTag(t)));
  return vocab
    .filter(({ tag }) => !skip.has(tag) && (!q || tag.includes(q)))
    .map((c, i) => ({ ...c, i, rank: q && c.tag.startsWith(q) ? 0 : 1 }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .slice(0, limit).map((c) => c.tag);
}

/** Performers already used, for the artist field's suggestions. */
export function artistSuggestions(entries: LibraryEntry[], prefix = '', limit = 8): string[] {
  const p = prefix.trim().toLowerCase();
  const seen = new Map<string, string>();
  for (const e of entries) if (e.artist && !seen.has(e.artist.toLowerCase())) seen.set(e.artist.toLowerCase(), e.artist);
  return [...seen.values()].filter((a) => !p || a.toLowerCase().includes(p)).sort(cmp).slice(0, limit);
}

// ---------------------------------------------------------------- URL state (reloadable library)

export interface LibraryLocation extends LibraryQuery { videoId: string | null; loopId: string | null; }

/** `#/library?q=…&tag=…&kind=…&v=<video>&i=<loop>` — only what differs from the default is written. */
export function libraryUrl(loc: Partial<LibraryLocation>, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  if (loc.q?.trim()) p.set('q', loc.q.trim());
  for (const t of normalizeTags(loc.tags ?? [])) p.append('tag', t);
  for (const kind of normalizeKinds(loc.kinds ?? [])) p.append('kind', kind);
  if (loc.hasScore) p.set('score', '1');
  if (loc.videoId) p.set('v', loc.videoId);
  if (loc.loopId) p.set('i', loc.loopId);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  const s = p.toString();
  return `#/library${s ? `?${s}` : ''}`;
}

export function parseLibraryUrl(search: string): LibraryLocation {
  const p = new URLSearchParams(search);
  return {
    q: p.get('q') ?? '', tags: normalizeTags(p.getAll('tag')), kinds: normalizeKinds(p.getAll('kind')),
    ...(p.get('score') === '1' ? { hasScore: true } : {}),
    videoId: p.get('v') || null, loopId: p.get('i') || null,
  };
}

// ---------------------------------------------------------------- note context for a result row

/**
 * The part of a note worth showing in a result: a window around the first place a search term occurs, else the
 * start of the note. Whitespace is flattened; '' for an empty note. Never longer than `max` (+ ellipses).
 */
export function noteContext(notes: string, terms: string[], max = 140): string {
  const flat = (notes ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  if (flat.length <= max) return flat;
  const low = flat.toLowerCase();
  let at = -1;
  for (const t of terms.map((x) => x.toLowerCase()).filter(Boolean)) { const i = low.indexOf(t); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (at < 0) return `${flat.slice(0, max - 1).trimEnd()}…`;
  const from = Math.max(0, Math.min(at - Math.floor(max / 3), flat.length - max));
  const body = flat.slice(from, from + max).trim();
  return `${from > 0 ? '…' : ''}${body}${from + max < flat.length ? '…' : ''}`;
}
