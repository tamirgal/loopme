/** Shared timing, playback, navigation and library record types. */
import { parseYouTubeId } from './youtube';

export interface Chapter { title: string; startMs: number; }
export interface ChapterRange extends Chapter { endMs: number; }

/**
 * A saved item: a LOOP (A and B) or a POINT bookmark (A only, `endMs === null`). Same list, naming, notes,
 * numbering and persistence — a point is just a loop without a B. Ranges are exact milliseconds; overlapping
 * loops, and a loop and a point sharing an A, are normal. (Records saved before points existed always carry a
 * numeric `endMs`, so they read as loops unchanged.)
 */
export interface PracticeLoop {
  score?: import('./score').ScoreNote[];
  starred?: boolean;
  id: string;
  name: string;
  notes: string;
  startMs: number;
  endMs: number | null;
  /** Optional labels for the Loop library (normalised: lower-case, unique). Older records have none. */
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PracticeVideo {
  videoId: string;
  title: string;
  channel: string;
  /** Calendar date shown on YouTube, recorded as YYYY-MM-DD. */
  youtubeDate?: string;
  /** Optional, editable performer — distinct from the uploader (`channel`). Older records have none. */
  artist?: string;
  /** Optional video-level tags (normalised). Every loop/bookmark of this video — existing and future — inherits them dynamically; never copied into the items. */
  tags?: string[];
  /** Highest client revision applied to `tags`; a tag write carrying a LOWER one is ignored, so a late request cannot overwrite a newer edit. */
  tagsRev?: number;
  durationMs: number;
  lastPositionMs: number;
  speed: number;
  /** The working A/B range (not necessarily saved). `enabled` = looping now. */
  range: { startMs: number | null; endMs: number | null; enabled: boolean };
  lastLoopId: string | null;
  loops: PracticeLoop[];
  createdAt: string;
  lastOpenedAt: string;
  updatedAt: string;
}

/** One card of the "Continue practicing" shelf. */
export interface ShelfItem {
  artist?: string;
  videoId: string;
  title: string;
  channel: string;
  thumbnail: string;
  lastPositionMs: number;
  speed: number;
  loopCount: number;
  /** Point bookmarks (A only) — counted apart from loops so the card can say "2 loops · 1 bookmark". */
  pointCount: number;
  lastLoopName: string;
  /** Whether the last item is a loop or a point, so the card can label it correctly. */
  lastKind: 'loop' | 'point' | '';
  noteSnippet: string;
  createdAt: string;
  updatedAt: string;
  youtubeDate?: string;
  lastOpenedAt: string;
}

/** Canonical video id from anything a person pastes: a URL in any shape, or the bare id. */
export function canonicalVideoId(input: string): string | null {
  const text = input.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  const withScheme = /^(https?:)?\/\//i.test(text) ? text : /^(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(text) ? `https://${text}` : text;
  return parseYouTubeId(withScheme.startsWith('//') ? `https:${withScheme}` : withScheme);
}

export const thumbnailUrl = (videoId: string) => `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
export const watchUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;

/** Start offset (seconds) carried by a pasted link, e.g. `?t=90` / `&t=1m30s` — null if none. */
export function startFromLink(input: string): number | null {
  let url: URL;
  try { url = new URL(input.trim().replace(/^(?!(?:https?:)?\/\/)/i, 'https://'), 'https://youtube.com'); } catch { return null; }
  const raw = url.searchParams.get('t') ?? url.searchParams.get('start') ?? new URLSearchParams(url.hash.slice(1)).get('t');
  if (!raw) return null;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const m = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000;
}

/** mm:ss(.t) for the timeline readouts; tenths only when asked (A/B precision). */
export function fmtTime(ms: number, tenths = false): string {
  const safe = Math.max(0, ms);
  const total = Math.floor(safe / 1000);
  const s = total % 60, m = Math.floor(total / 60) % 60, h = Math.floor(total / 3600);
  const base = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  return tenths ? `${base}.${Math.floor((safe % 1000) / 100)}` : base;
}

// ---------------------------------------------------------------- chapters

/**
 * Chapters with explicit ends: each runs to the next chapter's start, and the LAST one runs to
 * the end of the video — which is exactly the case a naive "next.startMs" misses. Sorted,
 * de-duplicated by start, clamped into [0, duration] when the duration is known.
 */
export function chapterRanges(chapters: Chapter[], durationMs: number): ChapterRange[] {
  const sorted = [...chapters]
    .filter((c) => Number.isFinite(c.startMs) && c.startMs >= 0 && (!(durationMs > 0) || c.startMs < durationMs))
    .sort((a, b) => a.startMs - b.startMs)
    .filter((c, i, arr) => i === 0 || c.startMs !== arr[i - 1].startMs);
  return sorted.map((c, i) => {
    const next = sorted[i + 1];
    const end = next ? next.startMs : durationMs;
    return { title: c.title, startMs: c.startMs, endMs: end > c.startMs ? end : c.startMs };
  });
}

/** Index of the chapter containing `posMs`, or -1 before the first / with none. */
export function activeChapter(ranges: ChapterRange[], posMs: number): number {
  let found = -1;
  for (let i = 0; i < ranges.length; i++) if (ranges[i].startMs <= posMs) found = i;
  return found;
}

// ---------------------------------------------------------------- A/B range

export type Range = PracticeVideo['range'];
export const EMPTY_RANGE: Range = { startMs: null, endMs: null, enabled: false };
export const MIN_LOOP_MS = 200;

export const rangeComplete = (r: Range): r is { startMs: number; endMs: number; enabled: boolean } =>
  r.startMs !== null && r.endMs !== null && r.endMs - r.startMs >= MIN_LOOP_MS;

/**
 * `[` — set A at the playhead. A new A past the current B drops B (the old B no longer
 * means anything). The loop turns on the moment the range is complete.
 */
export function setPointA(r: Range, posMs: number, durationMs: number): Range {
  const a = clamp(Math.round(posMs), 0, durationMs > 0 ? durationMs : Infinity);
  const keepB = r.endMs !== null && r.endMs - a >= MIN_LOOP_MS ? r.endMs : null;
  const next: Range = { startMs: a, endMs: keepB, enabled: false };
  return { ...next, enabled: rangeComplete(next) };
}

/** `]` — set B at the playhead. With no A yet, the loop opens at the start of the video. */
export function setPointB(r: Range, posMs: number, durationMs: number): Range {
  const b = clamp(Math.round(posMs), 0, durationMs > 0 ? durationMs : Infinity);
  const a = r.startMs !== null && b - r.startMs >= MIN_LOOP_MS ? r.startMs : r.startMs === null ? 0 : null;
  const next: Range = { startMs: a, endMs: b, enabled: false };
  return { ...next, enabled: rangeComplete(next) };
}

/** Replace both ends (chapter loop, loop recall, a drag on the timeline). */
export function rangeOf(startMs: number, endMs: number, enabled = true): Range {
  const a = Math.round(Math.min(startMs, endMs)), b = Math.round(Math.max(startMs, endMs));
  const r: Range = { startMs: a, endMs: b, enabled };
  return rangeComplete(r) ? r : { startMs: a, endMs: null, enabled: false };
}

/**
 * The loop engine as a pure state machine, stepped once per poll with the player's reported time.
 *
 * It wraps to A when the playhead CROSSES B going forward while playing: the previous reading was before B and
 * this one is at or past it, and the step is a plausible playback advance (≤ MAX_STEP_MS). Deliberately NOT
 * "whenever the playhead is outside A–B": a seek past B (ours via `loopReset`, or the user's own in YouTube's
 * controls — a jump bigger than MAX_STEP_MS) is left alone, so looking elsewhere is possible while looping.
 *
 * After issuing a wrap it WAITS for the player to report a time before B again (the real player lags a seek by
 * a few polls) instead of using a wall-clock cooldown — a cooldown longer than the loop (200–300 ms loops are
 * valid) would let the playhead cross B unobserved and never wrap again. While waiting no second seek is sent,
 * the readout shows A, and if the player never confirms within WRAP_TIMEOUT_MS the wait is dropped.
 * The test is rate-independent: only "prev < B ≤ now" matters, so 0.25×–2× all behave the same.
 */
export interface LoopTrack { prevMs: number | null; waitingSince: number | null; }
export const MAX_STEP_MS = 2500;
export const WRAP_TIMEOUT_MS = 1500;
export const newLoopTrack = (): LoopTrack => ({ prevMs: null, waitingSince: null });
/** After a deliberate seek to `posMs`: judge the next reading against the new position, not the old one. */
export const loopReset = (posMs: number): LoopTrack => ({ prevMs: posMs, waitingSince: null });

export function loopStep(tr: LoopTrack, r: Range, tMs: number, nowMs: number, playing: boolean): { track: LoopTrack; seekTo: number | null; shownMs: number } {
  const live = r.enabled && rangeComplete(r);
  if (tr.waitingSince !== null) {
    const confirmed = live && tMs < r.endMs;
    const timedOut = nowMs - tr.waitingSince > WRAP_TIMEOUT_MS;
    if (!live || confirmed || timedOut) return { track: { prevMs: tMs, waitingSince: null }, seekTo: null, shownMs: tMs };
    return { track: tr, seekTo: null, shownMs: r.startMs };
  }
  const prev = tr.prevMs;
  if (live && playing && prev !== null && prev < r.endMs && tMs >= r.endMs && tMs - prev <= MAX_STEP_MS) {
    return { track: { prevMs: r.startMs, waitingSince: nowMs }, seekTo: r.startMs, shownMs: r.startMs };
  }
  return { track: { prevMs: tMs, waitingSince: null }, seekTo: null, shownMs: tMs };
}

/**
 * A deliberate seek that the player has not reported yet. A real player (and the sim with a delay) keeps
 * reporting its OLD time for a while, so for "where is the playhead?" the TARGET is the truth until it lands.
 */
export interface PendingSeek { ms: number; at: number; from: number; }

/**
 * Resolve the authoritative playhead from the player's reported time and any pending seek — the ONE rule used
 * for the readout, Bookmark here / M, resume persistence and the loop engine, so they can never disagree.
 * Still in flight only while the player keeps reporting the OLD position (where it was, plus normal playback
 * since). Near the target, anywhere else (the user seeked in YouTube's own controls), or after 8 s, the seek is
 * over and the player's time is the truth — so a normally playing capture is exactly the player's time.
 */
export function resolveSeek(pending: PendingSeek | null, reportedMs: number, nowMs: number): { ms: number; pending: PendingSeek | null } {
  if (!pending) return { ms: reportedMs, pending: null };
  const stillOld = reportedMs >= pending.from - 500 && reportedMs <= pending.from + (nowMs - pending.at) * 4 + 1000;
  if (Math.abs(reportedMs - pending.ms) <= 2500 || nowMs - pending.at > 8000 || !stillOld) return { ms: reportedMs, pending: null };
  return { ms: pending.ms, pending };
}

/** A loop has a B; a point bookmark does not. Anything without a numeric `endMs` (including old data gaps) is a point. */
export const isPoint = (l: Pick<PracticeLoop, 'endMs'>): boolean => typeof l.endMs !== 'number';
export const isRangeLoop = (l: PracticeLoop): l is PracticeLoop & { endMs: number } => typeof l.endMs === 'number';

/** The saved LOOP the working range exactly matches, if it has been saved (points never match a range). */
export function matchingLoop(loops: PracticeLoop[], r: Range): PracticeLoop | null {
  if (!rangeComplete(r)) return null;
  return loops.find((l) => isRangeLoop(l) && l.startMs === r.startMs && l.endMs === r.endMs) ?? null;
}

/**
 * The ONE saved item that is current (playing / last recalled). Retained A/B markers alone never make a loop current —
 * a loop counts only while its range is ARMED (looping on). A recalled bookmark stays current until something else
 * is recalled or a saved loop is armed. Independent of which editor is open.
 */
export function currentItemId(loops: PracticeLoop[], r: Range, recalledId: string | null): string | null {
  const armed = r.enabled ? matchingLoop(loops, r) : null;
  const rec = recalledId ? loops.find((l) => l.id === recalledId) ?? null : null;
  if (rec && isPoint(rec)) return armed ? armed.id : rec.id;
  if (rec && armed && rec.startMs === armed.startMs && rec.endMs === armed.endMs) return rec.id;
  return armed ? armed.id : null;
}

/** A point bookmark already saved at exactly this time. */
export const pointAt = (loops: PracticeLoop[], ms: number): PracticeLoop | null => loops.find((l) => isPoint(l) && l.startMs === ms) ?? null;

/** Default name: "Loop N" for loops, "Bookmark N" for points — numbered within their own kind, skipping used names. */
export function nextLoopName(loops: PracticeLoop[], kind: 'loop' | 'point' = 'loop'): string {
  const label = kind === 'loop' ? 'Loop' : 'Bookmark';
  const used = new Set(loops.map((l) => l.name));
  const same = loops.filter((l) => isPoint(l) === (kind === 'point')).length;
  for (let n = same + 1; ; n++) if (!used.has(`${label} ${n}`)) return `${label} ${n}`;
}

/** What the single Save action (key M / the Save button) will do in the current state. */
export function saveIntent(r: Range): 'loop' | 'point-at-a' | 'point-here' {
  if (rangeComplete(r)) return 'loop';
  return r.startMs !== null ? 'point-at-a' : 'point-here';
}

/**
 * The ONE order of the saved list: loops and point bookmarks mixed, ascending `startMs` (earliest first); equal starts
 * fall back to createdAt, then id. The list's visible slot numbers and digit keys 1–9 both come from this, so they cannot
 * disagree (pending optimistic items included). Stored order is never rewritten — this is a view.
 */
export function recallOrder(loops: PracticeLoop[]): PracticeLoop[] {
  return [...loops].sort((a, b) => a.startMs - b.startMs || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- typed timestamps

/** Precise display for editable fields: m:ss.f up to millisecond precision, trailing zeros trimmed (at least one decimal). */
export function fmtPrecise(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const base = fmtTime(safe);
  const frac = String(safe % 1000).padStart(3, '0').replace(/0+$/, '');
  return `${base}.${frac || '0'}`;
}

/**
 * "83.5", "1:23.5", "1:02:03.25" → ms, or null when it is not a time. Fractions are free; minutes and
 * seconds must be < 60 whenever a larger unit is present ("1:75" is an error, "75" is 75 seconds).
 */
export function parseTimeInput(text: string): number | null {
  const t = text.trim();
  if (!/^\d+(?::\d+){0,2}(?:\.\d+)?$|^\.\d+$/.test(t)) return null;
  const parts = t.split(':');
  const last = Number(parts[parts.length - 1]);
  const lead = parts.slice(0, -1).map(Number);
  if (parts.length > 1 && last >= 60) return null;
  if (parts.length === 3 && lead[1] >= 60) return null;
  const secs = lead.reduce((acc, n) => acc * 60 + n, 0) * 60 + last;
  return Number.isFinite(secs) ? Math.round(secs * 1000) : null;
}

export type Endpoint = 'start' | 'end';
export type EndpointResult = { ok: true; ms: number } | { ok: false; error: string };

/**
 * Validate a typed A (`start`) or B (`end`) against the media length and the OTHER end.
 * `other` is null while the pair is incomplete (then only the duration applies).
 */
export function validateEndpoint(which: Endpoint, text: string, other: number | null, durationMs: number): EndpointResult {
  const ms = parseTimeInput(text);
  if (ms === null) return { ok: false, error: 'Type a time like 83.5 or 1:23.5' };
  if (durationMs > 0 && ms > durationMs) return { ok: false, error: `Past the end of the video (${fmtPrecise(durationMs)})` };
  if (other !== null) {
    if (which === 'start' && other - ms < MIN_LOOP_MS) return { ok: false, error: `A must be before B (${fmtPrecise(other)})` };
    if (which === 'end' && ms - other < MIN_LOOP_MS) return { ok: false, error: `B must be after A (${fmtPrecise(other)})` };
  }
  return { ok: true, ms };
}

/** Turning looping ON: where to jump so the playhead is inside [A,B) — null when it already is. Play state is the caller's, untouched. */
export function enterLoopTarget(r: Range, posMs: number): number | null {
  if (!rangeComplete(r)) return null;
  return posMs >= r.startMs && posMs < r.endMs ? null : r.startMs;
}

// ---------------------------------------------------------------- timeline zoom

export interface View { startMs: number; endMs: number; }
export const MIN_VIEW_MS = 2000;

export const fullView = (durationMs: number): View => ({ startMs: 0, endMs: Math.max(0, durationMs) });
export const isFullView = (v: View, durationMs: number) => v.startMs <= 0 && v.endMs >= durationMs;

/** Keep a window inside [0,duration] and no narrower than MIN_VIEW_MS (or the whole media, if shorter). */
export function clampView(v: View, durationMs: number): View {
  if (!(durationMs > 0)) return { startMs: 0, endMs: 0 };
  const width = clamp(v.endMs - v.startMs, Math.min(MIN_VIEW_MS, durationMs), durationMs);
  const start = clamp(v.startMs, 0, durationMs - width);
  return { startMs: Math.round(start), endMs: Math.round(start + width) };
}

/** Zoom by `factor` (>1 in) keeping `anchorMs` at the same screen position. */
export function zoomView(v: View, durationMs: number, factor: number, anchorMs: number): View {
  const w = v.endMs - v.startMs;
  const frac = w > 0 ? clamp((anchorMs - v.startMs) / w, 0, 1) : 0.5;
  const nw = w / factor;
  const start = anchorMs - frac * nw;
  return clampView({ startMs: start, endMs: start + nw }, durationMs);
}

export const panView = (v: View, durationMs: number, deltaMs: number): View =>
  clampView({ startMs: v.startMs + deltaMs, endMs: v.endMs + deltaMs }, durationMs);

/** Recenter the window on `ms`, keeping its exact width; clamped at the video edges. One-shot (no follow). */
export function centerView(v: View, durationMs: number, ms: number): View {
  const w = v.endMs - v.startMs;
  return clampView({ startMs: ms - w / 2, endMs: ms + w / 2 }, durationMs);
}

/** A window that frames [a,b] with a margin — "zoom to loop". */
export function viewAround(a: number, b: number, durationMs: number): View {
  const pad = Math.max((b - a) * 0.15, 500);
  return clampView({ startMs: a - pad, endMs: b + pad }, durationMs);
}

/** ms → 0..1 across the VISIBLE window (outside it: <0 or >1, so callers can hide). */
export const viewFrac = (ms: number, v: View) => (v.endMs > v.startMs ? (ms - v.startMs) / (v.endMs - v.startMs) : 0);
/** 0..1 across the visible window → ms (clamped to it). */
export const viewMs = (frac: number, v: View) => Math.round(v.startMs + clamp(frac, 0, 1) * (v.endMs - v.startMs));

// ---------------------------------------------------------------- speed

export const FALLBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

/** The next speed the PLAYER supports in a direction; stays put at either end. */
export function stepRate(rates: number[], current: number, dir: 1 | -1): number {
  const list = [...rates].sort((a, b) => a - b);
  if (dir === 1) return list.find((r) => r > current + 1e-6) ?? list[list.length - 1] ?? current;
  return [...list].reverse().find((r) => r < current - 1e-6) ?? list[0] ?? current;
}

/** The player's rate nearest `want` — a restored speed the player no longer offers snaps to one it does. */
export function nearestRate(rates: number[], want: number): number {
  if (rates.length === 0) return want;
  return rates.reduce((best, r) => (Math.abs(r - want) < Math.abs(best - want) ? r : best), rates[0]);
}

// ---------------------------------------------------------------- shelf

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** "Continue practicing" card: the last item worked on (loop or bookmark) and the first line of its note. */
export function shelfItem(v: PracticeVideo): ShelfItem {
  const last = v.loops.find((l) => l.id === v.lastLoopId) ?? v.loops[v.loops.length - 1];
  const note = (last?.notes ?? v.loops.find((l) => l.notes.trim())?.notes ?? '').trim().replace(/\s+/g, ' ');
  const points = v.loops.filter(isPoint).length;
  return {
    videoId: v.videoId,
    title: v.title || v.videoId,
    channel: v.channel,
    artist: v.artist,
    thumbnail: thumbnailUrl(v.videoId),
    lastPositionMs: v.lastPositionMs,
    speed: v.speed,
    loopCount: v.loops.length - points,
    pointCount: points,
    lastLoopName: last?.name ?? '',
    lastKind: last ? (isPoint(last) ? 'point' : 'loop') : '',
    noteSnippet: note.length > 90 ? `${note.slice(0, 89)}…` : note,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    youtubeDate: v.youtubeDate,
    lastOpenedAt: v.lastOpenedAt,
  };
}

export function newPracticeVideo(videoId: string, now: string): PracticeVideo {
  return {
    videoId, title: '', channel: '', durationMs: 0,
    lastPositionMs: 0, speed: 1, range: { ...EMPTY_RANGE }, lastLoopId: null, loops: [],
    createdAt: now, lastOpenedAt: now, updatedAt: now,
  };
}

// ---------------------------------------------------------------- timeline geometry

/** x ∈ [0,width] ↔ ms, clamped. Zero width / unknown duration collapse to 0 rather than NaN. */
export const msToFrac = (ms: number, durationMs: number) => (durationMs > 0 ? clamp(ms / durationMs, 0, 1) : 0);
export const fracToMs = (frac: number, durationMs: number) => Math.round(clamp(frac, 0, 1) * Math.max(0, durationMs));

// ---------------------------------------------------------------- keyboard

export type PracticeAction =
  | { type: 'toggle' } | { type: 'skim'; ms: number } | { type: 'setA' } | { type: 'setB' }
  | { type: 'save' } | { type: 'recall'; n: number } | { type: 'speed'; dir: 1 | -1 }
  | { type: 'toggleLoop' } | { type: 'clearRange' } | { type: 'restartA' };

export interface KeyLike {
  key: string; code?: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean;
  repeat?: boolean; defaultPrevented?: boolean; isComposing?: boolean;
}
export interface KeyTarget { tag: string; role?: string | null; editable?: boolean; type?: string | null; }

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'tel', 'password', 'number', '']);

/** Is the key going into a text field? Then every shortcut stands down — typing wins. */
export function isTypingTarget(t: KeyTarget): boolean {
  const tag = t.tag.toLowerCase();
  if (t.editable || tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') return TEXT_INPUT_TYPES.has((t.type ?? '').toLowerCase());
  return t.role === 'textbox' || t.role === 'combobox';
}

/**
 * Map a key press to a Practice action, or null to leave it to the browser.
 *
 * Honest about focus: text fields keep every key; a focused BUTTON keeps Space/Enter (they
 * activate it natively — taking Space there would both press the button and toggle play); a
 * focused slider (timeline handle) keeps the arrows. Modifier chords are never ours, so
 * Cmd-R / Ctrl-1 / browser shortcuts still work. Held keys repeat only for skimming.
 * Keys typed into the YouTube iframe never reach the page at all — the page disables the
 * player's own shortcuts (disablekb) and takes focus back after a click on it.
 */
export function routeKey(e: KeyLike, t: KeyTarget): PracticeAction | null {
  if (e.defaultPrevented || e.isComposing) return null;
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (isTypingTarget(t)) return null;
  const tag = t.tag.toLowerCase();
  const onButton = tag === 'button' || tag === 'a' || t.role === 'button' || t.role === 'tab' || t.role === 'checkbox' || tag === 'summary';
  const onSlider = t.role === 'slider';
  const k = e.key;
  if (k === ' ' || k === 'Spacebar') return onButton || onSlider ? null : e.repeat ? null : { type: 'toggle' };
  if (k === 'ArrowLeft' || k === 'ArrowRight') {
    if (onSlider) return null;
    return { type: 'skim', ms: (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1000 : 5000) };
  }
  if (e.repeat) return null;
  if (k === '[') return { type: 'setA' };
  if (k === ']') return { type: 'setB' };
  if (k === 'm' || k === 'M') return { type: 'save' };
  if (k === 'l' || k === 'L') return { type: 'toggleLoop' };
  if (k === 'r' || k === 'R') return { type: 'restartA' };
  if (k === 'Escape') return { type: 'clearRange' };
  if (k === '-' || k === '_') return { type: 'speed', dir: -1 };
  if (k === '=' || k === '+') return { type: 'speed', dir: 1 };
  if (/^[1-9]$/.test(k) && !e.shiftKey) return { type: 'recall', n: Number(k) };
  return null;
}
