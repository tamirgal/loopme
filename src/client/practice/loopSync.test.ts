import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LoopSync, reconcileCreated, type LoopApi } from './loopSync';
import type { PracticeLoop } from '../../shared/practice';

const loop = (o: Partial<PracticeLoop> = {}): PracticeLoop => ({ id: 'tmp-1', name: 'Loop 1', notes: '', startMs: 1000, endMs: 5000, createdAt: 't', updatedAt: 't', ...o });

/** A promise we resolve by hand, so "the POST is slow" is a fact of the test, not a timing guess. */
function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

let calls: string[];
let api: LoopApi;
let add: ReturnType<typeof deferred<PracticeLoop>>;
beforeEach(() => {
  vi.useFakeTimers();
  calls = []; add = deferred<PracticeLoop>();
  api = {
    add: vi.fn((b) => { calls.push(`add ${b.startMs}-${b.endMs} ${b.name}`); return add.promise; }),
    patch: vi.fn(async (id, p) => { calls.push(`patch ${id} ${JSON.stringify(p)}`); }),
    del: vi.fn(async (id) => { calls.push(`del ${id}`); }),
  };
});
afterEach(() => { vi.useRealTimers(); });

describe('reconcileCreated', () => {
  it('keeps every field edited while the POST was in flight (start/end included)', () => {
    const saved = loop({ id: 'real-1', startMs: 1000, endMs: 5000 });
    const local = loop({ name: 'Renamed', notes: 'n', startMs: 1500, endMs: 6250 });
    expect(reconcileCreated(saved, local)).toMatchObject({ id: 'real-1', name: 'Renamed', notes: 'n', startMs: 1500, endMs: 6250 });
  });
});

describe('LoopSync — edits during a slow create', () => {
  it('sends start/end/name/notes edited before the POST returned to the real id, in order', async () => {
    const sync = new LoopSync(api);
    void sync.create(loop());
    sync.edit('tmp-1', { startMs: 1500, endMs: 6250 }, true);
    sync.edit('tmp-1', { name: 'Solo', notes: 'watch bends' });
    await vi.advanceTimersByTimeAsync(1000);                       // timers fire while the POST is still pending
    expect(calls).toEqual(['add 1000-5000 Loop 1']);               // nothing was sent to a made-up id
    add.resolve(loop({ id: 'real-1' }));
    const errors = await sync.flushAll();
    expect(errors).toEqual([]);
    expect(calls).toEqual(['add 1000-5000 Loop 1', 'patch real-1 {"startMs":1500,"endMs":6250,"name":"Solo","notes":"watch bends"}']);
  });
  it('edits after the acknowledgement go to the real id and stay ordered behind an earlier in-flight patch', async () => {
    const first = deferred<void>();
    api.patch = vi.fn(async (id, p) => { calls.push(`patch ${id} ${JSON.stringify(p)}`); if ((p as { name?: string }).name === 'A') await first.promise; });
    const sync = new LoopSync(api);
    const created = sync.create(loop());
    add.resolve(loop({ id: 'real-1' })); await created;
    sync.edit('real-1', { name: 'A' }, true); await vi.advanceTimersByTimeAsync(1);
    sync.edit('real-1', { name: 'B' }, true); await vi.advanceTimersByTimeAsync(1);
    expect(calls.filter((c) => c.startsWith('patch'))).toEqual(['patch real-1 {"name":"A"}']);   // B waits for A
    first.resolve();
    await sync.flushAll();
    expect(calls.filter((c) => c.startsWith('patch'))).toEqual(['patch real-1 {"name":"A"}', 'patch real-1 {"name":"B"}']);
  });
  it('deleting the temporary row deletes the server loop once it exists, and drops queued edits', async () => {
    const sync = new LoopSync(api);
    const created = sync.create(loop());
    sync.edit('tmp-1', { notes: 'will be thrown away' });
    sync.remove('tmp-1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(['add 1000-5000 Loop 1']);
    add.resolve(loop({ id: 'real-1' }));
    expect(await created).toBeNull();
    await sync.flushAll();
    expect(calls).toEqual(['add 1000-5000 Loop 1', 'del real-1']);
  });
  it('a failed create sends nothing further and reports the error', async () => {
    const onError = vi.fn();
    const sync = new LoopSync(api, onError);
    const created = sync.create(loop());
    sync.edit('tmp-1', { name: 'x' });
    add.reject(new Error('disk full'));
    expect(await created).toBeNull();
    const errors = await sync.flushAll();
    expect(calls).toEqual(['add 1000-5000 Loop 1']);
    expect(errors).toEqual(['Could not save the loop: disk full']);
    expect(onError).toHaveBeenCalledWith('Could not save the loop: disk full');
  });
});

describe('LoopSync.flushAll — pending creations and edits', () => {
  it('does not resolve until the creation is acknowledged AND the queued edit is acknowledged', async () => {
    const patchDone = deferred<void>();
    api.patch = vi.fn(async (id, p) => { calls.push(`patch ${id} ${JSON.stringify(p)}`); await patchDone.promise; });
    const sync = new LoopSync(api);
    void sync.create(loop());
    sync.edit('tmp-1', { endMs: 9000, notes: 'latest' });
    let settled = false;
    const all = sync.flushAll().then((e) => { settled = true; return e; });
    await vi.advanceTimersByTimeAsync(50);
    expect(settled).toBe(false);                                  // creation still pending
    add.resolve(loop({ id: 'real-1' }));
    await vi.advanceTimersByTimeAsync(50);
    expect(calls[1]).toBe('patch real-1 {"endMs":9000,"notes":"latest"}');
    expect(settled).toBe(false);                                  // patch sent but not acknowledged
    patchDone.resolve();
    expect(await all).toEqual([]);
    expect(settled).toBe(true);
  });
  it('waits for an already in-flight edit and a delete, and reports a failed edit', async () => {
    const slow = deferred<void>();
    api.patch = vi.fn(async (id, p) => { calls.push(`patch ${id}`); if ((p as { name?: string }).name === 'slow') await slow.promise; else throw new Error('500'); });
    const sync = new LoopSync(api);
    sync.edit('real-1', { name: 'slow' }, true); await vi.advanceTimersByTimeAsync(1);
    sync.edit('real-1', { notes: 'bad' });
    sync.remove('real-2');
    let done = false;
    const all = sync.flushAll().then((e) => { done = true; return e; });
    await vi.advanceTimersByTimeAsync(10);
    expect(done).toBe(false);
    slow.resolve();
    const errors = await all;
    expect(errors).toEqual(['Could not save the edit: 500']);
    expect(calls).toContain('del real-2');
  });
});
