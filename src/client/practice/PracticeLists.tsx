import { useEffect, useRef, useState, type ReactNode } from 'react';
import { practiceApi } from './api';
import { Brand } from './Brand';
import { useThemeAttrs } from './theme';
import {DriveControl} from './drive/DriveControl';
import { changeList, readLists, ruleLabel, type Rule, type Routine } from './routines';
import { createLibraryEngine } from './players';
import { metronome } from './metronomeEngine';
import { RoutinePlayer, type Step } from './RoutinePlayer';
import type { LibraryEntry } from '../../shared/practiceLibrary';
import { fmtTime } from '../../shared/practice';
import { namespace } from '../../shared/deployment';
import { ListShareControl } from './ListShareControl';
import { readRoutineLink, saveSharedRoutine, snapshotEntries } from './routineShare';
import './routines.css';

type Editor = { kind: 'name' } | { kind: 'add' } | { kind: 'rule'; key?: string };
function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="routine-dialog"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}
function RuleForm({
  value,
  fallback,
  commit,
  close,
}: {
  value?: Rule;
  fallback?: Rule;
  commit: (rule?: Rule) => void;
  close: () => void;
}) {
  const [mode, setMode] = useState<Rule['mode'] | 'inherit'>(value?.mode ?? 'inherit');
  const [n, setN] = useState(value && 'count' in value ? String(value.count) : '3');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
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
        Advance to the next loop
        <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          {fallback && <option value="inherit">Use list default · {ruleLabel(fallback)}</option>}
          <option value="once">Play once</option>
          <option value="passes">After a number of passes</option>
          <option value="minutes">After a practice duration</option>
          <option value="manual">When I tap Next</option>
        </select>
      </label>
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
  const [search, setSearch] = useState(''),
    [selected, setSelected] = useState<string[]>([]);
  const [run, setRun] = useState<{ steps: Step[]; initial: number } | null>(null),
    [finished, setFinished] = useState(false);
  const busy = useRef(false);
  const shared = path.startsWith('#/assignment/');
  const [saving, setSaving] = useState(false);
  const [assignment, setAssignment] = useState<Routine>();
  const list = shared ? assignment : lists.find((l) => l.id === id),
    byKey = new Map([...library, ...snapshotEntries(list)].map((loop) => [loop.key, loop]));
  const videoCount = new Set(list?.items.map(item => byKey.get(item.key)?.videoId).filter(Boolean)).size;
  const pending = addKey ? byKey.get(addKey) : undefined;
  const [engine] = useState(createLibraryEngine);
  const host = useRef<HTMLDivElement>(null);
  const readyList = list?.items.some((item) => byKey.has(item.key)) ?? false;
  useEffect(() => {
    if (!readyList || !host.current) return;
    engine.mount(host.current);
    return () => engine.destroy();
  }, [engine, readyList]);

  const resumeKey = namespace + 'routine-position:' + (shared ? '' : id);
  const [resume, setResume] = useState(() => shared ? null : localStorage.getItem(resumeKey));
  function remember(key: string | null) {
    setResume(key);
    if (shared) return;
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
    const refresh=()=>Promise.all([readLists(), practiceApi.library()])
      .then(([rows, entries]) => {
        if (active) {
          setLists(rows);
          setLibrary(entries.filter((e) => e.kind === 'loop'));
        }
      })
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
  const append = (entries: LibraryEntry[]) => (r: Routine) => {
    for (const e of entries)
      if (!r.items.some((x) => x.key === e.key)) r.items.push({ key: e.key, name: e.name });
  };
  function start(from?: string | null) {
    if (!list) return;
    const steps = list.items.flatMap((item) => {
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
      setFinished(false);
      setRun({ steps, initial });
    }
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
  const hasLoops = list?.items.some((x) => byKey.has(x.key)),
    resumeLoop = resume && list?.items.some((x) => x.key === resume) ? byKey.get(resume) : undefined;
  const activeItem = editor?.kind === 'rule' ? list?.items.find((i) => i.key === editor.key) : undefined;
  return (
    <main className="pr routine-page" {...theme}>
      <header className="pr-top">
        <Brand fallback={id ? '#/lists' : '#/'} />
        <a href="#/library">Loop library</a><DriveControl/>
      </header>
      <div className="routine-body">
        <div className="routine-title"><h1>{list?.name ?? (id ? 'Practice list' : pending ? 'Add to list' : 'My lists')}</h1>
          {list && !shared && !run && !!list.items.length && <ListShareControl list={list} entries={byKey} />}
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
              {list.items.length} {list.items.length === 1 ? 'loop' : 'loops'} · {shared
                ? videoCount + (videoCount === 1 ? ' video' : ' videos')
                : ruleLabel(list.rule) + ' by default'}
            </p>
            <div className={run ? 'routine-layout practicing' : 'routine-layout'}>
              <div className="routine-play-area">
                <div className="pr-video" hidden={!run}>
                  <div className="pr-video-host" ref={host} />
                </div>
                {run ? (
                  <RoutinePlayer
                    engine={engine}
                    steps={run.steps}
                    initial={run.initial}
                    onPosition={remember}
                    onEnd={(done) => {
                      setRun(null);
                      setFinished(done);
                      if (done) remember(null);
                    }}
                  />
                ) : (
                  <div className="routine-actions">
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
                    {shared
                      ? <button disabled={saving} onClick={() => void saveCopy()}>{saving ? 'Saving…' : 'Save to My lists'}</button>
                      : <button onClick={openAdd}>＋ Add loops</button>}
                  </div>
                )}
                {finished && <p role="status">Routine complete.</p>}
              </div>
              <div className="routine-order">
                <div className="routine-head">
                  <h2>Practice order</h2>
                  {!shared && !run && !!list.items.length && (
                    <button onClick={() => setEditing(!editing)}>{editing ? 'Done' : 'Edit order'}</button>
                  )}
                </div>
                {!list.items.length && <p>Add a saved loop to start this list.</p>}
                <ol className="routine-queue">
                  {list.items.map((item, index) => {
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
                          <strong>{name}</strong>
                          <small>
                            {loop
                              ? (loop.videoTitle || loop.videoId) +
                                ' · ' +
                                fmtTime(loop.startMs, true) +
                                '–' +
                                fmtTime(loop.endMs!, true)
                              : 'Source loop unavailable · skipped during practice'}
                          </small>
                        </div>
                        {editing ? (
                          <div className="routine-tools">
                            <button
                              aria-label={'Move ' + name + ' up'}
                              disabled={index === 0}
                              onClick={() => move(-1)}
                            >
                              ↑
                            </button>
                            <button
                              aria-label={'Move ' + name + ' down'}
                              disabled={index === list.items.length - 1}
                              onClick={() => move(1)}
                            >
                              ↓
                            </button>
                            <button
                              aria-label={'Remove ' + name + ' from list'}
                              onClick={() =>
                                void write(id, (r) => {
                                  r.items = r.items.filter((x) => x.key !== item.key);
                                })
                              }
                            >
                              ×
                            </button>
                          </div>
                        ) : run || shared ? (
                          <small>{ruleLabel(item.rule ?? list.rule)}</small>
                        ) : (
                          <button
                            className="routine-rule"
                            aria-label={'Advance rule for ' + name}
                            onClick={() => setEditor({ kind: 'rule', key: item.key })}
                          >
                            {ruleLabel(item.rule ?? list.rule)}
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
              editor.kind === 'name'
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
            {editor.kind === 'name' ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get('title')).trim();
                  if (name) void write(crypto.randomUUID(), append(pending ? [pending] : []), name, true);
                }}
              >
                <label>
                  List name
                  <input
                    name="title"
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
                  <button className="pr-primary">Create list</button>
                </footer>
              </form>
            ) : editor.kind === 'rule' && list ? (
              <RuleForm
                value={activeItem ? activeItem.rule : list.rule}
                fallback={activeItem ? list.rule : undefined}
                close={() => setEditor(null)}
                commit={(rule) =>
                  void write(id, (r) => {
                    if (!editor.key) {
                      if (rule) r.rule = rule;
                    } else {
                      const item = r.items.find((x) => x.key === editor.key);
                      if (item) item.rule = rule;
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
                    placeholder="Loop or lesson name"
                  />
                </label>
                <div className="routine-pick">
                  {library
                    .filter((e) =>
                      (e.name + ' ' + e.videoTitle).toLowerCase().includes(search.toLowerCase()),
                    )
                    .map((e) => {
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
                              {e.videoTitle || e.videoId}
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
                  !library.some((e) =>
                    (e.name + ' ' + e.videoTitle).toLowerCase().includes(search.toLowerCase()),
                  ) && <p>No matching loops.</p>
                )}
                <footer>
                  <button onClick={() => setEditor(null)}>Cancel</button>
                  <button
                    className="pr-primary"
                    disabled={!selected.length}
                    onClick={() => void write(id, append(selected.map((k) => byKey.get(k)!)))}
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
