import { useEffect, useId, useRef, useState } from 'react';
import { fmtPrecise } from '../../shared/practice';

/**
 * A typed timestamp ("83.5", "1:23.5", "1:02:03.25"). Enter commits, Escape cancels (restores the
 * value and leaves the field), blur commits when the text parses and is valid, otherwise reverts.
 * `onCommit` returns an error string to refuse the value — it is shown inline and, for Enter,
 * the field stays open so it can be corrected. Typing here never reaches the transport shortcuts
 * (the page's key router stands down for text inputs).
 */
export function TimeField({ label, valueMs, placeholder, onCommit, testId, compact }: {
  label: string; valueMs: number | null; placeholder?: string; testId?: string; compact?: boolean;
  onCommit: (text: string) => string | null;
}) {
  const shown = valueMs === null ? '' : fmtPrecise(valueMs);
  const [draft, setDraft] = useState(shown);
  const [error, setError] = useState('');
  const editing = useRef(false);
  const errId = useId();
  useEffect(() => { if (!editing.current) setDraft(shown); }, [shown]);

  const commit = (viaEnter: boolean, el: HTMLInputElement) => {
    if (draft.trim() === shown || (draft.trim() === '' && valueMs === null)) { setError(''); editing.current = false; if (viaEnter) el.blur(); return; }
    const err = onCommit(draft);
    if (err) {
      setError(err);
      if (!viaEnter) { editing.current = false; setDraft(shown); }   // blur with a bad value: say why, then restore
      return;
    }
    setError(''); editing.current = false;
    if (viaEnter) el.blur();
  };
  return (
    <label className={`pr-timefield${compact ? ' compact' : ''}`}>
      <span className="pr-tf-label">{label}</span>
      <input type="text" inputMode="decimal" autoComplete="off" spellCheck={false} value={draft} placeholder={placeholder} data-testid={testId}
        aria-invalid={!!error} aria-describedby={error ? errId : undefined}
        onFocus={(e) => { editing.current = true; e.currentTarget.select(); }}
        onChange={(e) => { setDraft(e.target.value); setError(''); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(true, e.currentTarget); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); editing.current = false; setDraft(shown); setError(''); e.currentTarget.blur(); }
        }}
        onBlur={(e) => { if (editing.current) commit(false, e.currentTarget); }} />
      {error && <span id={errId} className="pr-tf-error" role="alert">{error}</span>}
    </label>
  );
}
