import { scoreEventDescription, noteSchema } from '../../../shared/score';
import { PracticeNav } from '../PracticeNav';
import { useEffect, useState } from 'react';
import { useThemeAttrs } from '../theme';
import { pathOf, same, type Conflict, type Value } from './model';
import type { Decision } from './engine';

import { ruleLabel } from '../routines';
import { routineItemSchema } from '../routineSchema';
function describe(value: Value, field?: string) {
  if (field === 'youtubeDate' && value === false) return 'No publish date';
  if (field === 'scoreNote' && typeof value === 'string') return scoreEventDescription(noteSchema.parse(JSON.parse(value)));
  if (field === 'starred') return value ? 'Starred' : 'Unstarred';
  if (field === 'loopSkip') return value ? 'Skip' : 'Play';
  if (field === 'loopSpeed' || field === 'listSpeed') return value === false ? (field === 'loopSpeed' ? 'Use list speed' : '1×') : Number(value) / 100 + '×';
  if (typeof value === 'string') {
    if (field === 'listRule') return ruleLabel(JSON.parse(value));
    if (field === 'listItems')
      return (JSON.parse(value) as string[]).map((key, i) => i + 1 + '. ' + key).join('\n');
    if (field === 'listEntry') {
      const entry = routineItemSchema.parse(JSON.parse(value));
      return entry.name + ' · ' + (entry.rule ? ruleLabel(entry.rule) : 'List default');
    }
  }
  if (typeof value === 'boolean') return value ? 'Keep' : 'Remove';
  if (Array.isArray(value))
    return value.map((t) => (t === null ? 'bookmark' : t / 1000 + ' s')).join(' – ');
  return String(value) || '(empty)';
}
const id = (c: Conflict) => JSON.stringify([c.key, !!c.excessTags, c.versions, c.displayed]);
const typeOf = (c: Conflict) => (c.excessTags ? 'tags' : pathOf(c.key)[2]);
const groupNames: Record<string, string> = {
  listName: 'List names',
  listRule: 'List defaults',
  listSpeed: 'List speed',
  loopSpeed: 'Loop speed',
  loopSkip: 'Skipped loops',
  scoreNote: 'Score notes',
  starred: 'Stars',
  listItems: 'Passage order',
  listEntry: 'List entries',
  notes: 'Notes',
  name: 'Names',
  timing: 'Timing',
  present: 'Deletions',
  tags: 'Tag limits',
  tag: 'Tags',
  title: 'Titles',
  channel: 'Channels',
  artist: 'Artists',
  durationMs: 'Duration',
  youtubeDate: 'YouTube publish dates',
};
type Pick = { index: number; manual: boolean };
function canKeepBoth(c: Conflict) {
  return (
    c.values.length === 2 && !!pathOf(c.key)[1] && ['name', 'notes', 'timing'].includes(typeOf(c))
  );
}
const BOTH = -2,
  LATER = -1;
function caption(c: Conflict, index: number) {
  if (index === BOTH) return 'Keep both passages';
  if (index === LATER) return 'Decide later';
  if (c.excessTags) return 'Remove #' + c.values[index];
  if (typeOf(c) === 'present') return c.values[index] ? 'Keep item' : 'Delete item';
  if (same(c.values[index], c.displayed)) return 'Keep library version';
  return c.displayed !== undefined && c.values.length === 2
    ? 'Use other version'
    : 'Use version ' + (index + 1);
}

export function ConflictReview({
  conflicts,
  active,
  message,
  apply,
}: {
  conflicts: Conflict[];
  active: boolean;
  message: string;
  apply(decisions: Decision[]): Promise<void>;
}) {
  const theme = useThemeAttrs();
  const [group, setGroup] = useState('');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Record<string, Pick>>({});
  const [rule, setRule] = useState('library');
  const [expanded, setExpanded] = useState('');
  const [page, setPage] = useState(0);
  const [preview, setPreview] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    document.title = 'Review sync changes — LoopMe';
  }, []);
  const groups = new Map<string, number>();
  for (const c of conflicts) groups.set(typeOf(c), (groups.get(typeOf(c)) ?? 0) + 1);
  const planned = conflicts.filter((c) => (draft[id(c)]?.index ?? LATER) !== LATER);
  const currentIds = new Set(conflicts.map(id));
  const changedDraft = Object.keys(draft).some((key) => !currentIds.has(key));
  const totals = new Map<string, number>();
  for (const c of planned) {
    const action = caption(c, draft[id(c)].index);
    totals.set(action, (totals.get(action) ?? 0) + 1);
  }
  const filtered = conflicts.filter(
    (c) =>
      (!group || typeOf(c) === group) && c.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const list = preview ? planned : filtered;
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(list.length / 10) - 1));
  const candidates = filtered.flatMap((c) => {
    if (
      c.excessTags ||
      typeOf(c) === 'present' ||
      draft[id(c)]?.manual ||
      c.displayed === undefined
    )
      return [];
    if (rule === 'both')
      return canKeepBoth(c) ? [[id(c), { index: BOTH, manual: false }] as const] : [];
    const local = c.values.findIndex((v) => same(v, c.displayed));
    if (local < 0 || (rule === 'other' && c.values.length !== 2)) return [];
    return [[id(c), { index: rule === 'library' ? local : 1 - local, manual: false }] as const];
  });
  function choose(c: Conflict, index: number) {
    setDraft((d) => ({ ...d, [id(c)]: { index, manual: true } }));
  }
  function changeView(next: boolean) {
    setPreview(next);
    setPage(0);
    setExpanded('');
    setError('');
    document.documentElement.scrollTop = 0;
  }
  async function commit() {
    setWorking(true);
    setError('');
    try {
      await apply(
        planned.map((conflict) => {
          const index = draft[id(conflict)].index;
          return {
            conflict,
            choice:
              index === BOTH ? (conflict.displayed ?? conflict.values[0]) : conflict.values[index],
            keepBoth: index === BOTH,
          };
        }),
      );
      setDraft({});
      setGroup('');
      setQuery('');
      changeView(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }
  return (
    <main className="pr drive-review" {...theme}>
      <PracticeNav />
      <h1>{preview ? 'Preview decisions' : 'Review sync changes'}</h1>
      <p role="status">
        {conflicts.length
          ? planned.length + ' of ' + conflicts.length + ' changes ready to apply'
          : 'No changes left to review.'}
      </p>
      {changedDraft && !working && (
        <p role="status">
          Some edits changed during review. Their earlier choices were removed from the plan.
        </p>
      )}
      {!!conflicts.length && (
        <fieldset className="drive-workbench" disabled={working}>
          {!preview && (
            <nav aria-label="Change types">
              {['', ...groups.keys()].map((g) => (
                <button
                  key={g}
                  aria-pressed={group === g}
                  onClick={() => {
                    setGroup(g);
                    setPage(0);
                  }}
                >
                  {groupNames[g] ?? (g || 'All changes')}{' '}
                  <small>{g ? groups.get(g) : conflicts.length}</small>
                </button>
              ))}
            </nav>
          )}
          <div className="drive-work">
            {!preview && (
              <>
                <input
                  type="search"
                  placeholder="Find a video or passage"
                  aria-label="Find a video or passage"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(0);
                  }}
                />
                <div className="drive-rule">
                  <strong>Batch decision</strong>
                  <div>
                    <select
                      aria-label="Batch decision"
                      value={rule}
                      onChange={(e) => setRule(e.target.value)}
                    >
                      <option value="library">Keep the version in my library</option>
                      <option value="other">Use the other version</option>
                      <option value="both">Keep both passages</option>
                    </select>
                    <button
                      disabled={!candidates.length}
                      onClick={() => setDraft((d) => ({ ...d, ...Object.fromEntries(candidates) }))}
                    >
                      Set for {candidates.length} changes
                    </button>
                  </div>
                  <small>Applies to matching changes. Individual choices take priority.</small>
                </div>
              </>
            )}
            {preview && (
              <div className="drive-rule">
                <strong>Planned decisions</strong>
                <ul>
                  {Array.from(totals, ([action, count]) => (
                    <li key={action}>
                      {action} · {count}
                    </li>
                  ))}
                </ul>
                <small>{conflicts.length - planned.length} changes will stay open for later.</small>
              </div>
            )}
            {list.slice(pageIndex * 10, pageIndex * 10 + 10).map((c) => {
              const key = id(c),
                pick = draft[key],
                index = pick?.index ?? LATER;
              const [video, ...rest] = c.label.split(' · ');
              return (
                <article className="drive-change" key={key}>
                  <button
                    className="drive-row"
                    aria-expanded={expanded === key}
                    onClick={() => setExpanded(expanded === key ? '' : key)}
                  >
                    <span>
                      <small>{video}</small>
                      <strong>{rest.join(' · ') || c.label}</strong>
                    </span>
                    <span>
                      {pick ? caption(c, index) : 'Review'}
                      {pick?.manual && <small>Individual choice</small>}
                    </span>
                    <span aria-hidden="true">{expanded === key ? '−' : '+'}</span>
                  </button>
                  {expanded === key && (
                    <div className="drive-detail">
                      <div className="drive-versions">
                        {c.values.map((v, i) => (
                          <section key={i}>
                            <h3>
                              {same(v, c.displayed) ? 'In your library' : 'Version ' + (i + 1)}
                            </h3>
                            <p>{c.descriptions?.[i] ?? describe(v, typeOf(c))}</p>
                            <button aria-pressed={i === index} onClick={() => choose(c, i)}>
                              {caption(c, i)}
                            </button>
                          </section>
                        ))}
                      </div>
                      {canKeepBoth(c) && (
                        <button aria-pressed={index === BOTH} onClick={() => choose(c, BOTH)}>
                          Keep both passages
                        </button>
                      )}
                      <button onClick={() => choose(c, LATER)}>Decide later</button>
                    </div>
                  )}
                </article>
              );
            })}
            {!list.length && <p>{preview ? 'No decisions selected.' : 'No matching changes.'}</p>}
            {list.length > 10 && (
              <div className="drive-pages">
                <button disabled={!pageIndex} onClick={() => setPage(pageIndex - 1)}>
                  Previous
                </button>
                <span>
                  {pageIndex * 10 + 1}–{Math.min(list.length, (pageIndex + 1) * 10)} of{' '}
                  {list.length}
                </span>
                <button
                  disabled={(pageIndex + 1) * 10 >= list.length}
                  onClick={() => setPage(pageIndex + 1)}
                >
                  Next
                </button>
              </div>
            )}
            <footer className="drive-apply">
              {preview ? (
                <button onClick={() => changeView(false)}>Back to decisions</button>
              ) : (
                <button
                  disabled={!Object.keys(draft).length}
                  onClick={() => {
                    setDraft({});
                    setError('');
                  }}
                >
                  Clear choices
                </button>
              )}
              <button
                className="drive-submit"
                disabled={!planned.length || (preview && !active)}
                onClick={() => (preview ? void commit() : changeView(true))}
              >
                {preview
                  ? working
                    ? 'Applying…'
                    : 'Apply ' +
                      planned.length +
                      (planned.length === 1 ? ' decision' : ' decisions')
                  : 'Preview decisions (' + planned.length + ')'}
              </button>
            </footer>
          </div>
        </fieldset>
      )}
      {!active && !!conflicts.length && <p>Reconnect Google Drive to apply your decisions.</p>}
      {(error || message) && <p role="alert">{error || message}</p>}
    </main>
  );
}
