import type { Backup, driveStore } from '../api';
import {
  applyBatch,
  makeBatch,
  MAX_BYTES,
  pathOf,
  project,
  renderLibrary,
  same,
  validateBatch,
  type Batch,
  type Conflict,
  type Projection,
  type Registers,
  type Value,
} from './model';

export interface Account {
  id: string;
  email: string;
}
export interface RemoteFile {
  id: string;
  checksum: string;
  size: number;
}
export interface Transport {
  list(): Promise<RemoteFile[]>;
  read(id: string): Promise<Batch>;
  reserve(): Promise<string>;
  create(id: string, batch: Batch): Promise<void>;
}
export interface SyncState {
  account: Account;
  enabled: boolean;
  session: string;
  lastSync: number | null;
  registers: Registers;
  baseline: [string, Value][];
  known: Record<string, { checksum: string; batch: string }>;
  pending: { batch: Batch; file?: string }[];
  conflicts: Conflict[];
}
export type Store = ReturnType<typeof driveStore>;
export function bind(old: SyncState | undefined, account: Account): SyncState {
  if (old && old.account.id !== account.id)
    throw new Error('Choose the Google account already linked to this library.');
  return {
    ...(old ?? { registers: {}, baseline: [], known: {}, pending: [], conflicts: [], lastSync: null }),
    account,
    enabled: true,
    session: crypto.randomUUID(),
  };
}
function check(state: SyncState | undefined, session: string): SyncState {
  if (!state?.enabled || state.session !== session) throw new Error('Drive connection changed.');
  return state;
}
function enqueue(s: SyncState, b: Batch) {
  if (new Blob([JSON.stringify(b)]).size > MAX_BYTES) {
    // Partition large imports at video boundaries so each file can stand on its own.
    const videos = new Map<string, Batch['writes']>();
    for (const w of b.writes) {
      const [id] = pathOf(w.key);
      const writes = videos.get(id) ?? [];
      writes.push(w);
      videos.set(id, writes);
    }
    if (videos.size === 1)
      throw new Error(
        'Changes for one video exceed the 4 MiB Drive file limit. Your edits are saved locally.',
      );
    const groups = [...videos.values()],
      mid = Math.ceil(groups.length / 2);
    for (const half of [groups.slice(0, mid), groups.slice(mid)]) {
      enqueue(s, { ...b, id: crypto.randomUUID(), writes: half.flat() });
    }
    return;
  }
  validateBatch(b);
  applyBatch(s.registers, b);
  s.pending.push({ batch: b });
}
function capture(s: SyncState, local: Backup) {
  const view = project(local);
  const batch = makeBatch(new Map(s.baseline), view, s.registers);
  if (batch) enqueue(s, batch);
  return view;
}
function publishView(s: SyncState, local: Backup, view: Projection) {
  const { backup, conflicts } = renderLibrary(s.registers, local, view);
  s.conflicts = conflicts;
  const projected = project(backup);
  const changed =
    view.size !== projected.size || [...view].some(([k, v]) => !same(v, projected.get(k)));
  s.baseline = [...projected];
  return changed ? backup : undefined;
}

interface Download {
  file: RemoteFile;
  batch: Batch;
}

// Drive can return changes in any order. Replay ancestors before descendants in linear time.
function replayOrder(downloads: Download[], applied: Set<string>): Download[] {
  const waiting = new Map<string, Download[]>(),
    count = new Map<Download, number>();
  const ready: Download[] = [];
  for (const entry of downloads) {
    const parents = new Set(
      entry.batch.writes.flatMap((w) => w.replaces).filter((id) => !applied.has(id)),
    );
    if (!parents.size) ready.push(entry);
    count.set(entry, parents.size);
    for (const parent of parents) {
      const children = waiting.get(parent) ?? [];
      children.push(entry);
      waiting.set(parent, children);
    }
  }
  for (let i = 0; i < ready.length; i++) {
    const id = ready[i].batch.id;
    for (const entry of waiting.get(id) ?? []) {
      const remaining = count.get(entry)! - 1;
      count.set(entry, remaining);
      if (!remaining) ready.push(entry);
    }
    waiting.delete(id);
  }
  if (ready.length !== downloads.length)
    throw new Error('Drive history is incomplete. Restore missing files or retry.');
  return ready;
}
const MAX_HISTORY_BYTES = 128 * 1024 * 1024;
export async function runSync(
  store: Store,
  drive: Transport,
  session: string,
  signal: AbortSignal,
  beforeApply?: () => Promise<void>,
  onApplied?: () => void,
) {
  const guard = async () => {
    signal.throwIfAborted();
    return check(await store.state(), session);
  };
  const initial = await guard();
  const files = await drive.list();
  const listed = new Map(files.map((f) => [f.id, f]));
  for (const [id, known] of Object.entries(initial.known)) {
    if (listed.get(id)?.checksum !== known.checksum)
      throw new Error(
        'Drive history was moved to trash, removed or edited. Restore the original files in Drive, then retry.',
      );
  }
  let historyBytes = files.reduce((bytes, f) => bytes + f.size, 0);
  if (historyBytes > MAX_HISTORY_BYTES)
    throw new Error('Drive sync history exceeds the 128 MiB limit. Local edits are retained.');
  const incoming: { file: RemoteFile; batch: Batch }[] = [];
  for (const file of files) {
    if (initial.known[file.id]) continue;
    if (file.size > MAX_BYTES) throw new Error('Drive change file exceeds the supported size.');
    signal.throwIfAborted();
    incoming.push({ file, batch: validateBatch(await drive.read(file.id)) });
  }
  // Compare against the persisted baseline inside the same transaction as applying remote changes.
  // This captures edits from all routes and tabs, including edits made during the download.
  await beforeApply?.();
  const changed = await store.update((old, local) => {
    signal.throwIfAborted();
    const s = check(old, session),
      view = capture(s, local);
    const applied = new Set([
      ...Object.values(s.known).map((f) => f.batch),
      ...s.pending.map((p) => p.batch.id),
    ]);
    const knownBatches = new Map(Object.values(s.known).map((f) => [f.batch, f]));
    for (const { file, batch } of replayOrder(incoming, applied)) {
      const existing = knownBatches.get(batch.id);
      if (existing && existing.checksum !== file.checksum)
        throw new Error('Conflicting Drive history files.');
      const pending = s.pending.find((p) => p.batch.id === batch.id);
      if (pending && !same(pending.batch, batch))
        throw new Error('Drive content differs from the queued edit.');
      if (!applied.has(batch.id)) applyBatch(s.registers, batch);
      s.known[file.id] = { checksum: file.checksum, batch: batch.id };
      knownBatches.set(batch.id, s.known[file.id]);
      s.pending = s.pending.filter((p) => p.batch.id !== batch.id);
      applied.add(batch.id);
    }
    const library = publishView(s, local, view);
    return { state: s, library, result: !!library };
  });
  if (changed) onApplied?.();
  for (;;) {
    const s = await guard(),
      next = s.pending[0];
    if (!next) break;
    if (
      Object.keys(s.known).length >= 20000 ||
      historyBytes + new Blob([JSON.stringify(next.batch)]).size > MAX_HISTORY_BYTES
    ) {
      throw new Error('Drive history is at capacity. New changes are saved only on this device.');
    }
    const file = next.file ?? (await drive.reserve());
    await store.update((old) => {
      const state = check(old, session),
        p = state.pending[0];
      if (p?.batch.id !== next.batch.id || (p.file && p.file !== file))
        throw new Error('Another tab is syncing. Retry.');
      p.file = file;
      return { state, result: null };
    });
    await guard();
    await drive.create(file, next.batch);
    // A confirmed push stays queued until observed by list/read. This also handles lost upload responses.
    const actual = await drive.read(file);
    if (!same(actual, next.batch)) throw new Error('Drive upload verification failed.');
    const confirmed = await drive.list();
    historyBytes = confirmed.reduce((bytes, f) => bytes + f.size, 0);
    const metadata = confirmed.find((f) => f.id === file);
    if (!metadata) throw new Error('Waiting for Drive to list the saved edit.');
    await store.update((old) => {
      const state = check(old, session);
      state.known[file] = { checksum: metadata.checksum, batch: next.batch.id };
      state.pending = state.pending.filter((p) => p.batch.id !== next.batch.id);
      return { state, result: null };
    });
  }
  await store.update((old) => {
    const state = check(old, session);
    state.lastSync = Date.now();
    return { state, result: null };
  });
  return changed;
}

export async function resolve(
  store: Store,
  session: string,
  conflict: Conflict,
  choice: Value,
  keepBoth = false,
) {
  return store.update((old, local) => {
    const s = check(old, session),
      view = capture(s, local);
    const current = renderLibrary(s.registers, local, view).conflicts.find(
      (c) => c.key === conflict.key && !!c.excessTags === !!conflict.excessTags,
    );
    if (!current || !current.values.some((v) => same(v, choice)))
      throw new Error('This conflict changed. Sync and review it again.');
    const versions = current.versions;
    if (!same(versions, conflict.versions))
      throw new Error('This conflict changed. Sync and review it again.');
    const [videoId, itemId, field] = pathOf(conflict.key);
    if (keepBoth && itemId && field !== 'present') {
      const original = local.items.find((i) => i.videoId === videoId && i.id === itemId);
      if (!original) throw new Error('The passage changed. Review it again.');
      const copy = { ...original, id: crypto.randomUUID() };
      const alternate = conflict.values.find((v) => !same(v, choice))!;
      if (field === 'timing' && Array.isArray(alternate)) [copy.startMs, copy.endMs] = alternate;
      else if ((field === 'name' || field === 'notes') && typeof alternate === 'string')
        copy[field] = alternate;
      const copies = makeBatch(view, project({ ...local, items: [...local.items, copy] }), s.registers);
      if (copies) enqueue(s, copies);
    }
    const writes: Batch['writes'] = [];
    if (conflict.excessTags) {
      const key = JSON.stringify([videoId, itemId, 'tag', choice]);
      writes.push({ key, value: false, replaces: Object.keys(s.registers[key]) });
    } else {
      writes.push({ key: conflict.key, value: choice, replaces: versions });
      if (field === 'present' && choice === false) {
        for (const [key, candidates] of Object.entries(s.registers)) {
          const [v, i, f] = pathOf(key);
          // Clear observed descendants and old tag membership, including edits concurrent with the original delete.
          if (
            key !== conflict.key &&
            v === videoId &&
            (itemId === null || i === itemId) &&
            (f === 'present' || f === 'tag')
          ) {
            writes.push({ key, value: false, replaces: Object.keys(candidates) });
          }
        }
      }
    }
    enqueue(s, { format: 'LoopMe Drive', version: 1, id: crypto.randomUUID(), writes });
    const library = publishView(s, local, view);
    return { state: s, library, result: null };
  });
}
