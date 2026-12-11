import { VideoCredits } from './CreditLink';
import { useYouTubeHost } from './youtubeHost';
import { CompactVideoButton, useCompactVideo } from './CompactVideo';
import { PracticeActionIcon } from './PracticeActionIcon';
import { PracticeNav } from './PracticeNav';
import { useEffect, useRef, useState } from 'react';
import { ListDestination } from './ListDestination';
import { Sheet } from './RoutineSheet';
import { deleteList, practiceApi } from './api';
import { useThemeAttrs } from './theme';
import { appendItems, changeList, readLists, ruleLabel, type Rule, type Routine } from './routines';
import { createLibraryEngine } from './players';
import { metronome } from './metronomeEngine';
import { RoutinePlayer, type Step } from './RoutinePlayer';
import { EMPTY_QUERY, entryOf, searchLibrary, type LibraryEntry } from '../../shared/practiceLibrary';
import { FALLBACK_RATES, fmtTime, isPoint, recallOrder } from '../../shared/practice';
import { namespace } from '../../shared/deployment';
import { ListShareControl } from './ListShareControl';
import { readRoutineLink, saveSharedRoutine, snapshotEntries } from './routineShare';
import './routines.css';

type Editor = { kind: 'delete' } | { kind: 'rename' } | { kind: 'name' } | { kind: 'add' } | { kind: 'rule'; key?: string };
function RuleForm({
  value,
  skipped,
  fallback,
  commit,
  close,
}: {
  value?: Rule;
  skipped?: boolean;
  fallback?: Rule;
  commit: (rule?: Rule, skipped?: boolean) => void;
  close: () => void;
}) {
  const [mode, setMode] = useState<Rule['mode'] | 'inherit' | 'skip'>(skipped ? 'skip' : value?.mode ?? 'inherit');
  const [n, setN] = useState(value && 'count' in value ? String(value.count) : '3');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (mode === 'skip') { commit(value, true); return; }
        commit(
          mode === 'inherit'
            ? undefined
            : mode === 'minutes' || mode === 'passes'
              ? { mode, count: Number(n) }
              : { mode },
        );
      }}
    >
      <label>
        {fallback ? 'Loop playback' : 'Advance to the next loop'}
        <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          {fallback && <option value="inherit">Use list default · {ruleLabel(fallback)}</option>}
          <option value="once">Play once</option>
          <option value="passes">After a number of passes</option>
          <option value="minutes">After a practice duration</option>
          <option value="manual">Manual</option>
          {fallback && <option value="skip">Skip</option>}
        </select>
      </label>
      {mode === 'manual' && <p>Repeat this loop until you advance.</p>}
      {mode === 'skip' && <p>Keep this loop in the list and pass over it during practice.</p>}
      {(mode === 'minutes' || mode === 'passes') && (
        <label>
          {mode === 'minutes' ? 'Minutes of playing time' : 'Total passes'}
          <input
            type="number"
            required
            min={1}
            max={999}
            value={n}
            onChange={(e) => setN(e.target.value)}
          />
        </label>
      )}
      <footer>
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button className="pr-primary">Save</button>
      </footer>
    </form>
  );
}
export function PracticeLists({ route }: { route: string }) {
  const videoSize = useCompactVideo();
  const theme = useThemeAttrs(),
    [path, query] = route.split('?'),
    id = path.split('/')[2];
  const addKey = new URLSearchParams(query).get('add');
  const [lists, setLists] = useState<Routine[]>([]),
    [library, setLibrary] = useState<LibraryEntry[]>([]);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null),
    [editing, setEditing] = useState(false);
  const [editingQueue, setEditingQueue] = useState(false);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [search, setSearch] = useState(''),
    [selected, setSelected] = useState<string[]>([]);
  const [run, setRun] = useState<{ steps: Step[]; initial: number } | null>(null),
    [finished, setFinished] = useState(false);
  const busy = useRef(false);
  const shared = path.startsWith('#/assignment/');
  const [saving, setSaving] = useState(false);
  const [assignment, setAssignment] = useState<Routine>();
  const videoSession = path.startsWith('#/practice-video/');
  const [draft, setDraft] = useState<Routine>();
  const list = videoSession ? draft : shared ? assignment : lists.find((l) => l.id === id),
    byKey = new Map([...library, ...snapshotEntries(list)].map((loop) => [loop.key, loop]));
  const videoCount = new Set(list?.items.map(item => byKey.get(item.key)?.videoId).filter(Boolean)).size;
  const matchingLoops = editor?.kind === 'add' ? searchLibrary(library, { ...EMPTY_QUERY, q: search }) : [];
  const pending = addKey ? byKey.get(addKey) : undefined;
  const embedHost = useYouTubeHost();
  const [engine] = useState(() => createLibraryEngine(embedHost));
  const host = useRef<HTMLDivElement>(null);
  const readyList = list?.items.some((item) => byKey.has(item.key)) ?? false;
  useEffect(() => {
    if (!readyList || !host.current) return;
    engine.mount(host.current);
    return () => engine.destroy();
  }, [engine, readyList]);

  const resumeKey = namespace + 'routine-position:' + (shared ? '' : id);
  const [resume, setResume] = useState(() => shared || videoSession ? null : localStorage.getItem(resumeKey));
  function remember(key: string | null) {
    setResume(key);
    if (shared || videoSession) return;
    if (key) localStorage.setItem(resumeKey, key);
    else localStorage.removeItem(resumeKey);
  }
  useEffect(() => {
    let active = true;
    if (shared) {
      readRoutineLink(route).then(value => { if (active) setAssignment(value); })
        .catch(() => { if (active) setError('This practice link is incomplete or invalid. Ask for a fresh link.'); })
        .finally(() => { if (active) setLoading(false); });
      return () => { active = false; };
    }
    async function loadLocal() {
      if (videoSession) {
        const video = await practiceApi.video(id);
        const loops = recallOrder(video.loops).filter(loop => !isPoint(loop)).map(loop => entryOf(video, loop));
        if (!active) return;
        setLibrary(loops);
        setDraft(previous => previous ?? {
          id, name: video.title || id, rule: { mode: 'once' },
          items: loops.map(({ key, name }) => ({ key, name })),
        });
      } else {
        const [rows, entries] = await Promise.all([readLists(), practiceApi.library()]);
        if (!active) return;
        setLists(rows);
        setLibrary(entries.filter(e => e.kind === 'loop'));
      }
    }
    const refresh = () => loadLocal()
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    void refresh();
    window.addEventListener('loopme-drive-applied',refresh);
    return () => {
      active = false;window.removeEventListener('loopme-drive-applied',refresh);
    };
  }, [shared, route]);
  async function write(target: string, update: (r: Routine) => void, create?: string, open = false) {
    if (busy.current) return;
    busy.current = true;
    setError('');
    try {
      if (videoSession && draft && target === id) {
        const next = structuredClone(draft);
        update(next);
        setDraft(next);
        setEditor(null);
        return;
      }
      await changeList(target, update, create);
      setLists(await readLists());
      setEditor(null);
      if (open) location.hash = '/lists/' + target;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the list.');
    } finally {
      busy.current = false;
    }
  }
  const append = (entries: LibraryEntry[]) => (list: Routine) =>
    appendItems(list, entries.map(({ key, name }) => ({ key, name })));
  function start(from?: string | null) {
    if (!list) return;
    const steps = playableItems.flatMap((item) => {
      const loop = byKey.get(item.key);
      return loop ? [{ loop, rule: item.rule ?? list.rule }] : [];
    });
    if (steps.length) {
      const initial = Math.max(
        0,
        steps.findIndex((s) => s.loop.key === from),
      );
      const first = steps[initial].loop;
      metronome.videoStarted();
      engine.audition(first.videoId, first.startMs, true);
      setEditing(false);
      setEditingQueue(false);
      setFinished(false);
      setRun({ steps, initial });
    }
  }
  function changeSpeed(key: string | null, speed: number | undefined) {
    const update = (routine: Routine) => {
      const target = key === null ? routine : routine.items.find(item => item.key === key);
      if (!target) return;
      if (speed === undefined) delete target.speed;
      else target.speed = speed;
    };
    if (shared || videoSession) {
      const setCurrent = shared ? setAssignment : setDraft;
      setCurrent(previous => {
        if (!previous) return previous;
        const next = structuredClone(previous);
        update(next);
        return next;
      });
      return;
    }
    void changeList(id, update).then(readLists).then(setLists)
      .catch(e => setError(e instanceof Error ? e.message : 'Could not save practice speed.'));
  }
  const listSpeed = list?.speed ?? 1;
  const rateOptions = FALLBACK_RATES.map(rate => <option key={rate} value={rate}>{rate}×</option>);
  function listSpeedControl() {
    return <label className="routine-list-speed">List speed
      <select aria-label="List speed" value={listSpeed} onChange={e => changeSpeed(null, Number(e.target.value))}>
        {rateOptions}
      </select>
    </label>;
  }
  function loopSpeedControl(item: Routine['items'][number], label: string) {
    return <select className="routine-loop-speed" data-override={item.speed !== undefined || undefined}
      aria-label={label} value={item.speed ?? ''}
      onChange={e => changeSpeed(item.key, e.target.value ? Number(e.target.value) : undefined)}>
      <option value="">List speed ({listSpeed}×)</option>{rateOptions}
    </select>;
  }
  function speedControls(key: string) {
    const item = list?.items.find(entry => entry.key === key);
    return <div className="routine-speeds">
      {listSpeedControl()}
      {item && <label>This loop{loopSpeedControl(item, 'This loop')}</label>}
    </div>;
  }
  async function saveCopy() {
    if (!assignment || busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      await saveSharedRoutine(assignment);
      location.hash = '/lists/' + assignment.id;
    } catch { setError('Could not save your list. Check that browser storage is available and try again.'); }
    finally { busy.current = false; setSaving(false); }
  }
  const openAdd = () => {
    setSearch('');
    setSelected([]);
    setEditor({ kind: 'add' });
  };
  const queueItems = (list?.items ?? []).filter(item => !removed.has(item.key));
  const itemsByKey = new Map(list?.items.map(item => [item.key, item]));
  const displayedItems = run
    ? run.steps.filter(step => !removed.has(step.loop.key)).map(step => ({
        ...itemsByKey.get(step.loop.key),
        key: step.loop.key, name: step.loop.name, rule: step.rule,
      }))
    : editing ? list?.items ?? [] : queueItems;
  const playableItems = queueItems.filter(item => !item.skipped && byKey.has(item.key));
  const hasLoops = playableItems.length > 0,
    resumeLoop = resume && playableItems.some((x) => x.key === resume) ? byKey.get(resume) : undefined;
  const activeItem = editor?.kind === 'rule' ? list?.items.find((i) => i.key === editor.key) : undefined;
  return (
    <main className="pr routine-page" {...theme}>
      <PracticeNav />
      <div className="routine-body">
        <div className="routine-title"><h1>{list?.name ?? (id ? 'Practice list' : pending ? 'Add to list' : 'My lists')}</h1>
          {list && !videoSession && !shared && !run && !!list.items.length && <ListShareControl list={list} entries={byKey} />}
        </div>
        {error && <p role="alert">{error}</p>}
        {loading ? (
          <p>Loading lists…</p>
        ) : !id ? (
          <>
            {pending && (
              <p>
                {pending.name} · {pending.videoTitle}
              </p>
            )}
            <div className="routine-actions">
              <button className="pr-primary" onClick={() => setEditor({ kind: 'name' })}>
                ＋ New list
              </button>
            </div>
            {!lists.length && <p>Create a list to practice loops from different lessons together.</p>}
            {lists.map((l) => (
              <button
                key={l.id}
                className="routine-list-link"
                onClick={() =>
                  pending
                    ? void write(l.id, append([pending]), undefined, true)
                    : (location.hash = '/lists/' + l.id)
                }
              >
                <strong>{l.name}</strong>
                <small>
                  {l.items.length} {l.items.length === 1 ? 'loop' : 'loops'}
                </small>
              </button>
            ))}
          </>
        ) : !list ? (
          shared ? null : <p>This list is unavailable on this device.</p>
        ) : (
          <>
            <p className="routine-meta">
              {displayedItems.length} {displayedItems.length === 1 ? 'loop' : 'loops'} · {videoSession ? 'Video practice' : shared
                ? videoCount + (videoCount === 1 ? ' video' : ' videos')
                : ruleLabel(list.rule) + ' by default'}
            </p>
            <div className={run ? 'routine-layout practicing' : 'routine-layout'}>
              <div className="routine-play-area" data-compact={videoSize.compact || undefined}>
                <div className="pr-video" hidden={!run}>
                  <div className="pr-video-host" ref={host} />
                </div>
                {run ? (
                  <RoutinePlayer
                    speedFor={key => itemsByKey.get(key)?.speed ?? list.speed ?? 1}
                    speedControls={speedControls}
                    videoSizeControl={<CompactVideoButton {...videoSize} />}
                    engine={engine}
                    steps={run.steps}
                    initial={run.initial}
                    removed={removed}
                    onPlayback={shared ? undefined : videoId => {
                      void practiceApi.recordPlayback(videoId).catch(e => setError(e.message));
                    }}
                    onPosition={remember}
                    onEnd={(done) => {
                      setRun(null);
                      setEditingQueue(false);
                      setRemoved(new Set());
                      setFinished(done);
                      if (done) remember(null);
                    }}
                  />
                ) : (
                  <div className="routine-actions routine-setup">
                    {listSpeedControl()}
                    <button
                      className="pr-primary"
                      disabled={!hasLoops}
                      onClick={() => start(resumeLoop?.key)}
                    >
                      {resumeLoop
                        ? 'Resume · ' + resumeLoop.name
                        : finished
                          ? 'Practice again'
                          : '▶ Start practice'}
                    </button>
                    {resumeLoop && <button onClick={() => start()}>Start over</button>}
                    {videoSession
                      ? <ListDestination items={list.items} defaultName={list.name} rule={list.rule} speed={list.speed} label="Save to list" />
                      : shared
                      ? <button disabled={saving} onClick={() => void saveCopy()}>{saving ? 'Saving…' : 'Save to My lists'}</button>
                      : <button onClick={openAdd}>＋ Add loops</button>}
                  </div>
                )}
                {finished && <p role="status">Routine complete.</p>}
              </div>
              <div className="routine-order">
                <div className="routine-head">
                  <h2>Practice order</h2>
                  <div className="routine-order-actions">
                    {(!videoSession || run) && !editing && (
                      <button aria-pressed={editingQueue} onClick={() => setEditingQueue(!editingQueue)}>
                        {editingQueue ? 'Done' : 'Edit queue'}
                      </button>
                    )}
                    {!shared && !run && !editingQueue && (
                      <button onClick={() => setEditing(!editing)}>{editing ? 'Done' : videoSession ? 'Edit queue' : 'Edit list'}</button>
                    )}
                  </div>
                </div>
                {editingQueue && <p className="routine-remove-help">Remove loops from this practice session only.</p>}
                {!run && !editing && removed.size > 0 && <button onClick={() => setRemoved(new Set())}>Restore full queue</button>}
                {!run && queueItems.length > 0 && queueItems.every(item => item.skipped) &&
                  <p>All loops are set to Skip. Choose a playback rule for a loop to practice it.</p>}
                {!run && !editing && list.items.length > 0 && !queueItems.length && <p>No loops in this session.</p>}
                {!list.items.length && (videoSession
                  ? <p>No loops in this queue. <a href={'#/video/' + id}>Return to video</a></p>
                  : <p>Add a saved loop to start this list.</p>)}
                {editing && !videoSession && <div className="routine-edit-actions">
                  <button onClick={() => setEditor({ kind: 'rename' })}><PracticeActionIcon name="edit" /> Rename list</button>
                  <button onClick={() => setEditor({ kind: 'delete' })}><PracticeActionIcon name="trash" /> Delete list</button>
                </div>}
                {editing && list.items.length > 0 && <p className="routine-remove-help">
                  {videoSession ? 'Remove loops from this practice session only.' : 'Use − to remove a loop from this list only.'}
                </p>}
                <ol className="routine-queue">
                  {displayedItems.map((item, index) => {
                    const loop = byKey.get(item.key),
                      name = loop?.name ?? item.name;
                    function move(delta: number) {
                      void write(id, (r) => {
                        const from = r.items.findIndex((x) => x.key === item.key),
                          to = from + delta;
                        if (from < 0 || to < 0 || to >= r.items.length) return;
                        r.items.splice(to, 0, ...r.items.splice(from, 1));
                      });
                    }
                    return (
                      <li key={item.key} aria-current={run && resume === item.key ? 'step' : undefined}>
                        <span>{index + 1}</span>
                        <div>
                          <strong>{name}</strong>{run && item.speed !== undefined && <span className="routine-rate-mark"> {item.speed}×</span>}
                          <small>
                            {(loop?.channel || loop?.artist) && <><VideoCredits {...loop} /> · </>}
                            {loop
                              ? (loop.videoTitle || loop.videoId) +
                                ' · ' +
                                fmtTime(loop.startMs, true) +
                                '–' +
                                fmtTime(loop.endMs!, true)
                              : 'Source loop unavailable · skipped during practice'}
                          </small>
                        </div>
                        {!run && loop && loopSpeedControl(item, 'Speed for ' + name)}
                        {editingQueue ? (
                          <button title={'Remove ' + name + ' from session'}
                            aria-label={'Remove ' + name + ' from session'}
                            onClick={() => setRemoved(previous => new Set(previous).add(item.key))}>
                            Remove
                          </button>
                        ) : editing ? (
                          <div className="routine-tools">
                            {loop && !item.source && !videoSession && <a className="routine-icon" aria-label={'Edit loop: ' + name} title={'Edit loop: ' + name} href={'#/video/' + loop.videoId + '?edit=' + encodeURIComponent(loop.loopId)}><PracticeActionIcon name="edit" /></a>}
                            <button onClick={() => setEditor({ kind: 'rule', key: item.key })} aria-label={'Edit advance rule for ' + name}>{item.skipped ? 'Skip' : ruleLabel(item.rule ?? list.rule)}</button>
                            <button
                              className="routine-icon" title={'Move ' + name + ' up'} aria-label={'Move ' + name + ' up'}
                              disabled={index === 0}
                              onClick={() => move(-1)}
                            >
                              <PracticeActionIcon name="up" />
                            </button>
                            <button
                              className="routine-icon" title={'Move ' + name + ' down'} aria-label={'Move ' + name + ' down'}
                              disabled={index === list.items.length - 1}
                              onClick={() => move(1)}
                            >
                              <PracticeActionIcon name="down" />
                            </button>
                            <button
                              className={videoSession ? undefined : "routine-icon"}
                              title={'Remove ' + name + (videoSession ? ' from queue' : ' from list')}
                              aria-label={'Remove ' + name + (videoSession ? ' from queue' : ' from list')}
                              onClick={() =>
                                void write(id, (r) => {
                                  r.items = r.items.filter((x) => x.key !== item.key);
                                })
                              }
                            >
                              {videoSession ? 'Remove' : <PracticeActionIcon name="remove" />}
                            </button>
                          </div>
                        ) : run || shared ? (
                          <small>{item.skipped ? 'Skip' : ruleLabel(item.rule ?? list.rule)}</small>
                        ) : (
                          <button
                            className="routine-rule"
                            aria-label={'Advance rule for ' + name}
                            onClick={() => setEditor({ kind: 'rule', key: item.key })}
                          >
                            {item.skipped ? 'Skip' : ruleLabel(item.rule ?? list.rule)}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </div>
              {!shared && !run && (
                <div className="routine-head">
                  <h2>Default advance rule</h2>
                  <button className="routine-rule" onClick={() => setEditor({ kind: 'rule' })}>
                    {ruleLabel(list.rule)} ▾
                  </button>
                </div>
              )}
            </div>
          </>
        )}
        {editor && (
          <Sheet
            title={
              editor.kind === 'delete' ? 'Delete list?' : editor.kind === 'rename' ? 'Rename list' : editor.kind === 'name'
                ? 'New list'
                : editor.kind === 'add'
                  ? 'Add loops'
                  : activeItem
                    ? (byKey.get(activeItem.key)?.name ?? activeItem.name)
                    : 'Default advance rule'
            }
            close={() => setEditor(null)}
          >
            {error && <p role="alert">{error}</p>}
            {editor.kind === 'delete' && list ? (
              <>
                <p>Delete “{list.name}”? Your saved loops will stay in the library.</p>
                <footer>
                  <button autoFocus onClick={() => setEditor(null)}>Cancel</button>
                  <button onClick={async () => {
                    try {
                      await deleteList(id);
                      remember(null);
                      location.hash = '/lists';
                    } catch { setError('Could not delete this list. Try again.'); }
                  }}>Delete list</button>
                </footer>
              </>
            ) : editor.kind === 'name' || editor.kind === 'rename' ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get('title')).trim();
                  if (name && editor.kind === 'rename') void write(id, r => { r.name = name; });
                  else if (name) void write(crypto.randomUUID(), append(pending ? [pending] : []), name, true);
                }}
              >
                <label>
                  List name
                  <input
                    name="title" defaultValue={editor.kind === 'rename' ? list?.name : ''}
                    autoFocus
                    required
                    maxLength={80}
                    pattern={'.*\\S.*'}
                    placeholder="e.g. Morning warm-up"
                  />
                </label>
                <footer>
                  <button type="button" onClick={() => setEditor(null)}>
                    Cancel
                  </button>
                  <button className="pr-primary">{editor.kind === 'rename' ? 'Save name' : 'Create list'}</button>
                </footer>
              </form>
            ) : editor.kind === 'rule' && list ? (
              <RuleForm
                value={activeItem ? activeItem.rule : list.rule}
                skipped={activeItem?.skipped}
                fallback={activeItem ? list.rule : undefined}
                close={() => setEditor(null)}
                commit={(rule, skipped) =>
                  void write(id, (r) => {
                    if (!editor.key) {
                      if (rule) r.rule = rule;
                    } else {
                      const item = r.items.find((x) => x.key === editor.key);
                      if (item) {
                        item.rule = rule;
                        if (skipped) item.skipped = true;
                        else delete item.skipped;
                      }
                    }
                  })
                }
              />
            ) : editor.kind === 'add' && list ? (
              <>
                <label>
                  Search library
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Name, channel, artist, tag, or note"
                  />
                </label>
                <div className="routine-pick">
                  {matchingLoops.map((e) => {
                      const exists = list.items.some((x) => x.key === e.key);
                      return (
                        <label key={e.key}>
                          <input
                            type="checkbox"
                            disabled={exists}
                            checked={exists || selected.includes(e.key)}
                            onChange={(ev) =>
                              setSelected(
                                ev.target.checked
                                  ? [...selected, e.key]
                                  : selected.filter((k) => k !== e.key),
                              )
                            }
                          />
                          <span>
                            {e.name}
                            <small>
                              {(e.channel || e.artist) && <><VideoCredits {...e} /> · </>}{e.videoTitle || e.videoId}
                              {exists ? ' · Already added' : ''}
                            </small>
                          </span>
                        </label>
                      );
                    })}
                </div>
                {!library.length ? (
                  <p>Save a loop in the player to add it here.</p>
                ) : (
                  !matchingLoops.length && <p>No matching loops.</p>
                )}
                <footer>
                  <button onClick={() => setEditor(null)}>Cancel</button>
                  <button
                    className="pr-primary"
                    disabled={!selected.length}
                    onClick={() => void write(id, append(selected.flatMap(key => byKey.get(key) ?? [])))}
                  >
                    Add selected ({selected.length})
                  </button>
                </footer>
              </>
            ) : null}
          </Sheet>
        )}
      </div>
    </main>
  );
}
