import { ScoreButtons, useScoreDisplay } from './ScoreDisplay';
import { ScoreReader } from './ScoreReader';
import { useScoreHistory } from './useScoreHistory';
import { ScoreEditor, type Instrument } from './ScoreEditor';
import { useAnchoredDialog } from './useAnchoredDialog';
import { ShelfVideoOptions } from './ShelfVideoOptions';
import { VideoCredits, shelfUrl } from './CreditLink';
import { LoopStar } from './LoopStar';
import { OpenVideoForm } from './OpenVideoForm';
import { practiceNav as nav } from './videoNavigation';
export { practiceNav } from './videoNavigation';
import { CompactVideoButton, useCompactVideo } from './CompactVideo';
import { PracticeActionIcon } from './PracticeActionIcon';
import { ListDestination } from './ListDestination';
import { PracticeNav } from './PracticeNav';
import { PracticeLists } from './PracticeLists';
import { ShareButton } from './ShareVideo';
import { SharedLibrary } from './ShareLibrary';
import { BackupControls } from './BackupControls';
import { namespace, routeSearch } from '../../shared/deployment';
import { isPitched, type ScoreNote } from '../../shared/score';
import './practice.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  clampView, fmtTime, fullView, isPoint, currentItemId, saveIntent, rangeComplete, recallOrder, routeKey, watchUrl, thumbnailUrl,
  type PracticeVideo, type PracticeLoop, type ShelfItem, type View,
} from '../../shared/practice';
import { artistSuggestions, hasLoopScore, libraryUrl, sameName, unionTags, type LibraryEntry, type TagCount } from '../../shared/practiceLibrary';
import { practiceApi } from './api';
import { Library, libraryLinkFor, libraryStats } from './Library';
import { TagInput } from './TagInput';
import { latestOnly } from './tagSync';
import type { LibraryEngine } from './players';
import { TimeField } from './TimeField';
import { Timeline } from './Timeline';
import { useThemeAttrs } from './theme';
import { usePracticeSession } from './usePracticeSession';

const emptyScore: ScoreNote[] = [];

/** `#/` = landing; `#/video/<videoId>` = the player. `?sim=1` swaps in the simulated player (tests only). */
export function PracticePage({ videoId, navigate, route }: { route?: string; videoId: string | null; navigate: (p: string) => void }) {
  if (route?.startsWith('#/practice-video/') || route?.startsWith('#/assignment/')) return <PracticeLists key={route} route={route}/>;
  if (route && /^#\/lists(?:[/?]|$)/.test(route)) return <PracticeLists key={route} route={route}/>;
  if (route && /^#[sz][0-9]/.test(route)) return <SharedLibrary key={route} route={route} renderVideo={(snapshot, actions) => <PlayerView videoId={snapshot.videoId} snapshot={snapshot} shareActions={actions} navigate={navigate} />} />;
  if (videoId === LIBRARY_ID) return <Library key={route} navigate={navigate} Player={PlayerView} />;   // `library` is not an 11-character video id, so it can never collide with one
  return videoId ? <PlayerView key={route ?? videoId} videoId={videoId} navigate={navigate} /> : <Landing navigate={navigate} params={new URLSearchParams(route?.split('?')[1])} />;
}
export const LIBRARY_ID = 'library';
const instrumentKey = namespace + 'score-entry-instrument';

/** "2 loops · 1 bookmark" — zero parts are left out; "no loops yet" when both are zero. */
export function countsLabel(loops: number, points: number): string {
  const parts = [loops ? `${loops} loop${loops === 1 ? '' : 's'}` : '', points ? `${points} bookmark${points === 1 ? '' : 's'}` : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'nothing saved yet';
}

// ====================================================================== landing

const SearchIcon = () => (<svg className="pr-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M15.5 15.5 21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>);

const shelfSortOptions = [
  ['lastOpenedAt', 'Last opened'],
  ['createdAt', 'Added'],
  ['updatedAt', 'Updated'],
  ['youtubeDate', 'YouTube date'],
] as const;
const shelfSortKey = namespace + ':shelf:sort';
const shelfSort = (value: string | null) => shelfSortOptions.find(([key]) => key === value)?.[0] ?? 'lastOpenedAt';
const shelfTimestamp = (date?: string) => date ? Date.parse(date) : -Infinity;

function Landing({ navigate, params }: { navigate: (p: string) => void; params: URLSearchParams }) {
  const [shelf, setShelf] = useState<ShelfItem[] | null>(null);
  const [shelfError, setShelfError] = useState('');
  const [lib, setLib] = useState<LibraryEntry[] | null>(null);
  const [libQ, setLibQ] = useState('');
  const [sort, setSort] = useState(() => {
    try { return shelfSort(localStorage.getItem(shelfSortKey) ?? sessionStorage.getItem(shelfSortKey)); }
    catch { return shelfSort(null); }
  });
  useEffect(() => {
    try { localStorage.setItem(shelfSortKey, sort); } catch { /* Sorting still works in memory. */ }
  }, [sort]);
  const credit = (params.get('credit') ?? params.get('channel') ?? '').trim();
  const search = params.get('search') ?? '';
  const shelfHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (credit) shelfHeading.current?.focus(); }, [credit]);
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtering = !!credit || terms.length > 0;
  const visibleVideos = (shelf ?? []).filter(video => {
    if (credit && !sameName(video.channel, credit) && !sameName(video.artist ?? '', credit)) return false;
    const text = [video.title, video.artist, video.channel, video.videoId].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
  // The shelf API supplies last-opened order, which is also the tie-break for dates.
  if (sort !== 'lastOpenedAt') {
    visibleVideos.sort((a, b) => shelfTimestamp(b[sort]) - shelfTimestamp(a[sort]) || 0);
  }
  function updateSearch(value: string) {
    const oldURL = location.href;
    history.replaceState(history.state, '', shelfUrl(credit, value));
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
  }
  const [allRecent, setAllRecent] = useState(false);
  useEffect(() => { practiceApi.library().then(setLib, () => setLib([])); }, []);
  const stats = libraryStats(lib ?? []);
  const counts = { loops: (lib ?? []).filter((e) => e.kind !== 'point').length, points: (lib ?? []).filter((e) => e.kind === 'point').length };

  const refresh = () => practiceApi.shelf().then(setShelf, (e: Error) => { setShelf([]); setShelfError(e.message); });
  useEffect(() => { void refresh(); document.title = 'LoopMe'; }, []);

  const refreshLibrary = () => { void refresh(); void practiceApi.library().then(setLib); };

  useEffect(() => { window.addEventListener('loopme-drive-applied',refreshLibrary); return () => window.removeEventListener('loopme-drive-applied',refreshLibrary); }, []);

  const themeAttrs = useThemeAttrs();
  return (
    <main className="pr pr-landing pr-home" {...themeAttrs}>
      <PracticeNav />
      <section className="pr-intro" aria-labelledby="pr-intro-title">
        <div><h2 id="pr-intro-title">One more time, at your tempo.</h2>
          <p>Slow down a YouTube lesson, loop the tricky bars, and save your place.</p>
          <nav className="pr-intro-links" aria-label="About LoopMe">
            <a href="#/demo">Watch the demo</a>
            <a href="https://github.com/tamirgal/loopme" target="_blank" rel="noreferrer">Open source on GitHub ↗</a>
          </nav>
        </div>
      <OpenVideoForm navigate={navigate} />

      </section>
      <div className="pr-home-workspace">
      <section className={shelf?.length ? "pr-recent populated" : "pr-recent"} aria-labelledby="pr-shelf-h">
        <h2 id="pr-shelf-h" tabIndex={-1} ref={shelfHeading}>Continue practicing</h2>
        {(!!shelf?.length || filtering) && <>
          <div className="pr-shelf-tools">
            <label className="pr-field">
              <SearchIcon />
              <input type="search" placeholder="Search videos" aria-label="Search saved videos"
                title="Search by title, performer or channel" value={search}
                onChange={event => updateSearch(event.target.value)} />
            </label>
            <div className="pr-lib-sort pr-shelf-sort" role="group" aria-label="Sort videos, newest first">
              {shelfSortOptions.map(([key, label]) => (
                <button key={key} type="button" aria-pressed={sort === key} onClick={() => setSort(key)}>{label}</button>
              ))}
            </div>
          </div>
          {credit && <div className="pr-shelf-channel"><span>Performer or channel · <b>{credit}</b></span>
            <a href={shelfUrl('', search)} aria-label="Clear credit filter">Clear</a></div>}
        </>}
        {filtering && shelf && !shelfError && <p className="pr-fine" role="status">{visibleVideos.length
          ? `${visibleVideos.length} video${visibleVideos.length === 1 ? '' : 's'}` : 'No saved videos match.'}</p>}
        {shelf === null && <p className="pr-fine">Loading…</p>}
        {shelfError && <p className="pr-error" role="alert">Could not load your shelf: {shelfError}</p>}
        {shelf && shelf.length === 0 && !filtering && !shelfError && <p className="pr-fine" data-testid="shelf-empty">Nothing yet — videos you practice show up here with your place, speed and last loop.</p>}
        <ul className={allRecent || filtering ? "pr-shelf expanded" : "pr-shelf"} data-testid="shelf">
          {visibleVideos.map((s) => (
            <li key={s.videoId} className="pr-card">
              <div className="pr-card-main">
                <img src={s.thumbnail} alt="" loading="lazy" width={320} height={180} onError={e => {
                  e.currentTarget.classList.add('pr-thumbnail-fallback');
                  e.currentTarget.src = import.meta.env.BASE_URL + 'practice-favicon.svg';
                }} />
                <span className="pr-card-body">
                  <a href={nav(s.videoId)} className="pr-card-title pr-resume-link" aria-label={`Resume ${s.title}`}>{s.title}</a>
                  {(s.artist || s.channel) && <span className="pr-card-sub"><VideoCredits {...s} /></span>}
                  <span className="pr-card-resume">{s.speed}× · {countsLabel(s.loopCount, s.pointCount)}</span>
                  {s.lastLoopName && <span className="pr-card-loop">{s.lastKind === 'point' ? '⚑ Last bookmark' : '↻ Last loop'}: <b>{s.lastLoopName}</b></span>}
                  {s.noteSnippet && <span className="pr-card-note">“{s.noteSnippet}”</span>}
                </span>
                <strong className="pr-resume-action">{s.lastPositionMs >= 1000 ? `▶ Resume at ${fmtTime(s.lastPositionMs)}` : '▶ Start lesson'}</strong>
              </div>
              <ShelfVideoOptions video={s} onDateSaved={updated => setShelf(current => current?.map(video =>
                video.videoId === updated.videoId ? { ...video, youtubeDate: updated.youtubeDate, updatedAt: updated.updatedAt } : video
              ) ?? null)} onRemove={() => {
                if (confirm(`Remove “${s.title}” and its ${countsLabel(s.loopCount, s.pointCount)} from LoopMe?`))
                  void practiceApi.forget(s.videoId).then(refreshLibrary).catch(e => setShelfError(e.message));
              }} />
            </li>
          ))}
        </ul>
        {!filtering && (shelf?.length ?? 0) > 1 && <button className="pr-recent-toggle" aria-expanded={allRecent} onClick={() => setAllRecent(!allRecent)}>
          {allRecent ? 'Show one video' : `Show all ${shelf!.length} videos`}
        </button>}
      </section>
      <aside className="pr-home-library" aria-label="Library tools">
      <section className="pr-libcard" aria-labelledby="pr-lib-h" data-testid="library-card">
        <div className="pr-libhead">
          <h2 id="pr-lib-h">Loop library</h2>
          <button type="submit" form="pr-home-search" className="pr-browse" data-testid="open-library">{libQ.trim() ? 'Search' : 'Browse'} →</button>
        </div>
          <p className="pr-counts" data-testid="library-counts">
            {lib === null ? 'Loading…' : stats.items === 0 ? 'Nothing saved yet — press M in a video’s player to save a loop or bookmark.'
              : `${countsLabel(counts.loops, counts.points)} · ${stats.videos} video${stats.videos === 1 ? '' : 's'}`}
          </p>
        <form id="pr-home-search" className="pr-libsearch" onSubmit={(e) => { e.preventDefault(); navigate(libraryLinkFor({ q: libQ })); }} role="search">
          <label className="pr-sr" htmlFor="pr-lib-q">Search saved loops and bookmarks</label>
          <div className="pr-open-row">
            <span className="pr-field">
              <SearchIcon />
              <input id="pr-lib-q" type="search" autoComplete="off" placeholder="Search your loops" enterKeyHint="search" value={libQ} onChange={(e) => setLibQ(e.target.value)} />
            </span>
          </div>
        </form>
        {stats.topTags.length > 0 && (
          <p className="pr-tagrow" aria-label="Popular tags">{stats.topTags.map((t) => (
            <a key={t} className="pr-tag" href={libraryUrl({ tags: [t] })} onClick={(e) => { e.preventDefault(); navigate(libraryLinkFor({ tags: [t] })); }}>#{t}</a>))}</p>
        )}
      </section>
      <BackupControls onRestore={refreshLibrary} />
      </aside>
      </div>
    </main>
  );
}

// ====================================================================== player

/** A request from the Loop library: play THIS saved item. `nonce` makes a repeat of the same item a new request. */
export interface Audition { loopId: string; startMs: number; nonce: number; play: boolean; }
/** What the player is actually doing for the audition it has APPLIED. `loading` = the request has not landed yet. */
export type PlaybackState = 'loading' | 'playing' | 'paused' | 'ended' | 'error' | 'blocked';
export interface PlayerViewProps { snapshot?: PracticeVideo; shareActions?: React.ReactNode; videoId: string | null; engine?: LibraryEngine | null; navigate: (p: string) => void; embedded?: boolean; audition?: Audition | null; onMissing?: () => void; onPlayback?: (nonce: number, state: PlaybackState) => void; }

/**
 * The player page. `embedded` is the Loop library's use of it: same player, loop engine and transport, but no page
 * header, no side panels and no saving/recall-by-digit (the library list is the list) — and `audition` drives it.
 */
function PlayerView({ snapshot, shareActions, videoId: videoIdOrNull, engine = null, navigate, embedded = false, audition = null, onMissing, onPlayback }: PlayerViewProps) {
  const videoId = videoIdOrNull ?? '';
  const videoSize = useCompactVideo();
  const mirrorKey = namespace + ':mirror:' + videoId;
  const [mirrored, setMirrored] = useState(false);
  useLayoutEffect(() => {
    if (snapshot) return;
    try { setMirrored(localStorage.getItem(mirrorKey) === '1'); }
    catch { setMirrored(false); }
  }, [mirrorKey]);
  function toggleMirror() {
    const next = !mirrored;
    setMirrored(next);
    if (snapshot) return;
    try {
      if (next) localStorage.setItem(mirrorKey, '1');
      else localStorage.removeItem(mirrorKey);
    } catch { /* The toggle still works when browser storage is unavailable. */ }
  }
  const themeAttrs = useThemeAttrs();
  const q = useMemo(() => new URLSearchParams(routeSearch()), []);
  const initialStart = useRef(audition?.startMs ?? null);   // fixed at mount: a later audition must never re-open (re-load) the record
  const simDur = q.get('sim') ? Math.max(5, Number(q.get('dur') ?? 240)) * 1000 : 0;
  const failWith = (q.get('fail') as 'blocked' | 'unavailable' | 'network' | null) ?? undefined;
  const t = q.get('t');
  const linkedMs = t !== null && /^\d+(?:\.\d{1,3})?$/.test(t) && Number.isSafeInteger(Math.round(Number(t)*1000)) ? Math.round(Number(t)*1000) : null;
  const s = usePracticeSession({
    videoId: videoIdOrNull, engine, snapshot,
    sim: simDur ? { durationMs: simDur, failWith } : null,
    startOverrideMs: initialStart.current ?? linkedMs,
  });
  const [showVideoDetails, setShowVideoDetails] = useState(false);
  const [lib, setLib] = useState<LibraryEntry[]>([]);
  useEffect(() => {
    if (showVideoDetails && !embedded && !snapshot) practiceApi.library().then(setLib, () => undefined);
  }, [showVideoDetails, embedded, snapshot]);
  // The shared tag vocabulary (video + item tags of EVERY video, incl. videos with no items) feeds both tag editors.
  const [vocab, setVocab] = useState<TagCount[]>([]);
  // Only the LATEST read may land (a slower, older read must not overwrite a newer one), and a read is re-issued after every
  // CONFIRMED tag write (`tagsEpoch`) — never on a timer.
  const refreshVocab = useMemo(() => (embedded || snapshot ? () => undefined : latestOnly(() => practiceApi.tags(), setVocab)), [embedded, snapshot]);
  useEffect(() => { refreshVocab(); }, [refreshVocab, s.editingId, s.video?.videoId, s.tagsEpoch]);
  const videoTags = (s.video?.tags ?? []).slice().sort();
  // ?edit=<loopId> (from the Loop library): open that item's editor once the record has loaded.
  const editWanted = q.get('edit');
  const [showPassages, setShowPassages] = useState(true);
  useEffect(() => { if (!embedded && editWanted && s.loops.some((l) => l.id === editWanted)) s.setEditingId(editWanted); }, [editWanted, embedded, s.video?.videoId]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Loop library audition: the LATEST request only, applied once, when this video's player is ready
  const auditioned = useRef(0);
  const [applied, setApplied] = useState(0);   // the nonce of the last audition handled (state, so reports re-run when it lands)
  const recallRef = useRef(s.recall); recallRef.current = s.recall;
  useEffect(() => {
    if (!audition || !videoIdOrNull || audition.nonce === auditioned.current) return;
    if (s.player.status === 'loading' || !s.video || s.video.videoId !== videoIdOrNull) return;   // wait (for THIS video's record and player): re-runs when they settle
    auditioned.current = audition.nonce; setApplied(audition.nonce);
    const l = s.loops.find((x) => x.id === audition.loopId);
    if (!l) { onMissing?.(); return; }
    // With the persistent engine the library has already sent the player (loadVideoById/seek) from the click itself.
    if (s.player.status === 'ready') recallRef.current(l, audition.play, !!engine && !simDur && l.startMs === audition.startMs);
  }, [audition, s.player.status, s.loops, s.video]); // eslint-disable-line react-hooks/exhaustive-deps
  const wrap = useRef<HTMLDivElement>(null);
  const [viewState, setViewState] = useState<View | null>(null);   // null = whole video
  // ---- keyboard: one window listener, routed by the pure `routeKey`
  const [editorVideo, setEditorVideo] = useState<string | null>(null);
  const [instrument, setInstrument] = useState<Instrument | null>(null);
  function rememberInstrument(next: Instrument) {
    setInstrument(next);
    try { localStorage.setItem(instrumentKey, next); } catch { /* Keep the choice for this session. */ }
  }
  const editorVideoToggle = useRef<(() => void) | null>(null);
  const togglePlayback = () => (editorVideoToggle.current ?? s.togglePlay)();
  const [stackScore, setStackScore] = useState(() => window.matchMedia('(max-width: 1000px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 1000px)');
    const update = () => setStackScore(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  function closeEditor() {
    setEditorVideo(null);
    requestAnimationFrame(() => wrap.current?.querySelector<HTMLButtonElement>('[data-score-entry]')?.focus());
  }
  const dispatchRef = useRef(s.dispatch); dispatchRef.current = s.dispatch;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (editorVideo && e.key === 'Escape' && el?.closest('.sc-panel')) {
        e.preventDefault();
        closeEditor();
        return;
      }
      const action = routeKey(e, {
        tag: el?.tagName ?? 'body', role: el?.getAttribute?.('role'), editable: !!el?.isContentEditable,
        type: el instanceof HTMLInputElement ? el.type : null,
      });
      if (!action) return;
      if (snapshot && action.type === 'save') return;
      if (embedded && (action.type === 'recall' || action.type === 'save')) return;   // the library list is the list; saving belongs to the full player
      e.preventDefault();
      if (action.type === 'toggle' && editorVideoToggle.current) editorVideoToggle.current();
      else dispatchRef.current(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [embedded, snapshot, editorVideo]);
  // The YouTube iframe takes keyboard focus on click and then swallows every key. Reclaim it on
  // the next tick (the click itself has already been delivered to the player).
  useEffect(() => {
    const reclaim = () => window.setTimeout(() => { if (document.activeElement?.tagName === 'IFRAME') { (document.activeElement as HTMLElement).blur(); window.focus(); wrap.current?.focus({ preventScroll: true }); } }, 0);
    window.addEventListener('blur', reclaim);
    return () => window.removeEventListener('blur', reclaim);
  }, []);

  // ---- report what the player REALLY does, tagged with the audition it belongs to (the library ignores any other nonce)
  const atEnd = s.durationMs > 0 && s.posMs >= s.durationMs - 250;
  const reported: PlaybackState = s.player.status === 'error' ? 'error' : s.player.status === 'loading' ? 'loading' : s.playing ? 'playing' : s.autoplayBlocked ? 'blocked' : atEnd ? 'ended' : 'paused';
  useEffect(() => {
    if (audition && applied === audition.nonce) onPlayback?.(audition.nonce, reported);
  }, [audition?.nonce, applied, reported]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = s.video?.title || videoId || 'LoopMe';
  const channel = s.video?.channel || '';
  useEffect(() => { if (!embedded) document.title = title + ' — LoopMe'; }, [title, embedded]);
  const ordered = useMemo(() => recallOrder(s.loops), [s.loops]);
  const currentId = currentItemId(s.loops, s.range, s.selectedId);
  const passage = ordered.find((item) => item.id === currentId);
  const scorable = passage && passage.endMs !== null && !passage.id.startsWith('tmp-') ? passage : null;
  const editingScore = !!scorable && !snapshot && editorVideo === videoId;
  const scoreHistory = useScoreHistory(editorVideo, scorable?.id ?? '',
    changes => s.writeScoreChanges(scorable!.id, changes));
  const scoredLoops = useMemo(() => ordered.filter(hasLoopScore), [ordered]);
  const selectedLoop = embedded ? ordered.find(loop => loop.id === audition?.loopId && loop.endMs !== null) : scorable;
  const previewLoop = selectedLoop ?? scoredLoops.find(loop => s.posMs >= loop.startMs && s.posMs < loop.endMs!);
  const hasScore = selectedLoop ? hasLoopScore(selectedLoop) : scoredLoops.length > 0;
  const hasTab = !!previewLoop?.score?.some(note => isPitched(note) && note.string !== undefined);
  const controls = useScoreDisplay(videoId, previewLoop?.id, hasScore, hasTab);
  const [draft, setDraft] = useState({ loopId: '', ms: 0 });
  const draftPosition = scorable?.id === draft.loopId ? draft.ms : scorable?.startMs ?? 0;
  const playerReady = s.player.status === 'ready';
  function seekInEditor(ms: number) {
    if (!scorable) return;
    setDraft({ loopId: scorable.id, ms });
    if (playerReady) {
      s.adapter.current?.pause();
      s.seek(ms);
    }
  }
  const awaitingPlayer = useRef(false);
  useEffect(() => {
    if (editingScore && playerReady && awaitingPlayer.current) {
      awaitingPlayer.current = false;
      if (s.adapter.current?.isPlaying()) s.adapter.current.pause();
      s.seek(draftPosition);
    }
  }, [editingScore, playerReady, draftPosition, s.seek, s.adapter]);
  function openEditor() {
    if (!scorable) return;
    const time = playerReady ? Math.round(s.currentMs.current()) : s.posMs;
    const target = time < scorable.startMs || time >= scorable.endMs! ? scorable.startMs : time;
    awaitingPlayer.current = !playerReady;
    setDraft({loopId: scorable.id, ms: target});
    if (playerReady) {
      if (s.adapter.current?.isPlaying()) s.adapter.current.pause();
      if (time !== target) s.seek(target);
    }
    controls.setOpen(false);
    let next = instrument ?? (scorable.score?.length ? 'Staff' : 'Guitar');
    try {
      const saved = localStorage.getItem(instrumentKey);
      if (saved === 'Guitar' || saved === 'Piano' || saved === 'Staff') next = saved;
    } catch { /* Use the current choice when storage is unavailable. */ }
    rememberInstrument(next);
    setEditorVideo(videoId);
    requestAnimationFrame(() => wrap.current?.querySelector<HTMLSelectElement>('.sc-loop-choice')?.focus());
  }
  useEffect(() => { setEditorVideo(null); awaitingPlayer.current = false; }, [videoId]);
  useEffect(() => { controls.setOpen(false); }, [videoId, currentId]);
  const slotOf = (l: PracticeLoop) => ordered.findIndex((x) => x.id === l.id) + 1;
  const blocked = s.player.status === 'error';
  const intent = saveIntent(s.range);
  const [moreSave, setMoreSave] = useState(false);
  useEffect(() => setMoreSave(false), [intent, videoId]);
  const saveLabel = intent === 'loop' ? 'Save loop' : intent === 'point-at-a' ? 'Save bookmark at A' : 'Save bookmark';
  const saveTip = intent === 'loop' ? 'saves the A to B range as a loop' : intent === 'point-at-a' ? 'only A is set, so it saves a bookmark at A' : 'saves a bookmark at the current position';
  const hereLabel = intent === 'point-at-a' ? 'Save bookmark here' : 'Save bookmark';
  const view = viewState ? clampView(viewState, s.durationMs) : fullView(s.durationMs);

  const skimControls = (
    <span className="pr-skim" role="group" aria-label="Skim">
      <button onClick={() => s.dispatch({ type: 'skim', ms: -5000 })} disabled={blocked} aria-label="Back 5 seconds" title="Back 5 seconds (←)">← 5s</button>
      <button onClick={() => s.dispatch({ type: 'skim', ms: 5000 })} disabled={blocked} aria-label="Forward 5 seconds" title="Forward 5 seconds (→)">5s →</button>
    </span>
  );
  if (s.loadError) return (
    <main className="pr" {...themeAttrs}>
      <PracticeNav /><p className="pr-error" role="alert">Could not open this video: {s.loadError}</p></main>
  );

  const artist = s.video?.artist ?? '';
  const credits = <VideoCredits artist={artist} channel={channel} />;
  // The item to hand back: what the working range says, else the one the library sent us to edit (the range may not have been persisted yet).
  const libItem = currentId ?? (editWanted && s.loops.some((l) => l.id === editWanted) ? editWanted : null);
  const libHref = libraryLinkFor({ videoId, loopId: libItem }, true);
  const Root = embedded ? 'div' : 'main';
  const placement = controls.display.placement;
  const scoreButtons = videoIdOrNull &&
    <ScoreButtons controls={controls} edit={snapshot ? undefined : editingScore ? closeEditor : openEditor}
      canEdit={!!scorable} editing={editingScore} hasScore={hasScore} stackedBeside={stackScore || embedded} />;
  const notes = previewLoop?.score ?? emptyScore;
  const selectedViews = notes.length ? controls.display.views
    : controls.display.views.filter(view => view === 'Fretboard' || view === 'Piano');
  const multipleViews = selectedViews.length > 1;
  const alignNotation = selectedViews.includes('Staff') && selectedViews.includes('Guitar tab');
  const scoreSource = embedded && previewLoop && hasLoopScore(previewLoop) ? (
    <div className="pr-library-score-source" data-testid="library-score-source">
      <strong>Score · {previewLoop.name}</strong>
      <span>{fmtTime(previewLoop.startMs, true)} – {fmtTime(previewLoop.endMs!, true)}</span>
    </div>
  ) : null;
  let reader: React.ReactNode;
  if (videoIdOrNull && controls.display.visible) {
    if (selectedViews.length && (notes.length > 0 || !embedded && !hasScore)) {
      const readers = selectedViews.map(view => (
        <ScoreReader key={(previewLoop?.id ?? videoId) + ':' + view} notes={notes}
          position={editingScore && !playerReady ? draftPosition : s.posMs}
          start={previewLoop?.startMs ?? 0} end={previewLoop?.endMs ?? s.durationMs}
          view={view} alignNotation={alignNotation && (view === 'Staff' || view === 'Guitar tab')}
          label={multipleViews ? view + ' score' : undefined}
          beside={placement === 'Beside'} seek={editingScore ? seekInEditor : ms => { if (playerReady) s.seek(ms); }} />
      ));
      reader = multipleViews
        ? <section className="score-view-stack" aria-label="Playback score">{scoreSource}{readers}</section>
        : scoreSource ? <div className="score-view-stack">{scoreSource}{readers[0]}</div> : readers[0];
    } else {
      reader = <section className="score-reader sc-sheet-reader score-empty" aria-label="Playback score">
        <div aria-hidden="true" className="score-empty-staff" />
        <span>{!selectedLoop && hasScore ? 'No score at this position' : selectedLoop || snapshot ? 'No score yet' : 'Save a loop to start a score'}</span>
      </section>;
    }
  }
  const readerUnderVideo = placement === 'Under' || placement === 'Beside' && (stackScore || embedded);
  return (
    <Root data-practice-tools data-score-mode={editingScore ? 'edit' : undefined} className={`pr pr-player${embedded ? ' embedded' : ''}`} {...themeAttrs} ref={wrap as React.RefObject<HTMLDivElement>} tabIndex={-1}>
      {embedded && videoIdOrNull &&
        <header className="pr-embed-top">
          {scoreButtons}
          <div className="pr-titles"><h2 title={title}>{title}</h2>{(artist || channel) && <span className="pr-channel">{credits}</span>}</div>
          <a className="pr-yt" href={nav(videoId, null, currentId)} onClick={(e) => { e.preventDefault(); navigate(nav(videoId, posRound(s.posMs), currentId)); }}>Edit in full player →</a>
          <a className="pr-yt" href={watchUrl(videoId)} target="_blank" rel="noreferrer">YouTube ↗</a>
        </header>
      }
      {!embedded && <PracticeNav libraryHref={snapshot ? undefined : libHref} />}
      {shareActions}
      {simDur > 0 && !embedded && <p className="pr-sim" role="status">Simulated player (?sim=1) — a test clock, not YouTube.</p>}

      <div className="pr-layout">
        <section className="pr-stage" data-compact={!embedded && videoSize.compact || undefined} aria-label="Player">
          {!embedded && <header className="pr-session-heading">
            <div className="pr-session-kind">{passage ? (isPoint(passage) ? 'Bookmark' : 'Loop') : 'Practice session'}
              {passage && <span> · {fmtTime(passage.startMs, true)}{passage.endMs !== null && ` – ${fmtTime(passage.endMs, true)}`}</span>}
            </div>
            <h1>{passage?.name || title}</h1>
            {passage?.name && <p className="pr-session-source">{title}</p>}
            <div className="pr-session-credits">
              {(artist || channel) && <span className="pr-channel" data-testid="player-artist">{credits}</span>}
            </div>
            <div className="pr-session-share">
              {passage && !snapshot && !passage.id.startsWith('tmp-') && !isPoint(passage) &&
                <ListDestination compact key={'list-' + passage.id} label="Add to list" items={[{ key: videoId + ':' + passage.id, name: passage.name }]} />}
              {passage && s.video && <ShareButton compact key={passage.id} videoId={videoId} video={{ ...s.video, loops: s.loops }} passage={passage}
                actionLabel={isPoint(passage) ? 'current bookmark' : 'current loop'} />}
              <a className="pr-session-youtube" href={watchUrl(videoId)} target="_blank" rel="noreferrer"
                aria-label="Open on YouTube (opens in a new tab)" title="Open on YouTube (opens in a new tab)">
                <PracticeActionIcon name="youtube" />
              </a>
              {scoreButtons}
            </div>
          </header>}
          <div className="pr-video">
            <div ref={s.hostRef} className={mirrored ? "pr-video-host mirrored" : "pr-video-host"} data-testid="video-host" />
            {embedded && !videoIdOrNull && <div className="pr-overlay pr-lib-empty" data-testid="lib-empty-player"><p>Choose a loop or bookmark to play</p></div>}
            {videoIdOrNull && s.player.status === 'loading' && <div className="pr-overlay sc-loading" role="status">{hasScore && !simDur && <img src={thumbnailUrl(videoId)} alt="" />}<span>Loading player…</span></div>}
            {s.player.status === 'error' && (
              <div className="pr-overlay pr-blocked" role="alert" data-testid="player-error">
                <b>{s.player.kind === 'blocked' ? 'This video can’t be played here' : s.player.kind === 'network' ? 'Player unavailable' : 'Video unavailable'}</b>
                <span>{s.player.message}</span>
                <a className="pr-primary" href={watchUrl(videoId)} target="_blank" rel="noreferrer">Watch on YouTube ↗</a>
                <span className="pr-fine">Your saved loops are still here.</span>
              </div>
            )}
            {placement === 'On video' && reader}
          </div>
          {readerUnderVideo && !(embedded && stackScore) && reader}
          {s.autoplayBlocked && !s.playing && s.player.status === 'ready' && (
            <p className="pr-fine" role="status" data-testid="autoplay-blocked">
              Tap Play inside the YouTube video to start playback.
            </p>
          )}
          <div className="pr-controls pr-transport" role="group" aria-label="Playback">
            <div className="pr-playback-buttons">
              <button onClick={togglePlayback} disabled={!playerReady} className="pr-primary pr-play"
                aria-label={s.playing ? 'Pause' : 'Play'} title={s.playing ? 'Pause (Space)' : 'Play (Space)'} data-testid="play">
                <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                  <path d={s.playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M6 3.5v17l14-8.5z'} />
                </svg>
              </button>
              <button onClick={() => s.dispatch({ type: 'restartA' })} disabled={s.range.startMs === null || s.player.status !== 'ready'}
                data-testid="restart-a" aria-label="Restart from A (R)" title="Restart from A (R)">
                <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 3v5h5M3.5 8a9 9 0 1 1-.3 7M9 16l3-8 3 8M10 13.5h4" />
                </svg>
              </button>
              <button onClick={s.restartFromB} disabled={s.range.endMs === null || s.player.status !== 'ready'}
                aria-label="Restart from B" title="Play from B and use it as the next A marker">
                <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 3v5h-5M20.5 8a9 9 0 1 0 .3 7M10 8h2.5a2 2 0 0 1 0 4H10m0-4v8h2.8a2 2 0 0 0 0-4H10" />
                </svg>
              </button>
            </div>
            <button type="button" className="pr-mirror" aria-label="Mirror video" aria-pressed={mirrored}
              title="Mirror video horizontally" disabled={!videoId} onClick={toggleMirror}>
              <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
                <path d="M12 2v20" strokeDasharray="3 2" /><path d="M3 18l6-12v12zM21 18L15 6v12z" />
              </svg><span>Mirror</span>
            </button>
            {!embedded && <CompactVideoButton {...videoSize} />}
            {skimControls}
            <div className="pr-rate" role="group" aria-label="Playback speed">
              <button type="button" aria-label="Slower" title="Decrease playback speed"
                disabled={s.player.status !== 'ready' || !s.rates.some(r => r < s.rate)} onClick={() => s.stepSpeed(-1)}>−</button>
              <label className="pr-rate-picker">
                <span aria-hidden="true">Speed</span>
                <select aria-label="Playback speed" value={s.rate} onChange={(e) => s.setSpeed(Number(e.target.value))}
                  disabled={s.player.status !== 'ready'} data-testid="speed">
                  {s.rates.map((r) => <option key={r} value={r}>{r}×</option>)}
                </select>
                <svg aria-hidden="true" width="10" height="10" viewBox="0 0 12 12" fill="none">
                  <path d="m3 4.5 3 3 3-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </label>
              <button type="button" aria-label="Faster" title="Increase playback speed"
                disabled={s.player.status !== 'ready' || !s.rates.some(r => r > s.rate)} onClick={() => s.stepSpeed(1)}>+</button>
            </div>
          </div>
          {readerUnderVideo && embedded && stackScore && reader}
          {editingScore && scorable && instrument && <section className="sc-panel" aria-label="Free-time score"
            onKeyDown={e => { if (e.key !== 'Escape' && !/^[1-9]$/.test(e.key)) e.stopPropagation(); }}>
            <header className="sc-editor-heading">
              <h2>Score editor</h2>
              <select className="sc-loop-choice" aria-label="Loop to edit" value={scorable.id}
                onChange={e => {
                  const next = ordered.find(item => item.id === e.target.value);
                  if (next) s.recall(next, false);
                }}>
                {ordered.filter(item => item.endMs !== null && !item.id.startsWith('tmp-')).map(item =>
                  <option key={item.id} value={item.id}>{item.name} · {fmtTime(item.startMs, true)}</option>)}
              </select>
            </header>
            <ScoreEditor videoToggleRef={editorVideoToggle} key={videoId + scorable.id} instrument={instrument} setInstrument={rememberInstrument}
            loop={scorable} pos={playerReady ? s.posMs : draftPosition} playing={s.playing} position={() => playerReady ? s.currentMs.current() : draftPosition}
            seek={seekInEditor}
            history={scoreHistory}
            transport={{ ready: playerReady, rate: s.rate, rates: s.rates, setRate: s.setSpeed,
              play: ms => s.seek(ms, true), pause: () => s.adapter.current?.pause() }} />
          </section>}
          <Timeline durationMs={s.durationMs} posMs={s.posMs} range={s.range} chapters={[]} activeIdx={-1}
            view={view} onView={setViewState} onSeek={s.seek} onRange={s.setRange} pins={s.loops.filter(isPoint).map((l) => l.startMs)}
            timingFields={<>
            <div className="pr-mobile-skim">{skimControls}</div>
              <div className="pr-abfields" role="group" aria-label="Loop start and end — type a time">
                <TimeField label="A (start)" testId="a-field" valueMs={s.range.startMs} placeholder="not set" onCommit={(t) => s.commitEndpoint('start', t)} />
                <TimeField label="B (end)" testId="b-field" valueMs={s.range.endMs} placeholder="not set" onCommit={(t) => s.commitEndpoint('end', t)} />
                <span className="pr-fine pr-ab-len" data-testid="ab-length">{rangeComplete(s.range) ? `${(((s.range.endMs as number) - (s.range.startMs as number)) / 1000).toFixed(2)} s` : 'Type a time, or press [ and ]'}</span>
              </div>

            <button onClick={s.clearRange} disabled={s.range.startMs === null}>Clear range</button>
          </>}>
            <div className="pr-controls pr-loop-actions" role="group" aria-label="Loop controls">
              <span className="pr-group" role="group" aria-label="Loop range">
                <button onClick={s.setA} disabled={blocked} data-testid="set-a">Set A<kbd>[</kbd></button>
                <button onClick={s.setB} disabled={blocked} data-testid="set-b">Set B<kbd>]</kbd></button>
                <button onClick={s.toggleLoop} aria-pressed={s.range.enabled && rangeComplete(s.range)} className={s.range.enabled && rangeComplete(s.range) ? 'on' : ''} data-testid="loop-toggle">
                  Loop {s.range.enabled && rangeComplete(s.range) ? 'on' : 'off'}<kbd>L</kbd></button>
              </span>
              {!embedded && !snapshot && <div className="pr-savegroup" role="group" aria-label="Save">
                <button onClick={() => { setMoreSave(false); void s.saveLoop(); }} className="pr-save" data-testid="save-loop"
                  aria-label={`${saveLabel} (M)`} title={`${saveLabel} (M) — ${saveTip}`}>
                  {intent === 'point-at-a' ? 'Save at A' : saveLabel}<kbd>M</kbd></button>
                {intent !== 'point-here' && <button type="button" className="pr-save-options" aria-label="More save options"
                  aria-expanded={moreSave} onClick={() => setMoreSave(!moreSave)}>▾</button>}
              </div>}
              {!embedded && moreSave && intent !== 'point-here' && <div className="pr-save-extra">
                <button onClick={() => { setMoreSave(false); void s.bookmarkHere(); }} data-testid="bookmark-here" disabled={blocked}
                  aria-label={hereLabel}>{hereLabel}</button>
              </div>}
            </div>
          </Timeline>
          {!embedded && linkedMs !== null && s.video && <button onClick={() => void s.bookmarkLinked(linkedMs)}>Save linked instant · {fmtTime(linkedMs, true)}</button>}
          {!embedded && <aside className="pr-shortcuts" aria-label="Keyboard shortcuts"><p className="pr-hints" data-testid="hints">
            <span><kbd>Space</kbd> play/pause</span><span><kbd>←</kbd><kbd>→</kbd> skim 5s (<kbd>Shift</kbd> 1s)</span>
            <span><kbd>[</kbd><kbd>]</kbd> set A / B</span>{!snapshot && <span><kbd>M</kbd> save loop or bookmark</span>}<span><kbd>1</kbd>–<kbd>9</kbd> recall loop or bookmark</span>
            <span><kbd>L</kbd> loop on/off</span><span><kbd>R</kbd> restart from A</span><span><kbd>-</kbd><kbd>=</kbd> speed</span>
            <span className="pr-fine">Shortcuts pause while you type in a name or note.</span>
          </p></aside>}
          <p className="pr-status" role="status" aria-live="polite" data-testid="status">{s.message}</p>
        </section>

        {!embedded && <aside className={`pr-side${placement === 'Beside' && reader && !stackScore ? ' pr-side-with-score' : ''}`}>
          {placement === 'Beside' && !stackScore && reader}
          <section className="pr-panel show" aria-label="Loops and bookmarks" data-testid="loops-panel">
            <div className="pr-panel-head pr-passages-head">
              <h2 className="pr-passages-title">Loops and bookmarks</h2>
              <button className="pr-passages-toggle" aria-expanded={showPassages} aria-controls="pr-passages" onClick={() => setShowPassages(!showPassages)}>
                Loops and bookmarks <span aria-hidden="true">{showPassages ? '▴' : '▾'}</span>
              </button>
              {!snapshot && ordered.some(l => !isPoint(l) && !l.id.startsWith('tmp-')) &&
                <a className="pr-practice-video" aria-label="Practice all loops" href={'#/practice-video/' + videoId}>
                  <span><svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.5v11L13 8z" /></svg>Practice all</span>
                </a>}
              {!snapshot && <button className="pr-tags-toggle" aria-label="Tags and artist for this video" title="Edit video tags and artist" aria-expanded={showVideoDetails}
                aria-controls="pr-video-details" onClick={() => setShowVideoDetails(!showVideoDetails)}>Tags</button>}
              {s.video && <ShareButton compact videoId={videoId} video={{ ...s.video, loops: s.loops }} />}
            </div>
            {!snapshot && <div id="pr-video-details" hidden={!showVideoDetails}>
              <ArtistField artist={artist} hints={artistSuggestions(lib, '', 40)} onCommit={s.setArtist} />
              <TagInput label="Video tags" inputLabel="Add a video tag" testId="video-tags" tags={videoTags} vocab={vocab}
                placeholder="Tag the whole video, then Enter" onChange={s.setVideoTags} />
              <p className="pr-fine" data-testid="video-tags-help">Applies to all passages in this video.</p>
            </div>}
              {!snapshot && (s.tagState.saving || s.tagState.dirty || s.tagState.error) && (
                <p className={s.tagState.error ? 'pr-error' : 'pr-fine'} role={s.tagState.error ? 'alert' : 'status'} data-testid="video-tags-state">
                  {s.tagState.error ? <>Video tags not saved yet ({s.tagState.error}). <button type="button" onClick={s.retryVideoTags}>Retry</button></> : 'Saving video tags…'}</p>)}
            {videoTags.length > 0 && <div className="pr-shared-video-tags" aria-label="Tags for all passages">
              <span>Video tags</span>
              {videoTags.map(tag => snapshot ? <span className="pr-passage-tag" key={tag}>{tag}</span> :
                <a key={tag} className="pr-passage-tag" href={libraryUrl({ tags: [tag] })}>{tag}</a>)}
            </div>}
            <div id="pr-passages" className={showPassages ? undefined : "pr-passages-folded"}>
              {snapshot && !s.loops.length && <p>No shared passages.</p>}
              {!snapshot && s.loops.length === 0 && <p className="pr-fine" data-testid="no-loops">Press <kbd>[</kbd> and <kbd>]</kbd> to mark a section, then <kbd>M</kbd> to save a loop — or press <kbd>M</kbd> alone (or <b>Save bookmark</b>) to keep a single moment. Loops can overlap.</p>}
              <ul className="pr-loops" data-testid="loops-list">
                {ordered.map((l) => (
                  <LoopRow readOnly={!!snapshot} key={l.id} loop={l} slot={slotOf(l)} active={currentId === l.id} editing={s.editingId === l.id} flash={s.flashId === l.id}
                    share={s.video && <ShareButton videoId={videoId} video={{ ...s.video, loops: s.loops }} passage={l} passageActions />}
                    playing={currentId === l.id && s.playing} playbackDisabled={s.player.status !== 'ready'}
                    onPlaybackClick={() => currentId === l.id ? togglePlayback() : s.recall(l, true)}
                    onSelect={() => s.recall(l, !!snapshot)} onEdit={(patch, immediate) => s.editLoop(l.id, patch, immediate)} onFlush={() => s.flushLoop(l.id)}
                    onTime={(which, text) => s.editLoopTime(l.id, which, text)}
                    onTag={(t) => navigate(libraryLinkFor({ tags: [t] }))} vocab={vocab} videoTags={videoTags}
                    onToggleEdit={() => s.setEditingId(s.editingId === l.id ? null : l.id)}
                    onDelete={() => { if (!l.notes.trim() || confirm(`Delete “${l.name}” and its note?`)) s.deleteLoop(l.id); }} />
                ))}
              </ul>
            </div>
          </section>
        </aside>}
      </div>
    </Root>
  );
}
const posRound = (ms: number) => Math.round(ms);

function InlinePassageName({ name, close, save }: {
  name: string; close: (restoreFocus: boolean) => void; save: (value: string) => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  async function finish(commit: boolean, restoreFocus = true) {
    const value = input.current?.value.trim();
    if (commit && value && value !== name) await save(value);
    close(restoreFocus);
  }
  return <span className="pr-name-tools" onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) finish(true, false);
  }}>
    <input autoFocus ref={input} className="pr-inline-name" aria-label="Passage name" defaultValue={name} maxLength={120}
      enterKeyHint="done" onFocus={e => e.currentTarget.select()} onKeyDown={e => {
        if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
        e.preventDefault(); e.stopPropagation(); finish(e.key === 'Enter');
      }} />
    <button type="button" aria-label="Save name" onClick={() => finish(true)}>✓</button>
    <button type="button" aria-label="Cancel rename" onClick={() => finish(false)}>×</button>
  </span>;
}

/**
 * One loop: a dense summary row (index · name · start→end · duration). Only the loop being EDITED opens its editor —
 * name, typed start/end, and the note ("Add a note…" when empty). Edits live in the session state, so closing or switching the
 * editor never loses a note.
 */
function LoopRow({ share, readOnly, loop, slot, active, playing, playbackDisabled, onPlaybackClick, editing, flash, onSelect, onEdit, onFlush, onTime, onToggleEdit, onDelete, onTag, vocab, videoTags }: {
  share: React.ReactNode; readOnly?: boolean; loop: PracticeLoop; slot: number; active: boolean; editing: boolean; flash: boolean;
  playing: boolean; playbackDisabled: boolean; onPlaybackClick: () => void;
  onTag: (t: string) => void; vocab: TagCount[]; videoTags: string[];
  onSelect: () => void; onEdit: (p: { name?: string; notes?: string; tags?: string[]; starred?: boolean }, immediate?: boolean) => void; onFlush: () => Promise<void>;
  onTime: (which: 'start' | 'end', text: string) => string | null; onToggleEdit: () => void; onDelete: () => void;
}) {
  const [name, setName] = useState(loop.name);
  const li = useRef<HTMLLIElement>(null);
  const actions = useRef<HTMLDialogElement>(null);
  const [renaming, setRenaming] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const titleButton = useRef<HTMLButtonElement>(null);
  const pointerType = useRef('');
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const renameFromTitle = useRef(false);
  useAnchoredDialog(actions, anchor);
  const displayedTags = unionTags(loop.tags).filter(tag => !videoTags.includes(tag));
  const point = isPoint(loop);
  const playbackLabel = `${playing ? 'Pause' : 'Play'} ${point ? 'bookmark' : 'loop'} “${loop.name}”`;
  useEffect(() => { setName(loop.name); }, [loop.name]);
  useEffect(() => { if (flash && !li.current?.closest('[data-score-mode=edit]')) li.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [flash]);
  useLayoutEffect(() => {
    const row = li.current;
    if (!editing || !row) return;
    const { top, bottom } = row.getBoundingClientRect();
    const header = row.closest('main')?.querySelector('.pr-top');
    const inset = (header && getComputedStyle(header).position === 'sticky' ? header.getBoundingClientRect().height : 0) + 8;
    if (top < inset || bottom > window.innerHeight) {
      // Reveal the entire form when it fits, or its beginning on a short screen.
      const offset = top < inset ? top - inset : Math.min(top - inset, bottom - window.innerHeight + 8);
      window.scrollBy(0, offset);
    }
  }, [editing]);
  const commitName = () => { const v = name.trim() || loop.name; setName(v); if (v !== loop.name) onEdit({ name: v }); onFlush(); };
  return (
    <li ref={li} className={`pr-loop${point ? ' point' : ''}${active ? ' active' : ''}${editing ? ' editing' : ''}${flash ? ' flash' : ''}`} data-testid="loop-row">
      <div className="pr-loop-head">
      <div className="pr-loop-summary">
        <button type="button" className="pr-row-play" disabled={playbackDisabled} onClick={onPlaybackClick}
          aria-label={playbackLabel} title={playbackLabel}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d={playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M6 3.5v17l14-8.5z'} />
          </svg>
        </button>
        <span className="pr-loop-title">
          {renaming && !readOnly ? <InlinePassageName name={loop.name} close={restoreFocus => {
            setRenaming(false);
            if (restoreFocus) requestAnimationFrame(() => (renameFromTitle.current ? titleButton : more).current?.focus({ preventScroll: true }));
          }} save={value => { onEdit({ name: value }); return onFlush(); }} /> : readOnly ? loop.name :
              <button type="button" className="pr-passage-name" ref={titleButton} title="Select passage · Double-click to rename"
                onPointerDown={e => { pointerType.current = e.pointerType; }}
                onClick={e => { if (e.detail <= 1) onSelect(); }}
                onDoubleClick={() => {
                  if (pointerType.current !== 'mouse') return;
                  renameFromTitle.current = true;
                  setRenaming(true);
                }}>{loop.name}</button>}
        </span>
      <button className="pr-loop-row" onClick={onSelect} aria-current={active ? 'true' : undefined}
        aria-label={point
          ? `Bookmark ${loop.name} at ${fmtTime(loop.startMs, true)}${slot <= 9 ? `, key ${slot}` : ''}`
          : `Loop ${loop.name}, ${fmtTime(loop.startMs, true)} to ${fmtTime(loop.endMs as number, true)}, ${(((loop.endMs as number) - loop.startMs) / 1000).toFixed(1)} seconds${slot <= 9 ? `, key ${slot}` : ''}`}
        title={point ? 'Go to this bookmark' : 'Loop this range'}>
        <span className="pr-loop-meta">
          <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d={point ? 'M6 3h12v18l-6-4-6 4z' : 'M4 11V9a3 3 0 0 1 3-3h12m-4-4 4 4-4 4M20 13v2a3 3 0 0 1-3 3H5m4 4-4-4 4-4'} />
          </svg>{point && <span>Bookmark ·</span>}
          <span className="pr-loop-times" data-kind={point ? 'point' : 'loop'}>
            <span className="pr-time">{fmtTime(loop.startMs, true)}</span>{!point && <>–<span className="pr-time">{fmtTime(loop.endMs as number, true)}</span></>}</span>
          {!point && <span className="pr-loop-dur">· {(((loop.endMs as number) - loop.startMs) / 1000).toFixed(1)}s</span>}
        </span>
      </button>
      </div>
      {!renaming && <>
        {!readOnly && <LoopStar kind={point ? 'bookmark' : 'loop'} name={loop.name} starred={!!loop.starred} toggle={() => onEdit({ starred: !loop.starred }, true)} />}
        {editing ? <button type="button" data-testid="loop-edit-toggle" onClick={onToggleEdit}>Done</button> :
          <button type="button" ref={more} className="pr-passage-more" aria-haspopup="dialog" aria-label={`More actions for ${loop.name}`}
            aria-expanded={!!anchor} onClick={e => {
              if (actions.current?.open) actions.current.close();
              else { setAnchor(e.currentTarget); actions.current?.show(); }
            }}>•••</button>}
      </>}
      <dialog ref={actions} className="pr-share-dialog pr-passage-dialog" aria-label={`Actions for ${loop.name}`}
        onClose={() => { if (!actions.current?.open) setAnchor(null); }}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === 'Escape') { actions.current?.close(); more.current?.focus({ preventScroll: true }); }
        }}>
        <header><h2>{loop.name}</h2><button type="button" aria-label="Close passage actions" onClick={() => actions.current?.close()}>×</button></header>
        {!readOnly && <>
          <button type="button" onClick={() => { actions.current?.close(); renameFromTitle.current = false; setRenaming(true); }}>Rename</button>
          {!editing && <button type="button" data-testid="loop-edit-toggle" onClick={() => { actions.current?.close(); onToggleEdit(); }}>Edit {point ? 'bookmark' : 'loop'}</button>}
        </>}
        {share}
      </dialog>
      </div>
      {readOnly && loop.notes && <p className="pr-fine">{loop.notes}</p>}
      {!editing && displayedTags.length > 0 && (
        <p className="pr-tagrow pr-loop-tags" aria-label="Passage tags">{displayedTags.map(t => readOnly
            ? <span className="pr-passage-tag" key={t}>{t}</span>
            : <a className="pr-passage-tag" key={t} href={libraryUrl({ tags: [t] })} onClick={e => { e.preventDefault(); onTag(t); }}
                title="Show everything tagged this in the Loop library" data-testid="loop-tag-link">{t}</a>)}</p>
      )}
      {editing && (
        <div className="pr-loop-editor" data-testid="loop-editor">
          <label className="pr-timefield wide"><span className="pr-tf-label">Name</span>
            <input className="pr-loop-name" aria-label="Loop name" value={name} maxLength={120} onChange={(e) => { setName(e.target.value); if (e.target.value.trim()) onEdit({ name: e.target.value }); }}
              onBlur={commitName} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setName(loop.name); e.currentTarget.blur(); } }} /></label>
          <div className="pr-loop-times-edit">
            <TimeField label={point ? 'At (A)' : 'Start (A)'} testId="loop-start" compact valueMs={loop.startMs} onCommit={(t) => onTime('start', t)} />
            <TimeField label="End (B) — optional" testId="loop-end" compact valueMs={loop.endMs} placeholder="none" onCommit={(t) => onTime('end', t)} />
          </div>
          {videoTags.length > 0 && (
            <div className="pr-tags" data-testid="inherited-tags">
              <span className="pr-tf-label">Inherited from the video (edit under “Tags”)</span>
              <div className="pr-tagrow" role="list">{videoTags.map((t) => <span key={t} role="listitem" className="pr-tag inh">#{t}</span>)}</div>
            </div>)}
          <TagInput label="Item tags" inputLabel={`Add a tag to ${loop.name}`} testId="tag-editor" tags={loop.tags ?? []} vocab={vocab} also={videoTags}
            placeholder="Add an item tag, then Enter" onChange={(tags) => onEdit({ tags }, true)} />
          <label className="pr-timefield wide"><span className="pr-tf-label">{loop.notes ? 'Note' : 'Add a note'}</span>
            <textarea className="pr-loop-notes" aria-label={`Notes for ${loop.name}`} placeholder="Add a note…" rows={loop.notes ? 3 : 2} value={loop.notes} maxLength={4000}
              onChange={(e) => onEdit({ notes: e.target.value })} onBlur={onFlush} /></label>
          <button className="pr-loop-del" onClick={onDelete} aria-label={`Delete ${loop.name}`}>{point ? 'Delete bookmark' : 'Delete loop'}</button>
        </div>
      )}
    </li>
  );
}

/** The performer of the whole video — distinct from the uploader, optional, with the artists already used as suggestions. */
function ArtistField({ artist, hints, onCommit }: { artist: string; hints: string[]; onCommit: (a: string) => void }) {
  const [v, setV] = useState(artist);
  useEffect(() => setV(artist), [artist]);
  const commit = () => { const n = v.replace(/\s+/g, ' ').trim(); setV(n); if (n !== artist) onCommit(n); };
  const id = useRef(`pr-artists-${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <label className="pr-timefield wide"><span className="pr-tf-label">Artist for this video</span>
      <input type="text" list={id} aria-label="Artist" data-testid="artist-input" value={v} maxLength={120} placeholder="e.g. Barry Harris" onChange={(e) => setV(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setV(artist); } }} />
      <datalist id={id}>{hints.map((h) => <option key={h} value={h} />)}</datalist>
    </label>
  );
}
