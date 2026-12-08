import { openDB, type DBSchema } from 'idb';
import { namespace } from '../../shared/deployment';

export type Rule = { mode: 'once' | 'manual' } | { mode: 'passes' | 'minutes'; count: number };
export interface RoutineItem {
  source?: { videoId: string; videoTitle: string; startMs: number; endMs: number };
  key: string;
  name: string;
  rule?: Rule;
}
export interface Routine {
  id: string;
  name: string;
  rule: Rule;
  items: RoutineItem[];
}
interface RoutineDatabase extends DBSchema {
  lists: { key: string; value: Routine };
}
function connect() {
  return openDB<RoutineDatabase>(namespace + 'practice-lists', 1, {
    upgrade(db) {
      db.createObjectStore('lists', { keyPath: 'id' });
    },
  });
}
export async function readLists() {
  const db = await connect();
  try {
    return await db.getAll('lists');
  } finally {
    db.close();
  }
}
/** Always edit the latest list inside a single transaction, including when two tabs add loops. */
export async function changeList(id: string, change: (list: Routine) => void, initial?: string | Routine) {
  const db = await connect();
  try {
    const tx = db.transaction('lists', 'readwrite');
    const list: Routine | null =
      (await tx.store.get(id)) ??
      (typeof initial === 'string' ? { id, name: initial, rule: { mode: 'once' }, items: [] } : initial ?? null);
    if (!list) throw new Error('This list is unavailable.');
    change(list);
    await tx.store.put(list);
    await tx.done;
  } finally {
    db.close();
  }
}
export function ruleLabel(rule: Rule) {
  switch (rule.mode) {
    case 'manual':
      return 'Until Next';
    case 'once':
      return 'Once';
    case 'minutes':
      return rule.count + ' min';
    case 'passes':
      return rule.count + (rule.count === 1 ? ' pass' : ' passes');
  }
}
