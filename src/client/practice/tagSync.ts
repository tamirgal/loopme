import { namespace } from '../../shared/deployment';
/**
 * Persists the video-level tag list. Each write carries the WHOLE list, so ordering matters, and the page can be
 * destroyed at any moment. Three layers keep the user's latest intent:
 *
 *  1. Every edit gets a monotonic revision (`rev`) and is written to a DURABLE per-video slot (localStorage) before any
 *     request leaves — so a reload or crash cannot lose it, and it is replayed on the next load.
 *  2. The database stores the highest `tagsRev` it applied and IGNORES a tag write with a lower one. That makes writes
 *     idempotent and order-independent: a late, stale request can never overwrite a newer edit.
 *  3. While mounted, writes are still sent one at a time and coalesced; on pagehide the pending edit is sent at once
 *     even though an earlier request is still in flight (safe because of 2).
 *
 * `committed` is only ever what the database confirmed; a failure keeps the edit (chips, durable slot) and reports `error`.
 */
export interface TagSyncState { /** edits not yet confirmed by the database */ dirty: boolean; saving: boolean; error: string | null }
export interface PendingTags { tags: string[]; rev: number }
export interface PendingStore { load(): PendingTags | null; save(p: PendingTags | null): void }

export const memoryStore = (): PendingStore => { let v: PendingTags | null = null; return { load: () => v, save: (p) => { v = p; } }; };

/** localStorage-backed slot for one video; storage being unavailable (private mode, quota) degrades to in-memory only. */
export function localPendingStore(videoId: string): PendingStore {
  const key = `${namespace}:pendingTags:v1:${videoId}`;
  return {
    load() {
      try {
        const o = JSON.parse(localStorage.getItem(key) ?? 'null') as PendingTags | null;
        return o && Array.isArray(o.tags) && typeof o.rev === 'number' ? { tags: o.tags.filter((t) => typeof t === 'string'), rev: o.rev } : null;
      } catch { return null; }
    },
    save(p) { try { if (p) localStorage.setItem(key, JSON.stringify(p)); else localStorage.removeItem(key); } catch { /* ignore */ } },
  };
}

export class VideoTagSync {
  private desired: PendingTags | null = null;
  private running: Promise<void> | null = null;
  private err: string | null = null;
  private lastRev = 0;
  private lastEmitted = '';

  constructor(
    private save: (tags: string[], rev: number) => Promise<unknown>,
    private onState: (s: TagSyncState) => void = () => {},
    private onCommitted: (tags: string[]) => void = () => {},
    private store: PendingStore = memoryStore(),
    private clock: () => number = Date.now,
  ) {}

  get state(): TagSyncState { return { dirty: this.desired !== null, saving: this.running !== null, error: this.err }; }
  /** The list the user wants (unsaved if `state.dirty`), else null. */
  get pending(): string[] | null { return this.desired ? this.desired.tags : null; }

  set(tags: string[]): void {
    // Strictly above everything we know: our last revision, the database's (floored in restore), and any newer slot another tab left.
    const rev = Math.max(this.clock(), this.lastRev + 1, (this.store.load()?.rev ?? 0) + 1); this.lastRev = rev;
    this.desired = { tags: [...tags], rev };
    this.store.save(this.desired);            // durable BEFORE anything is sent
    this.err = null; void this.run();
  }

  /**
   * After a (re)load: an edit that was durable but never confirmed. Replayed only if the database's record is older than
   * it (`serverRev` = what the loaded record says it applied); otherwise the database already has it and the slot is dropped.
   * Returns the list to show, or null when there is nothing to replay.
   */
  restore(serverRev: number): string[] | null {
    this.lastRev = Math.max(this.lastRev, serverRev);        // even with nothing to replay: a clock behind the database must not issue stale revisions
    const p = this.store.load();
    if (!p) return null;
    if (p.rev <= serverRev) { this.clearIfNotNewer(p.rev); return null; }
    this.lastRev = Math.max(this.lastRev, p.rev);
    this.desired = p; void this.run();
    return p.tags;
  }

  retry(): Promise<void> { this.err = null; return this.run(); }
  /** Resolves once nothing is pending (or the attempt failed). */
  flush(): Promise<void> { return this.desired ? this.run() : (this.running ?? Promise.resolve()); }

  /** Page is going away: send the latest edit NOW immediately, without waiting for an earlier request. */
  flushOnLeave(): void {
    const p = this.desired;
    if (!p) return;
    try { void Promise.resolve(this.save(p.tags, p.rev)).catch(() => undefined); } catch { /* the durable slot replays it */ }
  }

  /** Drop the durable slot only if it is not NEWER than what was just acknowledged (another tab may have queued a later edit there). */
  private clearIfNotNewer(rev: number): void {
    const cur = this.store.load();
    if (!cur || cur.rev <= rev) this.store.save(null);
  }

  private emit(): void {
    const s = this.state, k = `${s.dirty}|${s.saving}|${s.error}`;
    if (k !== this.lastEmitted) { this.lastEmitted = k; this.onState(s); }
  }

  private run(): Promise<void> {
    if (this.running) return this.running;
    const loop = async () => {
      try {
        while (this.desired) {
          const snap = this.desired;
          this.emit();
          try { await this.save(snap.tags, snap.rev); }
          catch (e) { this.err = (e as Error).message || 'save failed'; return; }
          if (this.desired === snap) { this.desired = null; this.clearIfNotNewer(snap.rev); }   // an edit made during the request stays queued
          this.onCommitted(snap.tags);
        }
      } finally { this.running = null; this.emit(); }
    };
    this.running = loop();
    this.emit();
    return this.running;
  }
}

/** Run async reads where only the most recently STARTED one may deliver (an older, slower read is dropped). */
export function latestOnly<T>(read: () => Promise<T>, deliver: (v: T) => void): () => void {
  let seq = 0;
  return () => { const n = ++seq; read().then((v) => { if (n === seq) deliver(v); }, () => undefined); };
}
