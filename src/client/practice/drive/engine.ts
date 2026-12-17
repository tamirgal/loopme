import { checksumOf, decodePack, encodePack, type PackStorage } from './packs';
import { downloadHistory, DOWNLOAD_CONCURRENCY } from './downloads';
import {
  CHECKPOINT_INTERVAL,
  MAX_CHECKPOINT_BYTES,
  createCheckpoint,
  decodeCheckpoint,
  digestText,
  type CheckpointStorage,
} from './checkpoint';
import {
  checkedRead,
  readBase,
  rollover,
  retireSlice,
  appendLedger,
  type Ledger,
  type Published,
} from './generation';
import { planRecovery, recoveryFingerprint, type RecoveryChoice } from './recovery';
import { validateBackup, type Backup, type driveStore } from '../api';
import {
  applyBatch,
  editFileKind,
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
  checkpoints?: CheckpointStorage;
  packs?: PackStorage;
  openLedger?(
    files: RemoteFile[],
    account: string,
    known?: SyncState['known'],
  ): Promise<Ledger | undefined>;
  list(): Promise<RemoteFile[]>;
  lookupEdit?(id: string, kind: string): Promise<RemoteFile>;
  read(id: string): Promise<Batch>;
  readVerified?(file: RemoteFile): Promise<Batch>;
  reserve(): Promise<string>;
  create(id: string, batch: Batch): Promise<void>;
}
export interface SyncState {
  account: Account;
  enabled: boolean;
  reconnectOnOpen?: boolean;
  session: string;
  lastSync: number | null;
  compact?: { library: string; generation: number; revision: string };
  recovery?: { library: string; generation: number };
  recoveryImport?: {
    id: string;
    source: string;
    library: Backup;
    revision: string;
    generation: number;
    file: string;
    batch: Batch | null;
  };
  registers: Registers;
  baseline: [string, Value][];
  known: Record<string, { checksum: string; batch: string }>;
  // Directly verified uploads whose IDs have yet to appear in the changes feed.
  awaitingListing?: Record<string, string>;
  pending: { batch: Batch; file?: string }[];
  conflicts: Conflict[];
}
export type Store = ReturnType<typeof driveStore>;
export function bind(old: SyncState | undefined, account: Account): SyncState {
  if (old && old.account.id !== account.id)
    throw new Error('Choose the Google account already linked to this library.');
  return {
    ...(old ?? {
      registers: {},
      baseline: [],
      known: {},
      pending: [],
      conflicts: [],
      lastSync: null,
    }),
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
  // Keep newer fields in separate files so older clients can still read passage edits.
  const groups = new Map<string, Batch['writes']>();
  for (const write of b.writes) {
    const kind = editFileKind(write.key);
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind)!.push(write);
  }
  if (groups.size > 1) {
    for (const writes of groups.values()) enqueue(s, { ...b, id: crypto.randomUUID(), writes });
    return;
  }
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
  const projected = project(backup);
  // Merged membership can extend the raw order candidate shown on this device.
  // Record the choices that a later review of this materialized library will see.
  s.conflicts = conflicts.some((c) => pathOf(c.key)[2] === 'listItems')
    ? renderLibrary(s.registers, backup, projected).conflicts
    : conflicts;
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
export function replayOrder(downloads: Download[], applied: Set<string>): Download[] {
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
export interface SyncProgress {
  label: string;
  completed?: number;
  total?: number;
}
type ReportProgress = (progress: SyncProgress) => void;

export async function runSync(
  store: Store,
  drive: Transport,
  session: string,
  signal: AbortSignal,
  beforeApply?: () => Promise<void>,
  onApplied?: () => void,
  report?: ReportProgress,
) {
  const guard = async () => {
    signal.throwIfAborted();
    return check(await store.state(), session);
  };
  const initial = await guard();
  report?.({ label: 'Checking Drive for changes' });
  const files = await drive.list();
  const ledger = await drive.openLedger?.(files, initial.account.id, initial.known);
  if (ledger) return syncLedger(store, ledger, session, signal, beforeApply, onApplied, report);
  if (initial.compact || initial.recovery)
    throw new Error('The compact Drive library is missing. Your local library is retained.');
  const listed = new Map(files.map((f) => [f.id, f]));
  const nowListed = Object.keys(initial.awaitingListing ?? {}).filter((id) => listed.has(id));
  for (const [id, known] of Object.entries(initial.known)) {
    const kind = initial.awaitingListing?.[id];
    if (!listed.has(id) && kind && drive.lookupEdit) {
      const file = await drive.lookupEdit(id, kind);
      listed.set(file.id, file);
    }
    if (listed.get(id)?.checksum !== known.checksum)
      throw new Error(
        'Drive history was moved to trash, removed or edited. Restore the original files in Drive, then retry.',
      );
  }
  let historyBytes = [...listed.values()].reduce((bytes, f) => bytes + f.size, 0);
  if (historyBytes > MAX_HISTORY_BYTES)
    throw new Error('Drive sync history exceeds the 128 MiB limit. Local edits are retained.');
  const seed = await selectCheckpoint(drive.checkpoints, initial, listed, signal, undefined, report);
  const pendingIds = new Set(initial.pending.map((p) => p.batch.id));
  const missing = files.filter((file) => {
    const covered = seed?.known[file.id];
    // Verify the original batch before discarding an outbox entry whose acknowledgement was lost.
    return covered ? pendingIds.has(covered.batch) : !initial.known[file.id];
  });
  const remaining = new Map(missing.map((f) => [f.id, f.checksum]));
  await store.pruneDownloads(initial.account.id, remaining).catch(() => {});
  const bundled: Download[] = [];
  if (drive.packs && missing.length >= SNAPSHOT_INTERVAL) {
    try {
      const packs = await drive.packs.list();
      const newest = packs.filter((p) => p.size <= MAX_BYTES && p.count <= files.length)
        .sort((a, b) => b.count - a.count)[0];
      if (newest) {
        report?.({ label: 'Downloading grouped changes' });
        const entries = await decodePack(await drive.packs.read(newest.id), newest.digest, initial.account.id, listed);
        for (const file of missing) {
          const batch = entries.get(file.id);
          if (batch) bundled.push({ file, batch });
        }
      }
    } catch { signal.throwIfAborted(); } // A stale or incomplete pack cannot change the merge.
  }
  const packed = new Set(bundled.map((entry) => entry.file.id));
  const incoming = bundled.concat(await downloadHistory(missing.filter((file) => !packed.has(file.id)),
    drive, store, initial.account.id, signal, report));
  const receivedIds = new Set(incoming.map(({ batch }) => batch.id));
  // Compare against the persisted baseline inside the same transaction as applying remote changes.
  // This captures edits from all routes and tabs, including edits made during the download.
  report?.({ label: 'Applying changes on this device' });
  await beforeApply?.();
  const changed = await store.update((old, local) => {
    signal.throwIfAborted();
    const s = check(old, session),
      view = capture(s, local);
    if (seed) {
      if (!same(s.known, initial.known) || s.pending.some((p) => seed.batchIds.has(p.batch.id) && !receivedIds.has(p.batch.id)))
        throw new Error('Drive changed in another tab. Retry.');
      s.known = seed.known;
      s.registers = seed.registers;
      // capture() above represents local edits against the old view.
      for (const p of s.pending) {
        if (!seed.batchIds.has(p.batch.id)) applyBatch(s.registers, p.batch);
      }
    }
    for (const id of nowListed) {
      if (s.awaitingListing) delete s.awaitingListing[id];
    }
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
  let uploaded = 0;
  for (;;) {
    const s = await guard(),
      next = s.pending[0];
    if (!next) break;
    report?.({ label: 'Uploading change files', completed: uploaded, total: uploaded + s.pending.length });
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
    report?.({ label: 'Files uploaded · verifying with Drive', completed: uploaded + 1, total: uploaded + s.pending.length });
    // Read back the frozen batch even after a retried upload with the same reserved ID.
    const [body, inventory] = await Promise.allSettled([drive.read(file), drive.list()]);
    if (body.status === 'rejected') throw body.reason;
    if (inventory.status === 'rejected') throw inventory.reason;
    const actual = body.value, confirmed = inventory.value;
    if (!same(actual, next.batch)) throw new Error('Drive upload verification failed.');
    for (const entry of confirmed) listed.set(entry.id, entry);
    const kind = editFileKind(next.batch.writes[0].key);
    const inFeed = confirmed.find((f) => f.id === file);
    const metadata = inFeed ?? await drive.lookupEdit?.(file, kind);
    if (!metadata) throw new Error('Waiting for Drive to list the saved edit.');
    if (!inFeed) {
      const bytes = new TextEncoder().encode(JSON.stringify(next.batch));
      if (metadata.id !== file || metadata.size !== bytes.length || metadata.checksum !== checksumOf(bytes))
        throw new Error('Drive upload verification failed.');
    }
    listed.set(file, metadata);
    historyBytes = [...listed.values()].reduce((bytes, f) => bytes + f.size, 0);
    await store.update((old) => {
      const state = check(old, session);
      if (!inFeed) (state.awaitingListing ??= {})[file] = kind;
      state.known[file] = { checksum: metadata.checksum, batch: next.batch.id };
      state.pending = state.pending.filter((p) => p.batch.id !== next.batch.id);
      return { state, result: null };
    });
    uploaded++;
  }
  report?.({ label: 'Finishing sync' });
  await store.update((old) => {
    const state = check(old, session);
    state.lastSync = Date.now();
    return { state, result: null };
  });
  if (incoming.length) await store.removeDownloads(initial.account.id, missing).catch(() => {});
  return changed;
}

// Each snapshot is an accelerator. Original immutable edits remain authoritative.
const SNAPSHOT_INTERVAL = 8;

async function selectCheckpoint(
  storage: CheckpointStorage | undefined, state: Pick<SyncState, 'account' | 'known'>,
  listed: Map<string, RemoteFile>, signal: AbortSignal,
  catalog?: Awaited<ReturnType<CheckpointStorage['listCheckpoints']>>,
  report?: ReportProgress,
) {
  const localCount = Object.keys(state.known).length;
  if (!storage || listed.size - localCount < SNAPSHOT_INTERVAL) return;
  const directWaves = Math.ceil((listed.size - localCount) / DOWNLOAD_CONCURRENCY);
  let missingBytes = 0;
  for (const file of listed.values()) if (!state.known[file.id]) missingBytes += file.size;
  // One sequential request is budgeted like 128 KiB of payload on a mobile link.
  const budget = (count: number) => missingBytes +
    (directWaves - 1 - Math.ceil((listed.size - count) / DOWNLOAD_CONCURRENCY)) * 128 * 1024;
  const candidates = (catalog ?? await storage.listCheckpoints().catch(() => { signal.throwIfAborted(); return []; }))
    .filter((c) => c.count > localCount + 1 && c.count <= listed.size && c.size <= Math.min(MAX_CHECKPOINT_BYTES, budget(c.count)))
    .sort((a, b) => b.count - a.count);
  for (const candidate of candidates.slice(0, 2)) {
    signal.throwIfAborted();
    try {
      report?.({ label: 'Downloading library snapshot' });
      const seed = await decodeCheckpoint(await storage.readCheckpoint(candidate.id),
        candidate.digest, state.account.id, listed);
      if (Object.keys(seed.known).length !== candidate.count ||
          Object.entries(state.known).some(([id, receipt]) =>
            seed.known[id]?.batch !== receipt.batch || seed.known[id]?.checksum !== receipt.checksum)) continue;
      const batchIds = new Set(Object.values(seed.known).map((r) => r.batch));
      return { ...seed, batchIds };
    } catch {
      signal.throwIfAborted();
    }
  }
}

export async function refreshCheckpoint(store: Store, drive: Transport, session: string, signal: AbortSignal) {
  const storage = drive.checkpoints;
  const state = check(await store.state(), session);
  const count = Object.keys(state.known).length;
  if (!storage || state.compact || state.recovery || state.pending.length || count < SNAPSHOT_INTERVAL) return;
  const catalog = await storage.listCheckpoints();
  if (catalog.some((c) => c.count <= count && count - c.count < SNAPSHOT_INTERVAL)) return;
  const latest = Math.max(0, ...catalog.map((c) => c.count));
  const packTail = latest > 0 && count > latest && count - latest < 32 ? drive.packs : undefined;
  if (packTail && (await packTail.list()).some((p) => p.count <= count && count - p.count < SNAPSHOT_INTERVAL)) return;
  const files = await drive.list();
  if (count !== files.length || files.some((f) => state.known[f.id]?.checksum !== f.checksum)) return;
  const listed = new Map(files.map((f) => [f.id, f]));
  // Build exclusively from confirmed Drive content, independently of buffered local edits.
  const seed = await selectCheckpoint(storage, { account: state.account, known: {} }, listed, signal, catalog);
  const registers = seed?.registers ?? {};
  const seen = seed?.batchIds ?? new Set<string>();
  const missing = files.filter((f) => !seed?.known[f.id]);
  const downloads = await downloadHistory(missing, drive, store, state.account.id, signal);
  if (packTail && seed && missing.length >= SNAPSHOT_INTERVAL && missing.length < 32) {
    const text = encodePack(state.account.id, downloads);
    if (text) {
      const digest = await digestText(text);
      const id = await drive.reserve();
      check(await store.state(), session);
      signal.throwIfAborted();
      await packTail.write(id, text, digest, count);
      await decodePack(await packTail.read(id), digest, state.account.id, listed);
      await store.removeDownloads(state.account.id, missing);
      return;
    }
  }
  for (const { file, batch } of replayOrder(downloads, seen)) {
    if (state.known[file.id].batch !== batch.id) throw new Error('Drive edit identity changed.');
    if (!seen.has(batch.id)) applyBatch(registers, batch);
    seen.add(batch.id);
  }
  const text = JSON.stringify(createCheckpoint(state.account.id, state.known, registers));
  if (new Blob([text]).size > MAX_CHECKPOINT_BYTES) return;
  const digest = await digestText(text);
  const slots = catalog.filter((c) => c.rolling).sort((a, b) => a.count - b.count);
  const slot = storage.replaceCheckpoint && slots.length >= 2 ? slots[0] : undefined;
  let id = slot?.id ?? await drive.reserve();
  check(await store.state(), session);
  signal.throwIfAborted();
  if (slot && storage.replaceCheckpoint) id = await storage.replaceCheckpoint(slot, text, digest, count) || id;
  else await storage.writeCheckpoint(id, text, digest, count);
  await decodeCheckpoint(await storage.readCheckpoint(id), digest, state.account.id, listed);
  await store.removeDownloads(state.account.id, missing);
}

function emptyLibrary(): Backup {
  return { format: 'LoopMe', version: 1, videos: [], items: [] };
}
async function readConfirmed(ledger: Ledger, p: Published, report?: ReportProgress) {
  report?.({ label: 'Reading Drive library' });
  const registers = await readBase(ledger, p.head);
  const seen = new Set(Object.values(registers).flatMap((c) => Object.keys(c)));
  let bytes = 0;
  for (const [index, entry] of p.head.tail.entries()) {
    report?.({ label: 'Downloading change files', completed: index, total: p.head.tail.length });
    const text = await checkedRead(ledger, entry.ref);
    const size = new Blob([text]).size;
    bytes += size;
    if (size > MAX_BYTES || bytes > MAX_HISTORY_BYTES)
      throw new Error('Drive changes exceed the supported replay size. Your library is retained.');
    const batch = validateBatch(JSON.parse(text));
    if (batch.id !== entry.batch || seen.has(batch.id))
      throw new Error('Invalid Drive generation tail.');
    for (const w of batch.writes)
      for (const parent of w.replaces)
        if (!seen.has(parent)) throw new Error('Incomplete Drive generation.');
    applyBatch(registers, batch);
    seen.add(batch.id);
  }
  return registers;
}
export async function syncLedger(
  store: Store,
  ledger: Ledger,
  session: string,
  signal: AbortSignal,
  beforeApply?: () => Promise<void>,
  onApplied?: () => void,
  report?: ReportProgress,
) {
  const guard = async () => {
    signal.throwIfAborted();
    return check(await store.state(), session);
  };
  const initial = await guard(),
    p = await ledger.load(),
    h = p.head;
  if (
    h.account !== initial.account.id ||
    (initial.compact && h.library !== initial.compact.library)
  )
    throw new Error('Drive library identity changed.');
  if (initial.compact && h.generation < initial.compact.generation)
    throw new Error('Drive generation moved backwards.');
  if (
    initial.recovery ||
    (initial.compact && initial.compact.generation !== h.generation) ||
    (!initial.compact && (Object.keys(initial.known).length || initial.pending.length))
  ) {
    await readConfirmed(ledger, p, report);
    await store.update((old) => {
      const s = check(old, session);
      s.recovery = { library: h.library, generation: h.generation };
      return { state: s, result: null };
    });
    throw new Error('Drive history was compacted. Review this device before syncing.');
  }
  const confirmed =
    initial.compact?.revision === p.revision && !initial.pending.length
      ? initial.registers
      : await readConfirmed(ledger, p, report);
  await beforeApply?.();
  report?.({ label: 'Applying changes on this device' });
  const pending = await store.update((old, local) => {
    signal.throwIfAborted();
    const s = check(old, session);
    if (s.recovery || s.compact?.revision !== initial.compact?.revision)
      throw new Error('Drive changed in another tab. Retry.');
    const view = capture(s, local);
    // Acknowledged batch bytes were verified on upload. A retry must also
    // agree with the exact digest before removing an item from the outbox.
    s.registers = structuredClone(confirmed);
    for (const item of s.pending)
      if (!h.tail.some((e) => e.batch === item.batch.id)) applyBatch(s.registers, item.batch);
    const library = publishView(s, local, view);
    s.compact = { library: h.library, generation: h.generation, revision: p.revision };
    return { state: s, library, result: { entries: s.pending, changed: !!library } };
  });
  if (pending.changed) onApplied?.();
  if (h.preparing && pending.entries.length) {
    report?.({ label: 'Updating library checkpoint' });
    await rollover(ledger, p, confirmed, guard);
    throw new Error('Drive advanced. Retry to review your saved edits.');
  }
  if (pending.entries.length) {
    report?.({ label: 'Preparing files for upload' });
    const reserved = new Map<string, string>();
    for (const entry of pending.entries) {
      const candidate = entry.file ?? (await ledger.reserve());
      const saved = await store.update((old) => {
        const s = check(old, session),
          item = s.pending.find((e) => e.batch.id === entry.batch.id);
        if (!item) throw new Error('Drive queue changed. Retry.');
        item.file ??= candidate;
        return { state: s, result: item.file };
      });
      reserved.set(entry.batch.id, saved);
    }
    await appendLedger(
      ledger,
      p,
      pending.entries.map((e) => e.batch),
      guard,
      reserved,
      (completed) => report?.({ label: 'Uploading change files', completed, total: pending.entries.length }),
    );
    const actual = await ledger.load();
    if (actual.head.generation !== h.generation) throw new Error('Drive advanced. Retry.');
    for (const [index, { batch }] of pending.entries.entries()) {
      report?.({ label: 'Verifying uploaded files', completed: index, total: pending.entries.length });
      const entry = actual.head.tail.find((e) => e.batch === batch.id);
      if (!entry || !same(JSON.parse(await checkedRead(ledger, entry.ref)), batch))
        throw new Error('Drive did not confirm the queued edit.');
    }
    const ids = new Set(pending.entries.map((e) => e.batch.id));
    await store.update((old) => {
      const s = check(old, session);
      s.pending = s.pending.filter((e) => !ids.has(e.batch.id));
      s.lastSync = Date.now();
      return { state: s, result: null };
    });
  } else if (
    h.preparing ||
    (h.tail.length >= (ledger.rolloverInterval ?? CHECKPOINT_INTERVAL) && !initial.recoveryImport)
  ) {
    report?.({ label: 'Updating library checkpoint' });
    await rollover(ledger, p, confirmed, guard);
    // Adopt through the same recovery gate if any local edits raced rollover.
    const next = await ledger.load();
    if (next.head.generation === h.generation + 1 && !next.head.tail.length) {
      const base = await readBase(ledger, next.head);
      await beforeApply?.();
      await store.update((old, local) => {
        const s = check(old, session),
          view = capture(s, local);
        if (s.pending.length || s.compact?.revision !== p.revision)
          return { state: s, result: null };
        s.registers = base;
        const library = publishView(s, local, view);
        s.compact = {
          library: h.library,
          generation: next.head.generation,
          revision: next.revision,
        };
        s.lastSync = Date.now();
        return { state: s, library, result: null };
      });
    }
    onApplied?.();
  } else {
    await retireSlice(ledger, p, guard);
    await store.update((old) => {
      const s = check(old, session);
      s.lastSync = Date.now();
      return { state: s, result: null };
    });
  }
  return pending.changed;
}
export async function previewRecovery(store: Store, ledger: Ledger, session: string) {
  const p = await ledger.load(),
    registers = await readConfirmed(ledger, p);
  return store.update((old, local) => {
    const s = check(old, session);
    if (!s.recovery || s.recovery.library !== p.head.library || s.account.id !== p.head.account)
      throw new Error('Drive recovery account changed.');
    const remote = renderLibrary(registers, emptyLibrary(), new Map());
    const locked = remote.conflicts.map((c) => {
      const [v, i] = pathOf(c.key);
      return JSON.stringify([v, i ?? '']);
    });
    return {
      state: s,
      result: {
        revision: p.revision,
        device: local,
        remote: remote.backup,
        locked,
        source: recoveryFingerprint(local),
      },
    };
  });
}
export type RecoveryPreview = Awaited<ReturnType<typeof previewRecovery>>;
export async function applyRecovery(
  store: Store,
  ledger: Ledger,
  session: string,
  signal: AbortSignal,
  preview: RecoveryPreview,
  choices: Record<string, RecoveryChoice>,
  flush: () => Promise<void>,
) {
  const guard = async () => {
    signal.throwIfAborted();
    return check(await store.state(), session);
  };
  const state = await guard(),
    p = await ledger.load();
  if (
    !state.recovery ||
    p.head.library !== state.recovery.library ||
    p.head.account !== state.account.id
  )
    throw new Error('Drive recovery identity changed.');
  await flush();
  const registers = await readConfirmed(ledger, p);
  const file = state.recoveryImport?.file ?? (await ledger.reserve());
  const journal = await store.update((old, local) => {
    const s = check(old, session);
    if (s.recoveryImport) return { state: s, result: s.recoveryImport };
    if (preview.revision !== p.revision || recoveryFingerprint(local) !== preview.source)
      throw new Error('The library changed. Refresh the review before applying.');
    const { library } = planRecovery(local, preview.remote, new Set(preview.locked), choices);
    const batch = makeBatch(project(preview.remote), project(validateBackup(library)), registers);
    if (batch && new Blob([JSON.stringify(batch)]).size > MAX_BYTES)
      throw new Error('Selected changes exceed the 4 MiB upload limit. Review fewer entries.');
    s.recoveryImport = {
      id: crypto.randomUUID(),
      source: preview.source,
      revision: p.revision,
      generation: p.head.generation,
      file,
      library: local,
      batch,
    };
    return { state: s, result: s.recoveryImport };
  });
  const batch = journal.batch;
  if (batch && !p.head.tail.some((e) => e.batch === batch.id)) {
    if (p.revision !== journal.revision) {
      // Fresh approval is required even if an earlier import was absorbed by rollover.
      await store.update((old) => {
        const s = check(old, session);
        delete s.recoveryImport;
        return { state: s, result: null };
      });
      throw new Error('Drive changed. Refresh the review before applying.');
    }
    await appendLedger(ledger, p, [batch], guard, new Map([[batch.id, journal.file]]));
  }
  const final = await ledger.load();
  if (batch) {
    const entry = final.head.tail.find((e) => e.batch === batch.id);
    if (!entry || !same(JSON.parse(await checkedRead(ledger, entry.ref)), batch))
      throw new Error('Import confirmation unavailable. Your local recovery copy is retained.');
  } else if (final.revision !== journal.revision) {
    await store.update((old) => {
      const s = check(old, session);
      delete s.recoveryImport;
      return { state: s, result: null };
    });
    throw new Error('Drive changed. Refresh the review before replacing this device.');
  }
  const latest = await readConfirmed(ledger, final);
  await flush();
  await guard();
  const adopted = await store.update((old, local) => {
    const s = check(old, session);
    if (recoveryFingerprint(local) !== journal.source) {
      delete s.recoveryImport;
      return { state: s, result: false };
    }
    s.registers = latest;
    s.pending = [];
    s.known = {};
    s.compact = {
      library: final.head.library,
      generation: final.head.generation,
      revision: final.revision,
    };
    const library = publishView(s, local, project(local));
    delete s.recovery;
    delete s.recoveryImport;
    s.lastSync = Date.now();
    return { state: s, library, result: true };
  });
  if (!adopted)
    throw new Error(
      'This device changed during recovery. Your changes were preserved. Review again.',
    );
}

export async function resolve(
  store: Store,
  session: string,
  conflict: Conflict,
  choice: Value,
  keepBoth = false,
) {
  return resolveMany(store, session, [{ conflict, choice, keepBoth }]);
}
export interface Decision {
  conflict: Conflict;
  choice: Value;
  keepBoth?: boolean;
}
export function resolveMany(store: Store, session: string, decisions: Decision[]) {
  return store.update((old, local) => {
    const s = check(old, session);
    const view = capture(s, local);
    const currentConflicts = renderLibrary(s.registers, local, view).conflicts;
    const identity = (c: Conflict) => JSON.stringify([c.key, !!c.excessTags]);
    const byKey = new Map(currentConflicts.map((c) => [identity(c), c]));
    const writes: Batch['writes'] = [];
    const copies = new Map<string, Partial<Backup['items'][number]>>();
    const removed = decisions.filter(
      (d) => pathOf(d.conflict.key)[2] === 'present' && d.choice === false,
    );
    for (const { conflict, choice, keepBoth } of decisions) {
      const current = byKey.get(identity(conflict));
      byKey.delete(identity(conflict));
      if (
        !current ||
        !same(current.versions, conflict.versions) ||
        (conflict.displayed !== undefined && !same(current.displayed, conflict.displayed)) ||
        !current.values.some((v) => same(v, choice))
      )
        throw new Error('A conflict changed. Review the updated choices and try again.');
      const versions = current.versions;
      const [videoId, itemId, field] = pathOf(conflict.key);
      if (
        removed.some((d) => {
          const [v, i] = pathOf(d.conflict.key);
          return d.conflict !== conflict && v === videoId && (!i || i === itemId);
        })
      )
        throw new Error(
          'A deletion includes another planned change. Leave that change for later or keep the passage.',
        );
      if (keepBoth) {
        if (!itemId || !['name', 'notes', 'timing'].includes(field) || current.values.length !== 2)
          throw new Error('These versions cannot be kept as two passages.');
        const entity = JSON.stringify([videoId, itemId]);
        const copy = copies.get(entity) ?? {};
        const alternate = conflict.values.find((v) => !same(v, choice))!;
        if (field === 'timing' && Array.isArray(alternate)) [copy.startMs, copy.endMs] = alternate;
        else if ((field === 'name' || field === 'notes') && typeof alternate === 'string')
          copy[field] = alternate;
        copies.set(entity, copy);
      }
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
              (f === 'present' || f === 'tag' || f === 'scoreNote' || f === 'listEntry')
            ) {
              writes.push({ key, value: false, replaces: Object.keys(candidates) });
            }
          }
        }
      }
    }
    if (writes.length)
      enqueue(s, { format: 'LoopMe Drive', version: 1, id: crypto.randomUUID(), writes });
    const changed = publishView(s, local, view);
    if (!copies.size) return { state: s, library: changed, result: null };
    const library = changed ?? local;
    const extra = library.items.flatMap((item) => {
      const patch = copies.get(JSON.stringify([item.videoId, item.id]));
      return patch ? [{ ...item, ...patch, id: crypto.randomUUID() }] : [];
    });
    if (extra.length !== copies.size) throw new Error('A passage changed. Review it again.');
    const base = project(library);
    const batch = makeBatch(
      base,
      project({ ...library, items: [...library.items, ...extra] }),
      s.registers,
    );
    if (batch) enqueue(s, batch);
    return { state: s, library: publishView(s, library, base), result: null };
  });
}
