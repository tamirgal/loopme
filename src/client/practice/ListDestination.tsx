import { PracticeActionIcon } from './PracticeActionIcon';
import { useEffect, useRef, useState } from 'react';
import { appendItems, changeList, readLists, type Routine, type Rule } from './routines';
import { Sheet } from './RoutineSheet';

interface Props {
  items: Routine['items'];
  label: string;
  compact?: boolean;
  defaultName?: string;
  rule?: Rule;
  speed?: number;
}

export function ListDestination({ items, label, compact, defaultName = '', rule, speed }: Props) {
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<Routine[]>();
  const [target, setTarget] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    let initial = true;
    const refresh = () => readLists().then(rows => {
      if (!active) return;
      setLists(rows);
      if (initial && !rule && rows.length) setTarget(rows[0].id);
      initial = false;
    })
      .catch(() => { if (active) setError('Could not load your lists. Close and try again.'); });
    void refresh();
    window.addEventListener('loopme-drive-applied', refresh);
    return () => { active = false; window.removeEventListener('loopme-drive-applied', refresh); };
  }, [open, rule]);

  const destination = lists?.find(list => list.id === target);
  const existing = new Set(destination?.items.map(item => item.key));
  const missing = items.filter(item => !existing.has(item.key));
  async function save() {
    if (busy.current || !missing.length || (target ? !destination : !name.trim())) return;
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      await changeList(target || crypto.randomUUID(), list => {
        if (!target && rule) list.rule = rule;
        if (!target && speed !== undefined) list.speed = speed;
        const preserveSpeed = target && rule && (speed ?? 1) !== (list.speed ?? 1);
        appendItems(list, preserveSpeed ? items.map(item => ({ ...item, speed: item.speed ?? speed ?? 1 })) : items, target ? rule : undefined);
      }, target ? undefined : name.trim());
      setNotice('Saved to ' + (destination?.name ?? name.trim()));
      setOpen(false);
    } catch { setError('Could not save to this list. Choose a destination and try again.'); }
    finally { busy.current = false; setSaving(false); }
  }
  return <>
    <button className={compact ? 'pr-add-list' : undefined} aria-haspopup="dialog"
      aria-label={label} title={compact ? label : undefined} disabled={!items.length} onClick={() => {
      setTarget(''); setName(defaultName.slice(0, 80)); setLists(undefined);
      setNotice(''); setError(''); setOpen(true);
    }}>{compact && <PracticeActionIcon name="add" />}<span>{label}</span></button>
    {notice && <small role="status">{notice}</small>}
    {open && <Sheet title={label} close={() => { if (!busy.current) setOpen(false); }}>
      <form onSubmit={e => { e.preventDefault(); void save(); }}>
        {error && <p role="alert">{error}</p>}
        {!lists ? <p>Loading lists…</p> : <>
          <label>Destination
            <select value={target} onChange={e => setTarget(e.target.value)}>
              <option value="">Create a new list</option>
              {lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
            </select>
          </label>
          {!target && <label>List name<input required maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>}
          {destination && <p role="status">{missing.length ? 'Append ' + missing.length + (missing.length === 1 ? ' loop' : ' loops') : 'Already in this list'}</p>}
        </>}
        <footer>
          <button type="button" disabled={saving} onClick={() => setOpen(false)}>Cancel</button>
          <button className="pr-primary" disabled={saving || !lists || !missing.length || !(target ? destination : name.trim())}>{saving ? 'Saving…' : target ? 'Add to list' : 'Create list'}</button>
        </footer>
      </form>
    </Sheet>}
  </>;
}
