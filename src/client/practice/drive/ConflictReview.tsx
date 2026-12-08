import { useEffect, useRef, useState } from 'react';
import { useThemeAttrs, useThemeRoot } from '../theme';
import { DriveControl } from './DriveControl';
import { pathOf, type Conflict, type Value } from './model';

function describe(value: Value) {
  if (typeof value === 'boolean') return value ? 'Keep' : 'Delete';
  if (Array.isArray(value))
    return value[0] + ' ms' + (value[1] === null ? ' (bookmark)' : ' to ' + value[1] + ' ms');
  return String(value) || '(empty)';
}

const identity = (conflict: Conflict) => JSON.stringify([conflict.key, !!conflict.excessTags]);

export function ConflictReview({
  conflicts,
  active,
  message,
  returnTo,
  apply,
}: {
  conflicts: Conflict[];
  active: boolean;
  message: string;
  returnTo: string;
  apply(c: Conflict, value: Value, both?: boolean): Promise<void>;
}) {
  useThemeRoot();
  const theme = useThemeAttrs();
  const [selected, select] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const conflict = conflicts.find((c) => identity(c) === selected) ?? conflicts[0];
  const current = conflict && identity(conflict);
  useEffect(() => {
    document.title = 'Review sync changes — LoopMe';
  }, []);
  useEffect(() => {
    heading.current?.focus();
  }, [current]);

  async function choose(value: Value, both = false) {
    setWorking(true);
    setError('');
    try {
      await apply(conflict, value, both);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }
  return (
    <main className="pr drive-review" {...theme}>
      <header>
        <a href={returnTo}>← Back to LoopMe</a>
        <DriveControl />
      </header>
      <h1>Review sync changes</h1>
      <p role="status">
        {conflicts.length
          ? conflicts.length + (conflicts.length === 1 ? ' change remaining' : ' changes remaining')
          : 'No changes left to review.'}
      </p>
      {conflict && (
        <>
          {conflicts.length > 1 && <label>
            Choose a change
            <select
              value={current}
              disabled={working}
              onChange={(e) => {
                select(e.target.value);
                setError('');
              }}
            >
              {conflicts.map((c, i) => (
                <option key={identity(c)} value={identity(c)}>
                  {i + 1}. {c.label}
                </option>
              ))}
            </select>
          </label>}
          <h2 ref={heading} tabIndex={-1}>
            {conflict.label}
          </h2>
          {!active && <p>Reconnect Google Drive to apply a choice.</p>}
          <div className="drive-versions">
            {conflict.values.map((value, index) => (
              <section key={index}>
                <h3>{conflict.excessTags ? 'Tag' : 'Version ' + (index + 1)}</h3>
                <p>{describe(value)}</p>
                <button disabled={!active || working} onClick={() => void choose(value)}>
                  {conflict.excessTags ? 'Remove #' + value : 'Use version ' + (index + 1)}
                </button>
              </section>
            ))}
          </div>
          {conflict.values.length === 2 &&
            pathOf(conflict.key)[1] &&
            ['name', 'notes', 'timing'].includes(pathOf(conflict.key)[2]) && (
              <button
                disabled={!active || working}
                onClick={() => void choose(conflict.values[0], true)}
              >
                Keep both passages
              </button>
            )}
        </>
      )}
      {(error || message) && <p role="alert">{error || message}</p>}
    </main>
  );
}
