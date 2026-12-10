import type { PracticeLoop } from '../../shared/practice';

export type LoopPatch = Partial<Pick<PracticeLoop, 'name' | 'notes' | 'startMs' | 'endMs' | 'tags' | 'starred'>>;

export interface LoopApi {
  add(body: { startMs: number; endMs?: number | null; name?: string; notes?: string }): Promise<PracticeLoop>;
  patch(id: string, patch: LoopPatch): Promise<unknown>;
  del(id: string): Promise<unknown>;
}

/**
 * Keeps the database in step with optimistic loop edits, without ever losing one.
 *
 * - A new loop shows at once under a temporary id while `add` is in flight. Edits made meanwhile (name, note,
 *   start, end) are queued against that temporary id and sent to the REAL id once the database has answered.
 * - Deleting the temporary row removes the database loop as soon as it exists (it is never left behind).
 * - Patches for one loop are sent strictly in order (one in flight at a time), so a late response cannot
 *   overwrite a newer edit.
 * - `flushAll()` resolves only when every creation has been acknowledged and every queued/in-flight edit or
 *   delete has finished.
 */
export class LoopSync {
  private creations = new Map<string, Promise<PracticeLoop | null>>();
  private alias = new Map<string, string>();   // temporary id → stored id
  private root = new Map<string, string>();    // stored id → the temporary id it started as (one ordering chain per loop)
  private removed = new Set<string>();
  private pending = new Map<string, { patch: LoopPatch; timer: ReturnType<typeof setTimeout> | null }>();
  private chains = new Map<string, Promise<void>>();
  private work = new Set<Promise<unknown>>();
  private errors: string[] = [];

  constructor(private api: LoopApi, private onError: (message: string) => void = () => {}) {}

  /** The database id for an id the UI knows (a temporary id maps to the real one once created). */
  realId(id: string): string { return this.alias.get(id) ?? id; }
  isTemp(id: string): boolean { return id.startsWith('tmp-') && !this.alias.has(id); }

  /** Start creating `tmp` on the database. Resolves with the saved loop, or null if it failed. */
  create(tmp: PracticeLoop): Promise<PracticeLoop | null> {
    const body = { startMs: tmp.startMs, endMs: tmp.endMs, name: tmp.name, notes: tmp.notes || undefined };
    const p = this.api.add(body).then(
      (saved) => {
        this.alias.set(tmp.id, saved.id); this.root.set(saved.id, tmp.id);
        if (this.removed.has(tmp.id)) { this.track(this.api.del(saved.id).catch((e: Error) => this.fail(`Could not delete the loop: ${e.message}`))); return null; }
        return saved;
      },
      (e: Error) => { this.pending.delete(tmp.id); this.fail(`Could not save the loop: ${e.message}`); return null; },
    );
    this.creations.set(tmp.id, p);
    this.track(p);
    return p;
  }

  /** Queue an edit; it is sent after a short pause (or at once with `immediate`). */
  edit(id: string, patch: LoopPatch, immediate = false): void {
    const prev = this.pending.get(id);
    if (prev?.timer) clearTimeout(prev.timer);
    const timer = setTimeout(() => { void this.flush(id); }, immediate ? 0 : 600);
    this.pending.set(id, { patch: { ...prev?.patch, ...patch }, timer });
  }

  /** Delete a loop (temporary or real) — and drop any edits still queued for it. */
  remove(id: string): void {
    const queued = this.pending.get(id);
    if (queued?.timer) clearTimeout(queued.timer);
    this.pending.delete(id);
    this.removed.add(id);
    if (this.creations.has(id) && !this.alias.has(id)) return;   // create() deletes it once the database has it
    this.track(this.chain(id, () => this.api.del(this.realId(id)).then(() => undefined)).catch((e: Error) => this.fail(`Could not delete the loop: ${e.message}`)));
  }

  /** Send this loop's queued edit now. Resolves once it has been acknowledged (or has failed). */
  flush(id: string): Promise<void> {
    const q = this.pending.get(id);
    if (!q) return this.chains.get(id) ?? Promise.resolve();
    if (q.timer) clearTimeout(q.timer);
    this.pending.delete(id);
    const created = this.creations.get(id);
    const run = async () => {
      if (created) { const saved = await created; if (!saved) return; }       // creation failed or was deleted
      if (this.removed.has(id)) return;
      await this.api.patch(this.realId(id), q.patch);
    };
    const p = this.chain(id, run).catch((e: Error) => this.fail(`Could not save the edit: ${e.message}`));
    this.track(p);
    return p;
  }

  /** Everything outstanding: creations, queued edits, in-flight requests. Resolves with any error messages. */
  async flushAll(): Promise<string[]> {
    for (let guard = 0; guard < 20; guard++) {
      for (const id of [...this.pending.keys()]) void this.flush(id);
      if (this.work.size === 0 && this.pending.size === 0) break;
      await Promise.allSettled([...this.work]);
    }
    const out = this.errors; this.errors = [];   // everything that failed since the last flushAll
    return out;
  }

  private chain(id: string, fn: () => Promise<void>): Promise<void> {
    const key = this.root.get(id) ?? id;
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.chains.set(key, next.catch(() => undefined));
    return next;
  }
  private track<T>(p: Promise<T>): void { this.work.add(p); const done = () => this.work.delete(p); p.then(done, done); }
  private fail(message: string): void { this.errors.push(message); this.onError(message); }
}

/**
 * Merge the database's answer to a create with what the user did to the row meanwhile: every field they edited
 * (name, note, start, end) stays as typed — the queued patch brings the database up to match.
 */
export function reconcileCreated(saved: PracticeLoop, local: PracticeLoop): PracticeLoop {
  return { ...saved, starred: local.starred ?? saved.starred, name: local.name, notes: local.notes, startMs: local.startMs, endMs: local.endMs, ...(local.tags ? { tags: local.tags } : {}) };
}
