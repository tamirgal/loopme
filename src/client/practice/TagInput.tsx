import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { addTags, normalizeTag, removeTag, suggestTags, type TagCount } from '../../shared/practiceLibrary';

/**
 * A tag editor: removable chips + an accessible combobox (ARIA 1.2 list-box popup) over the shared tag vocabulary.
 *
 *  - Suggestions are filtered by the ACTUAL query across the whole vocabulary, then limited.
 *  - ↓/↑ move the highlight, Enter picks it (or creates the typed text when nothing is highlighted), Escape closes the
 *    list first and clears the text second, a comma commits too. Multi-word tags are fine; case and duplicates collapse.
 *  - Options commit on pointer-down (never steals focus from the field), so mouse, pen and touch behave alike.
 *  - Every handled key stops propagation, so the page's one-key shortcuts (Space, M, [ ] …) never fire while typing.
 */
export interface TagInputProps {
  tags: string[];
  vocab: TagCount[];
  onChange: (tags: string[]) => void;
  /** Visible label, e.g. "Video tags". */
  label: string;
  /** Accessible name of the text field. */
  inputLabel: string;
  placeholder?: string;
  testId: string;
  /** Tags that are already applied from elsewhere (hidden from suggestions, not editable here). */
  also?: string[];
  limit?: number;
}

export function TagInput({ tags, vocab, onChange, label, inputLabel, placeholder = 'Add a tag, then Enter', testId, also = [], limit = 8 }: TagInputProps) {
  const uid = useId().replace(/:/g, '');
  const listId = `pr-tagbox-${uid}`;
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);

  const q = normalizeTag(text);
  const sugs = useMemo(() => suggestTags(vocab, text, tags, limit), [vocab, text, tags, limit]);
  const exact = q !== '' && (tags.includes(q) || sugs.includes(q));
  const options = useMemo(() => [...sugs.map((t) => ({ tag: t, create: false })), ...(q && !exact ? [{ tag: q, create: true }] : [])], [sugs, q, exact]);
  const showList = open && options.length > 0;
  useEffect(() => { setActive(-1); }, [text]);

  const commit = (raw: string) => {
    const next = addTags(tags, raw);
    setText(''); setActive(-1);
    if (next.join('\n') !== tags.join('\n')) onChange(next);
  };
  const move = (d: 1 | -1) => {
    setOpen(true);
    if (!options.length) return;
    setActive((i) => (i < 0 ? (d === 1 ? 0 : options.length - 1) : (i + d + options.length) % options.length));
  };

  return (
    <div className="pr-tags" data-testid={testId}>
      <span className="pr-tf-label">{label}</span>
      <div className="pr-tagrow" role="list" aria-label={`${label} applied`}>
        {tags.length === 0 && <span className="pr-fine" role="listitem">none yet</span>}
        {tags.slice().sort().map((t) => (
          <span key={t} role="listitem" className="pr-tag on" data-testid={`${testId}-chip`}>#{t}
            <button type="button" className="pr-tag-x" aria-label={`Remove ${label.toLowerCase()} ${t}`} onClick={() => onChange(removeTag(tags, t))}>×</button></span>))}
      </div>
      <div className="pr-combo">
        <input ref={input} type="text" role="combobox" className="pr-tag-input" autoComplete="off" autoCapitalize="none" spellCheck={false}
          aria-label={inputLabel} aria-autocomplete="list" aria-expanded={showList} aria-controls={listId}
          aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
          placeholder={placeholder} value={text} maxLength={80} data-testid={`${testId}-input`}
          onFocus={() => setOpen(true)}
          onChange={(e) => { if (e.target.value.includes(',')) commit(e.target.value); else { setText(e.target.value); setOpen(true); } }}
          onBlur={() => { setOpen(false); if (text.trim()) commit(text); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); move(1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); move(-1); }
            else if (e.key === 'Enter') {
              e.preventDefault(); e.stopPropagation();
              const o = showList && active >= 0 ? options[active] : null;
              commit(o ? o.tag : text); setOpen(false);
            } else if (e.key === 'Escape') {
              e.preventDefault(); e.stopPropagation();
              if (showList) { setOpen(false); setActive(-1); } else if (text) setText(''); else e.currentTarget.blur();
            } else if (e.key === 'Tab') { setOpen(false); }
            else e.stopPropagation();
          }} />
        {showList && (
          <ul className="pr-combo-list" id={listId} role="listbox" aria-label={`${label} suggestions`} data-testid={`${testId}-options`}>
            {options.map((o, i) => (
              <li key={`${o.create ? '+' : ''}${o.tag}`} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={`pr-combo-opt${i === active ? ' active' : ''}${o.create ? ' create' : ''}`}
                data-testid={`${testId}-option`}
                onPointerDown={(e) => { e.preventDefault(); commit(o.tag); setOpen(false); input.current?.focus(); }}
                onMouseEnter={() => setActive(i)}>
                {o.create ? <>Create tag “{o.tag}”</> : <>#{o.tag}{also.includes(o.tag) && <span className="pr-fine"> · also on video</span>}</>}
              </li>))}
          </ul>)}
      </div>
    </div>
  );
}
