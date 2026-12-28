import { ScoreIcon } from './ScoreDisplay';
import { CreditLink } from './CreditLink';
import { useYouTubeHost } from './youtubeHost';
import { ListDestination } from './ListDestination';
import { LoopStar } from './LoopStar';
import { PracticeNav } from './PracticeNav';
import { ShareButton } from './ShareVideo';
import { namespace, routeSearch } from '../../shared/deployment';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { fmtTime, isTypingTarget } from '../../shared/practice';
import {
  normalizeKinds, hasFilters, libraryUrl, neighbour, noteContext, parseLibraryUrl, searchLibrary, tagSuggestions, creditsOf,
  type LibraryEntry, type LibraryLocation, type LibraryQuery, type PassageKind,
} from '../../shared/practiceLibrary';
import { practiceApi } from './api';
import { createLibraryEngine } from './players';
import { metronome } from './metronomeEngine';
import { useThemeAttrs } from './theme';
import type { PlaybackState, PlayerViewProps } from './PracticePage';

const LAST_KEY = namespace + ':library:last';
const INPUTS = ['pointerdown', 'wheel', 'touchstart', 'keydown'] as const;

type LibrarySort = 'playlist' | 'newest' | 'oldest';
const librarySort = (value: unknown): LibrarySort => value === 'newest' || value === 'oldest' ? value : 'playlist';

interface Saved extends LibraryQuery { sort: LibrarySort; listTop: number; winTop: number; }
const readSaved = (): Saved | null => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(LAST_KEY) ?? 'null');
    if (!saved) return null;
    return { ...saved, kinds: normalizeKinds(Array.isArray(saved.kinds) ? saved.kinds : [saved.kind]) };
  } catch { return null; }
};
const writeSaved = (s: Saved) => { try { sessionStorage.setItem(LAST_KEY, JSON.stringify(s)); } catch { /* private mode: reloads still work from the URL */ } };

/** `sim`/`dur`/`fail` ride along so the simulated-player test mode survives navigation. */
const passthrough = (): Record<string, string> => {
  const q = new URLSearchParams(routeSearch()); const out: Record<string, string> = {};
  for (const k of ['sim', 'dur', 'fail']) { const v = q.get(k); if (v) out[k] = v; }
  return out;
};

/**
 * A link into the library. With `keepFilters` (the player's link) the search, tags and kind the user last had are
 * carried back, which is what makes "return from the player" land on the same results.
 */
export function libraryLinkFor(loc: Partial<LibraryLocation>, keepFilters = false): string {
  const saved = keepFilters ? readSaved() : null;
  return libraryUrl({ ...(saved ? { q: saved.q, tags: saved.tags, kinds: saved.kinds, hasScore: saved.hasScore } : {}), ...loc }, passthrough());
}

export function libraryStats(entries: LibraryEntry[]) {
  return { items: entries.length, videos: new Set(entries.map((e) => e.videoId)).size, topTags: tagSuggestions(entries, '', [], 8) };
}

/** Badge/label for the selected row, from what the player really reports — selection alone never says "playing". */
const PLAYBACK_LABEL: Record<PlaybackState, string> = { loading: 'Loading…', playing: 'Now playing', paused: 'Paused', ended: 'Ended', error: 'Can’t play', blocked: 'Press Play' };
const secs = (ms: number) => (ms / 1000).toFixed(1);

/** `#/library` — every saved loop/bookmark, searchable, auditioned like a playlist beside the player. */
export function Library({ navigate, Player }: { navigate: (p: string) => void; Player: ComponentType<PlayerViewProps> }) {
  const themeAttrs = useThemeAttrs();
  const init = useMemo(() => parseLibraryUrl(routeSearch()), []);
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [error, setError] = useState('');
  const [sort, setSort] = useState(() => librarySort(readSaved()?.sort));
  const [q, setQ] = useState(init.q);
  const [tags, setTags] = useState(init.tags);
  const [kinds, setKinds] = useState(init.kinds);
  const [hasScore, setHasScore] = useState(!!init.hasScore);
  const [sel, setSel] = useState<{ videoId: string; loopId: string; startMs: number; nonce: number; play: boolean } | null>(null);
  const [missing, setMissing] = useState('');
  const nonce = useRef(0);
  /** ONE YouTube iframe for the whole library: created blank when the page opens, then retargeted by `engine.audition`. */
  const embedHost = useYouTubeHost();
  const engine = useMemo(() => createLibraryEngine(embedHost), [embedHost]);
  useEffect(() => () => engine.destroy(), [engine]);
  // Starting the metronome pauses the shared iframe where it is and cancels any pending audition's play — the selection stays.
  useEffect(() => metronome.registerVideo({
    pause: () => engine.halt(),
    clearPending: () => setSel((cur) => (cur && cur.play ? { ...cur, play: false } : cur)),
  }), [engine]);
  const [reported, setReported] = useState<{ nonce: number; state: PlaybackState } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const offsets = useRef({ list: 0, win: 0 });
  const settled = useRef(false);                       // true once the saved scroll position has been re-applied (or there was none)
  const stopRestore = useRef<() => void>(() => {});
  /** Where the results box starts in the DOCUMENT. The page offset is saved relative to this, because what sits above the list
   *  (the embedded player: loading → loaded) changes height after a reload, while the list itself is what the user was looking at. */
  const docTop = () => (scroller.current?.getBoundingClientRect().top ?? 0) + window.scrollY;
  const filtersRef = useRef({ q, tags, kinds, sort, hasScore });
  filtersRef.current = { q, tags, kinds, sort, hasScore };
  const persist = useCallback(() => { if (settled.current) writeSaved({ ...filtersRef.current, listTop: offsets.current.list, winTop: offsets.current.win }); }, []);
  /** Re-apply the saved offsets (only if they belong to THIS query/tags/kind). Retries while the layout settles; any user input ends it. */
  const restoreScroll = () => {
    const saved = readSaved();
    const same = saved && saved.q === init.q && saved.kinds.join() === init.kinds.join() && saved.tags.join('|') === init.tags.join('|') && !!saved.hasScore === !!init.hasScore;
    if (!same) { settled.current = true; offsets.current.win = window.scrollY - docTop(); persist(); return; }
    let timer = 0, tries = 0, stable = 0, lastTop = -1;
    const finish = () => { window.clearTimeout(timer); for (const ev of INPUTS) window.removeEventListener(ev, finish, true); stopRestore.current = () => {}; settled.current = true; persist(); };
    for (const ev of INPUTS) window.addEventListener(ev, finish, { capture: true, once: true });
    stopRestore.current = () => { window.clearTimeout(timer); for (const ev of INPUTS) window.removeEventListener(ev, finish, true); };
    const attempt = () => {
      const el = scroller.current;
      if (el) { el.scrollTop = saved.listTop; offsets.current.list = el.scrollTop; }
      const top = docTop();
      window.scrollTo(0, Math.max(0, top + saved.winTop)); offsets.current.win = window.scrollY - top;
      const placed = Math.abs(offsets.current.list - saved.listTop) <= 1 && Math.abs(offsets.current.win - saved.winTop) <= 1;
      stable = Math.abs(top - lastTop) < 1 ? stable + 1 : 0; lastTop = top;   // done only when placed AND the layout above has stopped moving
      if ((placed && stable >= 8) || ++tries >= 60) { finish(); return; }
      timer = window.setTimeout(attempt, 80);
    };
    timer = window.setTimeout(attempt, 0);
  };
  const rows = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-row]') ?? []);
  const rowByKey = (key: string) => rows().find((r) => r.dataset.key === key) ?? null;

  const load = useCallback((quiet = false) => practiceApi.library().then(
    (e) => { setEntries(e); setError(''); },
    (e: Error) => { if (!quiet) setError(e.message); setEntries((cur) => cur ?? []); }), []);
  useEffect(() => {
    document.title = 'Loop library — LoopMe';
    void load();
    // Edits made in the player are flushed as it unmounts; a second quiet read picks up any that landed after the first.
    const late = window.setTimeout(() => void load(true), 1200);
    const vis = () => { if (document.visibilityState === 'visible') void load(true); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('loopme-drive-applied', vis);
    window.addEventListener('loopme-library-write', vis);
    return () => {
      window.clearTimeout(late);
      window.removeEventListener('loopme-drive-applied', vis);
      window.removeEventListener('loopme-library-write', vis);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [load]);

  const filters: LibraryQuery = useMemo(() => ({ q, tags, kinds, hasScore }), [q, tags, kinds, hasScore]);
  const results = useMemo(() => {
    const matches = searchLibrary(entries ?? [], filters);
    if (sort === 'playlist') return matches;
    return matches.sort((a, b) => {
      const first = a.addedAtMs, second = b.addedAtMs;
      if (first === undefined || !Number.isFinite(first)) return Number.isFinite(second) ? 1 : 0;
      if (second === undefined || !Number.isFinite(second)) return -1;
      return sort === 'newest' ? second - first : first - second;
    });
  }, [entries, filters, sort]);
  const terms = useMemo(() => q.toLowerCase().split(/\s+/).filter(Boolean), [q]);
  const playback: PlaybackState = sel && reported?.nonce === sel.nonce ? reported.state : 'loading';   // a report for an older request is simply not this selection's
  const selKey = sel ? `${sel.videoId}:${sel.loopId}` : null;
  const selIdx = selKey ? results.findIndex((e) => e.key === selKey) : -1;
  const current = selKey ? (entries ?? []).find((e) => e.key === selKey) ?? null : null;
  const prev = neighbour(results, selKey, -1), next = neighbour(results, selKey, 1);
  const allTags = useMemo(() => tagSuggestions(entries ?? [], '', [], 14), [entries]);

  // ---- the first time entries arrive: select what the URL names (positioned and armed, but NOT started — a reload must not autoplay)
  useEffect(() => {
    if (entries === null || restored.current) return;
    restored.current = true;
    if (init.videoId && init.loopId) {
      const e = entries.find((x) => x.videoId === init.videoId && x.loopId === init.loopId);
      if (e) { engine.audition(e.videoId, e.startMs, false); setSel({ videoId: e.videoId, loopId: e.loopId, startMs: e.startMs, nonce: ++nonce.current, play: false }); }
      else setMissing('The item in this link no longer exists.');
    }
    restoreScroll();
  }, [entries, init]);

  // ---- keep the URL (reloadable) and the saved view (return from the player) in step
  useEffect(() => {
    window.history.replaceState(history.state, '', libraryUrl({ q, tags, kinds, hasScore, videoId: sel?.videoId ?? null, loopId: sel?.loopId ?? null }, passthrough()));
  }, [q, tags, kinds, hasScore, sel?.videoId, sel?.loopId]);
  // Scroll offsets live in a ref fed ONLY by scroll events, so nothing ever reads a DOM node that React has already detached
  // (that is what zeroed them on unmount), and nothing is written until the restore below has finished (that is what zeroed
  // them on mount, before the async entries arrived and made the list tall enough to scroll).
  useEffect(() => {
    const el = scroller.current;
    // Events that arrive while the page is being torn down (the list node already detached) describe the NEXT page — ignore them.
    const onList = () => { if (!el?.isConnected) return; offsets.current.list = el.scrollTop; persist(); };
    const onWin = () => { if (!scroller.current?.isConnected) return; offsets.current.win = window.scrollY - docTop(); persist(); };
    el?.addEventListener('scroll', onList, { passive: true });
    window.addEventListener('scroll', onWin, { passive: true });
    window.addEventListener('pagehide', persist);
    return () => { persist(); el?.removeEventListener('scroll', onList); window.removeEventListener('scroll', onWin); window.removeEventListener('pagehide', persist); stopRestore.current(); };
  }, [persist]);
  useEffect(() => {   // a new search/filter: the list was re-laid-out, so record where it really is now (identity changes with it)
    if (!settled.current) return;
    offsets.current.list = scroller.current?.scrollTop ?? 0; offsets.current.win = window.scrollY - docTop();
    persist();
  }, [q, tags, kinds, hasScore, sort, persist]);

  // ---- "/" focuses the search — but never while typing somewhere (so a slash in a note or the search itself stays text)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (isTypingTarget({ tag: el?.tagName ?? 'body', role: el?.getAttribute?.('role'), editable: !!el?.isContentEditable, type: el instanceof HTMLInputElement ? el.type : null })) return;
      e.preventDefault(); search.current?.focus(); search.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** Audition: one click/tap/Enter. Only the LATEST request exists — the player acts on this state, nothing queues. */
  const play = useCallback((e: LibraryEntry) => {
    setMissing('');
    metronome.videoStarted();   // a deliberate play (row, Enter, Prev/Next): the metronome yields before the click can overlap
    engine.audition(e.videoId, e.startMs, true);   // synchronous, inside the click/key handler: the user's activation is still fresh

    setSel({ videoId: e.videoId, loopId: e.loopId, startMs: e.startMs, nonce: ++nonce.current, play: true });
  }, [engine]);
  useEffect(() => {   // follow the selection with the list (prev/next may leave the visible part); a no-op when it is already visible
    if (!selKey || !sel?.play) return;   // never for the silent selection a reload/return makes: that would undo the restored scroll
    rowByKey(selKey)?.scrollIntoView({ block: 'nearest' });
  }, [selKey]); // eslint-disable-line react-hooks/exhaustive-deps

  function toggleKind(value: PassageKind | 'all') {
    if (value === 'all') { setKinds([]); setHasScore(false); }
    else setKinds(selected => selected.includes(value)
      ? selected.filter(kind => kind !== value)
      : normalizeKinds([...selected, value]));
  }
  const toggleTag = (t: string) => setTags((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  const clear = () => { setQ(''); setTags([]); setKinds([]); setHasScore(false); search.current?.focus(); };


  const onListKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const all = rows(); const i = all.indexOf(document.activeElement as HTMLElement);
    let to = -1;
    if (e.key === 'ArrowDown') to = i < 0 ? 0 : Math.min(all.length - 1, i + 1);
    else if (e.key === 'ArrowUp') to = i <= 0 ? (i < 0 ? 0 : -2) : i - 1;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = all.length - 1;
    else return;
    e.preventDefault();
    if (to === -2) { search.current?.focus(); return; }   // up from the first row goes back to the search field
    all[to]?.focus();
  };
  const anchor = results.find((e) => e.key === selKey)?.key ?? results[0]?.key;
  const total = entries?.length ?? 0;

  return (
    <main className="pr pr-lib" data-testid="library" {...themeAttrs}>
      <h1 className="pr-library-title">Loop library</h1>
      <PracticeNav />

      <div className="pr-lib-grid">
        <section className="pr-lib-filters" aria-label="Search and filters">
          <form role="search" onSubmit={(e) => e.preventDefault()}>
            <label className="pr-sr" htmlFor="pr-lib-search">Search loops, bookmarks, artists, notes and tags</label>
            <div className="pr-lib-searchrow">
              <input id="pr-lib-search" ref={search} type="search" autoComplete="off" autoCorrect="off" spellCheck={false} data-testid="lib-search"
                placeholder="Search…   ( / )" value={q} onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') { e.preventDefault(); (rowByKey(anchor ?? '') ?? rows()[0])?.focus(); }
                  else if (e.key === 'Enter') { e.preventDefault(); if (results[0]) play(results[0]); }
                  else if (e.key === 'Escape') { e.preventDefault(); if (q) setQ(''); else e.currentTarget.blur(); }
                }} />
            </div>
            <div className="pr-library-kinds" role="group" aria-label="Show saved passages">
              {([['all', 'All'], ['loop', 'Loops'], ['point', 'Bookmarks'], ['starred', 'Starred']] as const).map(([value, label]) =>
                <button key={value} type="button" aria-pressed={value === 'all' ? !kinds.length && !hasScore : kinds.includes(value)}
                  onClick={() => toggleKind(value)}>
                  {value === 'starred' && <span aria-hidden="true">★ </span>}{label}
                </button>)}
              <button type="button" aria-label="Has score" aria-pressed={hasScore} onClick={() => setHasScore(value => !value)}>Score</button>
            </div>
          </form>
          {allTags.length > 0 && (
            <div className="pr-tagrow" role="group" aria-label="Filter by tag" data-testid="tag-filters">
              {[...tags.filter((t) => !allTags.includes(t)), ...allTags].sort().map((t) => (
                <button type="button" key={t} className={`pr-tag${tags.includes(t) ? ' on' : ''}`} aria-pressed={tags.includes(t)} onClick={() => toggleTag(t)}>#{t}</button>))}
            </div>
          )}
          <div className="pr-lib-summary">
            <p className="pr-lib-count" role="status" aria-live="polite" data-testid="lib-count">
              {entries === null ? 'Loading…' : hasFilters(filters) ? `${results.length} of ${total} result${total === 1 ? '' : 's'}` : `${total} item${total === 1 ? '' : 's'}`}
              {hasFilters(filters) && <> · <button type="button" className="pr-linkbtn" onClick={clear} data-testid="lib-clear">Clear filters</button></>}
            </p>
            <div className="pr-lib-sort" role="group" aria-label="Sort library">
              {([['playlist', 'Performer', 'Performer and video'], ['newest', 'Newest', 'Date added, newest first'], ['oldest', 'Oldest', 'Date added, oldest first']] as const).map(([value, label, title]) => (
                <button key={value} type="button" title={title} aria-pressed={sort === value} onClick={() => setSort(value)}>{label}</button>
              ))}
            </div>
          </div>
          {error && <p className="pr-error" role="alert">Could not load the library: {error} <button type="button" onClick={() => void load()}>Retry</button></p>}
          {missing && <p className="pr-fine" role="status">{missing}</p>}
        </section>

        <section className="pr-nowbar" aria-label="Playlist controls" data-testid="nowbar">
          <button type="button" onClick={() => prev && play(prev)} disabled={!prev} data-testid="lib-prev" aria-label="Previous result">◀ Prev</button>
          <div className="pr-nowtitle" aria-live="polite">
            {current ? <><b>{current.name}</b><span data-testid="nowbar-state" data-playback={playback}>{selIdx >= 0 ? `${selIdx + 1} of ${results.length}` : 'not in these results'} · {PLAYBACK_LABEL[playback]}</span></> : <span>{results.length ? 'Pick a result to start' : 'Nothing to play'}</span>}
          </div>
          <button type="button" onClick={() => next && play(next)} disabled={!next} data-testid="lib-next" aria-label="Next result">Next ▶</button>
        </section>

        <section className="pr-lib-player" aria-label="Player" data-testid="lib-player">
          {/* Deliberately NOT keyed by video: the same mounted player (and its iframe) serves every selection. */}
          <Player videoId={sel?.videoId ?? null} engine={engine} navigate={navigate} embedded audition={sel} onPlayback={(n, st) => { if (n === nonce.current) setReported((cur) => (cur && cur.nonce === n && cur.state === st ? cur : { nonce: n, state: st })); }} onMissing={() => { setMissing('That item no longer exists — the list was refreshed.'); void load(true); }} />
        </section>

        <div className="pr-lib-results" ref={scroller} data-testid="lib-scroller">
          {entries !== null && total === 0 && !error && <p className="pr-fine" data-testid="lib-empty">No loops or bookmarks saved yet. Save one in a video’s player (<kbd>M</kbd>) and it shows up here.</p>}
          {entries !== null && total > 0 && results.length === 0 && (
            <p className="pr-fine" data-testid="lib-nomatch">{kinds.length === 1 && kinds[0] === 'starred' && !hasScore && !q.trim() && !tags.length ? 'Star a loop or bookmark to see it here.' : `Nothing matches${q.trim() ? ` “${q.trim()}”` : ''}.`} <button type="button" className="pr-linkbtn" onClick={clear}>Clear filters</button></p>
          )}
          <ol className="pr-lib-list" ref={listRef} aria-label={`Results, ${results.length}`} onKeyDown={onListKey} data-testid="lib-list">
            {results.map((e) => {
              const active = e.key === selKey;
              const note = noteContext(e.notes, terms);
              return (
                <li key={e.key} data-playback={active ? playback : undefined} className={`pr-lrow${active ? ' active' : ''}${e.kind === 'point' ? ' point' : ''}`} data-testid="lib-row">
                  <div className="pr-library-share-row"><button type="button" className="pr-lrow-main" data-row data-key={e.key} tabIndex={e.key === anchor ? 0 : -1} aria-current={active ? 'true' : undefined}
                    onClick={(ev) => { play(e); ev.currentTarget.focus(); }}>
                    <span className="pr-lrow-name"><span className="pr-kind" aria-hidden="true">{e.kind === 'point' ? '⚑' : '↻'}</span> {e.name}
                      {active && <span className={`pr-badge ${playback}`}>{PLAYBACK_LABEL[playback]}</span>}</span>
                    <span className="pr-lrow-vid">{e.videoTitle}</span>
                    <span className="pr-lrow-time" data-kind={e.kind}>
                      <span className="pr-time">{fmtTime(e.startMs, true)}</span>{e.endMs !== null && <>–<span className="pr-time">{fmtTime(e.endMs, true)}</span> · {secs(e.endMs - e.startMs)}s</>}{e.endMs === null && ' · bookmark'}
                      {e.hasScore && <span className="pr-lrow-score"><ScoreIcon />Score</span>}
                    </span>
                    {note && <span className="pr-lrow-note">{note}</span>}
                  </button>
                  <LoopStar kind={e.kind === 'point' ? 'bookmark' : 'loop'} name={e.name} starred={!!e.starred} toggle={() => {
                    void practiceApi.patchLoop(e.videoId, e.loopId, { starred: !e.starred })
                      .then(() => load()).catch((err: Error) => setError(err.message));
                  }} />
                  {active && e.kind === 'loop' && <ListDestination label="Add to list" items={[{ key: e.key, name: e.name }]} />}
                  <ShareButton videoId={e.videoId} passage={{ id: e.loopId, name: e.name }} /></div>
                    {creditsOf(e).length > 0 && (
                      <span className="pr-lrow-who" data-testid="lib-credits">{creditsOf(e).map((c, i) => (
                        <span key={c.label} className="pr-credit">{i > 0 && <span aria-hidden="true"> · </span>}<span className="pr-credit-l">{c.label}:</span> <b><CreditLink name={c.value} /></b></span>))}</span>
                    )}
                  {e.tags.length > 0 && (
                    <div className="pr-tagrow pr-lrow-tags">{e.tags.map((t) => (
                      <button type="button" key={t} className={`pr-tag${tags.includes(t) ? ' on' : ''}${(e.videoTags ?? []).includes(t) && !(e.ownTags ?? []).includes(t) ? ' inh' : ''}`} aria-pressed={tags.includes(t)} onClick={() => toggleTag(t)}
                        title={(e.videoTags ?? []).includes(t) && !(e.ownTags ?? []).includes(t) ? `From the video — filter by #${t}` : `Filter by #${t}`}>#{t}</button>))}</div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </main>
  );
}
