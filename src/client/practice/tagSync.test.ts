import { describe, it, expect } from 'vitest';
import { VideoTagSync, latestOnly, memoryStore, type PendingStore } from './tagSync';

/** A save whose responses the test releases by hand — the database's "delayed first PATCH". The fake server obeys the
 *  real rule: a write with a LOWER revision than the one stored is ignored. */
function harness(store: PendingStore = memoryStore(), serverInit: { tags: string[]; rev: number } = { tags: [], rev: 0 }) {
  const calls: { tags: string[]; rev: number; ok: () => void; fail: (m: string) => void }[] = [];
  const server = { ...serverInit };
  const apply = (tags: string[], rev: number) => { if (rev >= server.rev) { server.tags = tags; server.rev = rev; } };
  const committed: string[][] = [];
  const states: string[] = [];
  let now = 1000;
  const sync = new VideoTagSync(
    (tags, rev) => new Promise((resolve, reject) => {
      calls.push({ tags, rev, ok: () => { apply(tags, rev); resolve(undefined); }, fail: (m) => reject(new Error(m)) });
    }),
    (st) => states.push(`${st.dirty ? 'dirty' : 'clean'}/${st.saving ? 'saving' : 'idle'}${st.error ? `/${st.error}` : ''}`),
    (t) => committed.push(t),
    store,
    () => now,   // a frozen clock: revisions must still be strictly increasing
  );
  return { sync, calls, committed, states, server, apply, store };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('VideoTagSync — ordered, coalesced video-tag writes', () => {
  it('a second quick edit is NOT sent while the first is delayed, so the older list can never overwrite the newer', async () => {
    const h = harness();
    h.sync.set(['a']); h.sync.set(['a', 'b']);
    expect(h.calls.map((c) => c.tags)).toEqual([['a']]);        // only one in flight
    h.calls[0].ok(); await tick();
    expect(h.calls.map((c) => c.tags)).toEqual([['a'], ['a', 'b']]);
    h.calls[1].ok(); await tick();
    expect(h.server.tags).toEqual(['a', 'b']);                     // the newer list wins, as typed
    expect(h.sync.state).toEqual({ dirty: false, saving: false, error: null });
  });
  it('coalesces a burst made during one slow request into a single follow-up write of the latest list', async () => {
    const h = harness();
    h.sync.set(['a']); h.sync.set(['a', 'b']); h.sync.set(['a', 'b', 'c']); h.sync.set(['a', 'c']);
    h.calls[0].ok(); await tick();
    expect(h.calls.map((c) => c.tags)).toEqual([['a'], ['a', 'c']]);
    h.calls[1].ok(); await tick();
    expect(h.calls).toHaveLength(2);
    expect(h.server.tags).toEqual(['a', 'c']);
  });
  it('reports "committed" only after the database confirms — never optimistically', async () => {
    const h = harness();
    h.sync.set(['a']);
    await tick();
    expect(h.committed).toEqual([]);
    expect(h.sync.state).toMatchObject({ dirty: true, saving: true });
    h.calls[0].ok(); await tick();
    expect(h.committed).toEqual([['a']]);
  });
  it('a failed write keeps the edit as unsaved with an error; retry sends the latest list', async () => {
    const h = harness();
    h.sync.set(['a']);
    h.calls[0].fail('offline'); await tick();
    expect(h.sync.state).toEqual({ dirty: true, saving: false, error: 'offline' });
    expect(h.sync.pending).toEqual(['a']);
    expect(h.committed).toEqual([]);
    const r = h.sync.retry(); await tick();
    expect(h.calls[1].tags).toEqual(['a']);
    h.calls[1].ok(); await r;
    expect(h.sync.state).toEqual({ dirty: false, saving: false, error: null });
    expect(h.server.tags).toEqual(['a']);
  });
  it('a new edit after a failure clears the error and carries the whole latest list', async () => {
    const h = harness();
    h.sync.set(['a']); h.calls[0].fail('boom'); await tick();
    h.sync.set(['a', 'b']); await tick();
    expect(h.sync.state.error).toBeNull();
    h.calls[1].ok(); await tick();
    expect(h.server.tags).toEqual(['a', 'b']);
  });
  it('an ordinary flush with nothing new sends nothing extra', async () => {
    const h = harness();
    h.sync.set(['a']); h.sync.set(['a', 'b']);
    void h.sync.flush();
    h.calls[0].ok(); await tick();
    expect(h.calls[1]).toMatchObject({ tags: ['a', 'b'] });
  });
  it('flush with nothing pending does not send anything', async () => {
    const h = harness();
    await h.sync.flush();
    expect(h.calls).toHaveLength(0);
  });
});

describe('VideoTagSync — durable intent across reload', () => {
  it('revisions strictly increase even with a frozen clock, and the edit is durable BEFORE any request leaves', () => {
    const h = harness();
    h.sync.set(['a']);
    expect(h.store.load()).toEqual({ tags: ['a'], rev: 1000 });
    h.sync.set(['a', 'b']);
    expect(h.store.load()).toEqual({ tags: ['a', 'b'], rev: 1001 });
  });
  it('A in flight, B queued, page leaves: B goes out immediately, and A arriving LATE cannot overwrite it', async () => {
    const h = harness();
    h.sync.set(['a']); h.sync.set(['a', 'b']);          // A is in flight; B only exists in memory
    h.sync.flushOnLeave();                               // pagehide
    expect(h.calls.map((c) => c.tags)).toEqual([['a'], ['a', 'b']]);
    h.calls[1].ok();                                     // B reaches the database first…
    h.calls[0].ok();                                     // …then the stale A (rev lower) is ignored
    await tick();
    expect(h.server.tags).toEqual(['a', 'b']);
  });
  it('if neither request survives, the NEXT load replays the durable edit (B), not the stale one', async () => {
    const store = memoryStore();
    const h = harness(store);
    h.sync.set(['a']); h.sync.set(['a', 'b']);
    h.sync.flushOnLeave();                               // both lost with the page: nothing was applied
    const next = harness(store, { tags: [], rev: 0 });  // fresh page, same durable slot, server never saw anything
    expect(next.sync.restore(next.server.rev)).toEqual(['a', 'b']);
    expect(next.calls.map((c) => c.tags)).toEqual([['a', 'b']]);
    next.calls[0].ok(); await tick();
    expect(next.server.tags).toEqual(['a', 'b']);
    expect(store.load()).toBeNull();                     // confirmed → durable slot cleared
    expect(next.sync.state).toEqual({ dirty: false, saving: false, error: null });
  });
  it('a durable edit the database already applied (or superseded) is dropped, never replayed over newer data', () => {
    const store = memoryStore(); store.save({ tags: ['old'], rev: 500 });
    const h = harness(store, { tags: ['newer'], rev: 900 });
    expect(h.sync.restore(h.server.rev)).toBeNull();
    expect(h.calls).toHaveLength(0);
    expect(store.load()).toBeNull();
  });
  it('a failed write stays durable for the next load', async () => {
    const store = memoryStore();
    const h = harness(store);
    h.sync.set(['a']); h.calls[0].fail('offline'); await tick();
    expect(store.load()).toMatchObject({ tags: ['a'] });
  });
  it('an edit after a restore is newer than the restored one', async () => {
    const store = memoryStore(); store.save({ tags: ['x'], rev: 5000 });
    const h = harness(store);
    h.sync.restore(0); h.sync.set(['x', 'y']);
    expect(store.load()!.rev).toBeGreaterThan(5000);
  });
});

describe('VideoTagSync — clock behind the database, and several tabs', () => {
  it('restore floors the revision from the database even with nothing to replay: a slow clock cannot issue a stale edit', async () => {
    const h = harness(memoryStore(), { tags: ['x'], rev: 5000 });   // server applied rev 5000; this browser's clock says 1000
    expect(h.sync.restore(h.server.rev)).toBeNull();
    h.sync.set(['x', 'y']);
    expect(h.calls[0].rev).toBeGreaterThan(5000);
    h.calls[0].ok(); await tick();
    expect(h.server.tags).toEqual(['x', 'y']);                       // applied, not ignored as stale
  });
  it('an older acknowledgement does not clear a NEWER durable slot written by another tab', async () => {
    const store = memoryStore();
    const h = harness(store);
    h.sync.set(['mine']);                                            // rev 1000 in flight
    store.save({ tags: ['other tab'], rev: 9000 });                  // another tab queued a later edit in the shared slot
    h.calls[0].ok(); await tick();
    expect(store.load()).toEqual({ tags: ['other tab'], rev: 9000 });
  });
  it('an edit made after another tab left a newer slot is newer than it', () => {
    const store = memoryStore(); store.save({ tags: ['other tab'], rev: 9000 });
    const h = harness(store);
    h.sync.set(['mine']);
    expect(store.load()!.rev).toBeGreaterThan(9000);
  });
  it('restore drops an already-applied slot only if the slot is still that old edit', () => {
    const store = memoryStore(); store.save({ tags: ['old'], rev: 400 });
    const h = harness(store, { tags: ['s'], rev: 900 });
    h.sync.restore(900);
    expect(store.load()).toBeNull();
  });
});

describe('latestOnly — stale vocabulary reads', () => {
  it('a slow older read cannot overwrite a newer one', async () => {
    const resolvers: ((v: string) => void)[] = [];
    const got: string[] = [];
    const refresh = latestOnly(() => new Promise<string>((r) => resolvers.push(r)), (v) => got.push(v));
    refresh(); refresh();                 // e.g. an edit-open read, then the post-commit read
    resolvers[1]('fresh'); resolvers[0]('stale'); await tick();
    expect(got).toEqual(['fresh']);
  });
});
