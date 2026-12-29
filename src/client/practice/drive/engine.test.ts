import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { openDB } from 'idb';
import { driveStore, type Backup } from '../api';
import { newPracticeVideo } from '../../../shared/practice';
import { bind, refreshCheckpoint, resolve, resolveMany, runSync, type RemoteFile, type Transport } from './engine';
import { pathOf, type Batch } from './model';

const account = { id: 'synthetic-account', email: 'musician@example.test' };
const videoId = 'aaaaaaaaaaa',
  date = '2025-01-01T00:00:00Z';
class MockDrive implements Transport {
  files = new Map<string, Batch>();
  loseResponse = false;
  list = async (): Promise<RemoteFile[]> =>
    [...this.files].reverse().map(([id, b]) => ({
      id,
      checksum: createHash('md5').update(JSON.stringify(b)).digest('hex'),
      size: JSON.stringify(b).length,
    }));
  read = async (id: string) => structuredClone(this.files.get(id)!);
  reserve = async () => crypto.randomUUID();
  create = async (id: string, b: Batch) => {
    if (!this.files.has(id)) this.files.set(id, structuredClone(b));
    if (this.loseResponse) {
      this.loseResponse = false;
      throw Error('Lost response');
    }
  };
}
async function client(drive: MockDrive) {
  const name = crypto.randomUUID(),
    store = driveStore(name);
  const session = await store.update((old) => {
    const state = bind(old, account);
    return { state, result: state.session };
  });
  const edit = (fn: (local: Backup) => void) =>
    store.update((s, local) => {
      const library = structuredClone(local);
      fn(library);
      return { state: s!, library, result: null };
    });
  const read = () => store.update((s, local) => ({ state: s!, result: local }));
  const seed = () =>
    edit((b) => {
      const { loops: _, ...v } = newPracticeVideo(videoId, date);
      b.videos.push(v);
      b.items.push({
        videoId,
        id: 'verse',
        name: 'Verse',
        notes: 'slow',
        startMs: 100,
        endMs: 800,
        createdAt: date,
        updatedAt: date,
      });
    });
  return {
    name,
    store,
    session,
    edit,
    read,
    seed,
    sync: () => runSync(store, drive, session, new AbortController().signal),
  };
}
describe('independent clients with shared mock Google Drive', () => {
  it('syncs recorded YouTube dates, reviews concurrent edits and syncs clearing', async () => {
    const drive = new MockDrive();
    const a = await client(drive), b = await client(drive);
    await a.seed();
    await a.edit(library => { library.videos[0].youtubeDate = '2020-02-29'; });
    await a.sync();
    await b.sync();
    expect((await b.read()).videos[0].youtubeDate).toBe('2020-02-29');

    await a.edit(library => { library.videos[0].youtubeDate = '2020-03-01'; });
    await b.edit(library => { library.videos[0].youtubeDate = undefined; });
    await a.sync();
    await b.sync();
    await a.sync();
    const conflict = (await a.store.state())!.conflicts.find(c => pathOf(c.key)[2] === 'youtubeDate')!;
    expect(conflict.values).toEqual(expect.arrayContaining([false, '2020-03-01']));
    await resolveMany(a.store, a.session, [{ conflict, choice: false }]);
    await a.sync();
    await b.sync();
    expect((await b.read()).videos[0].youtubeDate).toBeUndefined();
    expect((await b.store.state())!.conflicts).toHaveLength(0);
  });
  it('confirms a saved edit during feed lag and rechecks it after a reload', async () => {
    const drive = new MockDrive();
    const inventory = drive.list;
    const lookupEdit = vi.fn(async (id: string) => (await inventory()).find((f) => f.id === id)!);
    Object.assign(drive, { lookupEdit });
    drive.list = async () => [];
    const upload = vi.spyOn(drive, 'create');
    const a = await client(drive);
    await a.seed();
    await a.sync();
    expect((await a.store.state())?.pending).toHaveLength(0);
    const reload = () => runSync(driveStore(a.name), drive, a.session, new AbortController().signal);
    for (let cycle = 0; cycle < 3; cycle++) await reload();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(lookupEdit).toHaveBeenCalledTimes(4);
    const file = (await inventory())[0];
    lookupEdit.mockResolvedValueOnce({ ...file, checksum: 'changed' });
    await expect(reload()).rejects.toThrow('removed or edited');
    drive.list = inventory;
    await reload();
    const peer = await client(drive);
    await peer.sync();
    expect((await peer.read()).items[0].name).toBe('Verse');
    drive.list = async () => [];
    await expect(reload()).rejects.toThrow('removed or edited');
    expect(lookupEdit).toHaveBeenCalledTimes(5);
  });
  it('retains the frozen outbox entry when direct upload verification fails', async () => {
    const drive = new MockDrive();
    const inventory = drive.list;
    drive.list = async () => [];
    Object.assign(drive, { lookupEdit: async () => ({ ...(await inventory())[0], checksum: 'wrong' }) });
    const a = await client(drive);
    await a.seed();
    await expect(a.sync()).rejects.toThrow('upload verification failed');
    expect((await a.store.state())?.pending).toHaveLength(1);
    drive.list = inventory;
    await a.sync();
    expect(drive.files.size).toBe(1);
    expect((await a.store.state())?.pending).toHaveLength(0);
  });
  it('converges concurrent offline edits, preserves playback, handles reversed history and duplicate retries', async () => {
    const d = new MockDrive(),
      a = await client(d),
      b = await client(d);
    await a.seed();
    d.loseResponse = true;
    await expect(a.sync()).rejects.toThrow('Lost response');
    await a.sync();
    expect(d.files.size).toBe(1);
    await b.sync();
    expect((await b.read()).items[0].name).toBe('Verse');
    await a.edit((l) => {
      l.items[0].name = 'Chorus';
      l.videos[0].lastPositionMs = 3210;
      l.videos[0].tags = ['pick'];
    });
    await b.edit((l) => {
      l.items[0].notes = 'ring out';
      l.videos[0].tags = ['rhythm'];
    });
    await Promise.all([a.sync(), b.sync()]);
    await Promise.all([a.sync(), b.sync()]);
    for (const c of [a, b, await client(d)]) {
      await c.sync();
      const library = await c.read();
      expect(library.items[0]).toMatchObject({ name: 'Chorus', notes: 'ring out' });
      expect(library.videos[0].tags).toEqual(['pick', 'rhythm']);
      expect(library.videos[0].lastPositionMs).toBe(c === a ? 3210 : 0);
      expect((await c.store.state())?.conflicts).toHaveLength(0);
    }
    const count = d.files.size;
    await b.edit((l) => {
      l.videos[0].speed = 0.825;
      l.videos[0].range = { startMs: 0, endMs: 3400, enabled: true };
    });
    await b.sync();
    expect(d.files.size).toBe(count);
    await a.sync();
    expect((await b.read()).videos[0].speed).toBe(0.825);
    expect((await a.read()).videos[0].speed).toBe(1);
  });
  it('applies mixed batch choices together and rolls them back if a choice is stale', async () => {
    const drive = new MockDrive(),
      a = await client(drive),
      b = await client(drive);
    await a.seed();
    await a.sync();
    await b.sync();
    for (const [device, text] of [
      [a, 'First'],
      [b, 'Second'],
    ] as const) {
      await device.edit((l) => {
        l.items[0].name = text;
        l.items[0].notes = text;
      });
    }
    await a.sync();
    await b.sync();
    await a.sync();
    const conflicts = (await a.store.state())!.conflicts;
    expect(conflicts).toHaveLength(2);
    const decisions = conflicts.map((conflict) => ({
      conflict,
      choice: pathOf(conflict.key)[2] === 'name' ? 'First' : 'Second',
    }));
    const stale = { ...decisions[1], conflict: { ...decisions[1].conflict, versions: [] } };
    await expect(resolveMany(a.store, a.session, [decisions[0], stale])).rejects.toThrow('changed');
    expect((await a.store.state())!.conflicts).toHaveLength(2);
    await resolveMany(a.store, a.session, decisions);
    await a.sync();
    await b.sync();
    expect((await b.read()).items[0]).toMatchObject({ name: 'First', notes: 'Second' });
    expect((await b.store.state())!.conflicts).toHaveLength(0);
  });
  it('keeps both versions of several fields as two passages', async () => {
    const d = new MockDrive(),
      a = await client(d),
      b = await client(d);
    await a.seed();
    await a.sync();
    await b.sync();
    for (const [device, text] of [
      [a, 'Left'],
      [b, 'Right'],
    ] as const) {
      await device.edit((l) => {
        l.items[0].name = text;
        l.items[0].notes = text;
      });
    }
    await a.sync();
    await b.sync();
    await a.sync();
    const decisions = (await a.store.state())!.conflicts.map((conflict) => ({
      conflict,
      choice: 'Left',
      keepBoth: true,
    }));
    await resolveMany(a.store, a.session, decisions);
    await a.sync();
    await b.sync();
    expect((await b.read()).items.map((i) => [i.name, i.notes]).sort()).toEqual([
      ['Left', 'Left'],
      ['Right', 'Right'],
    ]);
  });
  it('preserves both notes, rejects stale review, and keeps both passages once after restart', async () => {
    const d = new MockDrive(),
      a = await client(d),
      b = await client(d),
      c = await client(d);
    await a.seed();
    await a.sync();
    await b.sync();
    await c.sync();
    await a.edit((l) => {
      l.items[0].notes = 'Slide';
    });
    await b.edit((l) => {
      l.items[0].notes = 'Hammer';
    });
    await a.sync();
    await b.sync();
    await a.sync();
    const conflict = (await a.store.state())!.conflicts[0];
    expect(conflict.values.sort()).toEqual(['Hammer', 'Slide']);
    await c.edit((l) => {
      l.items[0].notes = 'Bend';
    });
    await c.sync();
    await a.sync();
    await expect(resolve(a.store, a.session, conflict, 'Slide')).rejects.toThrow('changed');
    let updated = (await a.store.state())!.conflicts[0];
    await resolve(a.store, a.session, updated, 'Hammer');
    await a.sync();
    await b.sync();
    await c.sync();
    await c.edit((l) => {
      l.items[0].notes = 'Tap';
    });
    await b.edit((l) => {
      l.items[0].notes = 'Pull';
    });
    await c.sync();
    await b.sync();
    updated = (await b.store.state())!.conflicts[0];
    await resolve(driveStore(b.name), b.session, updated, 'Tap', true);
    await expect(resolve(b.store, b.session, updated, 'Tap', true)).rejects.toThrow('changed');
    await b.sync();
    await a.sync();
    await c.sync();
    for (const cl of [a, b, c])
      expect((await cl.read()).items.map((i) => i.notes).sort()).toEqual(['Pull', 'Tap']);
  });
  it('reviews a parent deletion against a new bookmark and lets the user keep the new passage', async () => {
    const d = new MockDrive(),
      a = await client(d),
      b = await client(d);
    await a.seed();
    await a.sync();
    await b.sync();
    await a.edit((l) => {
      l.items = [];
      l.videos = [];
    });
    await b.edit((l) => {
      l.items.push({ ...l.items[0], id: 'cue', name: 'Cue', endMs: null });
    });
    await a.sync();
    await b.sync();
    const review = (await b.store.state())!.conflicts.find((c) => pathOf(c.key)[2] === 'present')!;
    expect(review.values).toContain(false);
    await resolve(b.store, b.session, review, true);
    await b.sync();
    await a.sync();
    expect((await a.read()).items.map((i) => i.id)).toEqual(['cue']);
  });
  it('remembers disconnect in a new store instance and prevents wrong-account replay', async () => {
    const d = new MockDrive(),
      a = await client(d);
    await a.seed();
    await a.sync();
    await a.store.update((s) => ({
      state: { ...s!, enabled: false, session: 'off' },
      result: null,
    }));
    await a.edit((l) => {
      l.items[0].name = 'Offline edit';
    });
    await expect(a.sync()).rejects.toThrow('connection changed');
    const restored = driveStore(a.name),
      old = (await restored.state())!;
    expect(old.enabled).toBe(false);
    expect(() => bind(old, { id: 'other', email: 'other@example.test' })).toThrow('already linked');
    const session = await restored.update((s) => {
      const state = bind(s, account);
      return { state, result: state.session };
    });
    await runSync(restored, d, session, new AbortController().signal);
    const b = await client(d);
    await b.sync();
    expect((await b.read()).items[0].name).toBe('Offline edit');
  });
  it('refuses missing or malformed history before altering the library', async () => {
    const d = new MockDrive(),
      a = await client(d);
    await a.seed();
    await a.sync();
    d.files.clear();
    await expect(a.sync()).rejects.toThrow('Restore');
    expect((await a.read()).items).toHaveLength(1);
    const b = await client(d);
    d.files.set('bad', { format: 'future' } as unknown as Batch);
    await expect(b.sync()).rejects.toThrow();
    expect((await b.read()).videos).toHaveLength(0);
  });
  it('does not acknowledge a local edit made during an upload', async () => {
    const d = new MockDrive(),
      a = await client(d),
      b = await client(d);
    await a.seed();
    const create = d.create;
    d.create = async (id, batch) => {
      await create(id, batch);
      await a.edit((l) => {
        l.items[0].notes = 'Written during upload';
      });
    };
    await a.sync();
    d.create = create;
    await a.sync();
    await b.sync();
    expect((await b.read()).items[0].notes).toBe('Written during upload');
  });
  it('stops before uploading after disconnect during discovery, including a stale session in another tab', async () => {
    const d = new MockDrive(),
      a = await client(d);
    await a.seed();
    d.list = async () => {
      await driveStore(a.name).update((s) => ({
        state: { ...s!, enabled: false, session: 'off' },
        result: null,
      }));
      return [];
    };
    await expect(a.sync()).rejects.toThrow('connection changed');
    expect(d.files.size).toBe(0);
    expect((await a.read()).items[0].notes).toBe('slow');
  });
  it('treats two concurrent changes to loop endpoints as competing complete intervals', async () => {
    const d = new MockDrive(),
      a = await client(d),
      b = await client(d);
    await a.seed();
    await a.sync();
    await b.sync();
    await a.edit((l) => {
      l.items[0].startMs = 300;
    });
    await b.edit((l) => {
      l.items[0].endMs = null;
    });
    await a.sync();
    await b.sync();
    const review = (await b.store.state())!.conflicts[0];
    expect(review.values).toEqual(
      expect.arrayContaining([
        [300, 800],
        [100, null],
      ]),
    );
    await resolve(b.store, b.session, review, [100, null]);
    await b.sync();
    await a.sync();
    expect((await a.read()).items[0]).toMatchObject({ startMs: 100, endMs: null });
  });
  it('keeps excess concurrent tag additions available for review', async () => {
    const d = new MockDrive(),
      a = await client(d),
      b = await client(d);
    await a.seed();
    await a.sync();
    await b.sync();
    await a.edit((l) => {
      l.items[0].tags = Array.from({ length: 12 }, (_, i) => 'tag' + i);
    });
    await b.edit((l) => {
      l.items[0].tags = ['rhythm'];
    });
    await a.sync();
    await b.sync();
    const review = (await b.store.state())!.conflicts[0];
    expect(review.excessTags).toBe(true);
    expect(review.values.length).toBe(13);
    await resolve(b.store, b.session, review, 'tag1');
    await b.sync();
    await a.sync();
    const tags = (await a.read()).items[0].tags;
    expect(tags).toHaveLength(12);
    expect(tags).toContain('rhythm');
    expect(tags).not.toContain('tag1');
  });
  it('keeps the latest practice time across offline visits and fresh clients', async () => {
    const drive = new MockDrive();
    const a = await client(drive), b = await client(drive);
    await a.seed();
    await a.sync();
    await b.sync();
    const recent = '2031-06-01T12:00:00.000Z';
    await a.edit(library => { library.videos[0].lastOpenedAt = recent; });
    await b.edit(library => { library.videos[0].lastOpenedAt = '2031-06-01T10:00:00.000Z'; });
    await a.sync();
    await b.sync();
    for (const device of [a, b, await client(drive)]) {
      await device.sync();
      expect((await device.read()).videos[0].lastOpenedAt).toBe(recent);
      expect((await device.store.state())!.conflicts).toHaveLength(0);
    }
  });
  it('keeps deleted records deleted during an old device resume write', async () => {
    const d = new MockDrive(),
      a = await client(d),
      b = await client(d);
    await a.seed();
    await a.sync();
    await b.sync();
    await a.edit((l) => {
      l.videos = [];
      l.items = [];
    });
    await a.sync();
    await b.edit((l) => {
      l.videos[0].lastPositionMs = 25000;
      l.videos[0].lastOpenedAt = '2031-06-01T12:00:00.000Z';
    });
    await b.sync();
    expect((await b.read()).videos).toHaveLength(0);
    expect((await b.store.state())!.conflicts).toHaveLength(0);
    await b.seed();
    await b.sync();
    expect((await b.store.state())!.conflicts.some((c) => pathOf(c.key)[2] === 'present')).toBe(
      true,
    );
  });
  it('splits large initial libraries on video boundaries and restores every item on a fresh client', async () => {
    const d = new MockDrive(),
      a = await client(d),
      b = await client(d);
    await a.seed();
    await a.edit((l) => {
      l.items[0].notes = 'x'.repeat(2200000);
      l.videos.push({ ...l.videos[0], videoId: 'bbbbbbbbbbb' });
      l.items.push({ ...l.items[0], videoId: 'bbbbbbbbbbb' });
    });
    await a.sync();
    expect(d.files.size).toBe(2);
    await b.sync();
    expect((await b.read()).items.map((i) => i.notes.length)).toEqual([2200000, 2200000]);
  });
  it('migrates the v1 stores without changing legacy video or bookmark data', async () => {
    const name = crypto.randomUUID(),
      db = await openDB(name, 1, {
        upgrade(db) {
          db.createObjectStore('videos', { keyPath: 'videoId' });
          db.createObjectStore('items', { keyPath: ['videoId', 'id'] }).createIndex(
            'byVideo',
            'videoId',
          );
        },
      });
    const { loops: _, ...v } = newPracticeVideo(videoId, date);
    await db.put('videos', v);
    await db.put('items', { videoId, id: 'cue', startMs: 100, endMs: null, name: 'Cue', notes: '', createdAt: date, updatedAt: date });
    db.close();
    const store = driveStore(name);
    const migrated = await store.update((s, l) => ({
      state: bind(s, account),
      result: l.videos[0],
    }));
    expect(migrated).toEqual(v);
    expect(await store.update((state, library) => ({state: state!, result: library.items[0]}))).toMatchObject({id: 'cue', starred: false});
  });
});

import {
  appendLedger,
  emptyHead,
  rollover,
  retireSlice,
  type Ledger,
  type BlobRef,
  type Head,
} from './generation';
import { CHECKPOINT_INTERVAL, digestText, type CheckpointFile } from './checkpoint';
import { syncLedger, previewRecovery, applyRecovery } from './engine';

class FakeLedger implements Ledger {
  head = emptyHead(account.id);
  revision = 0;
  blobs = new Map<string, string>();
  loseSwap = false;
  reserve = async () => crypto.randomUUID();
  load = async () => ({ head: structuredClone(this.head), revision: String(this.revision) });
  swap = async (revision: string, head: Head) => {
    if (revision !== String(this.revision)) throw new Error('Precondition failed');
    this.head = structuredClone(head);
    this.revision++;
    if (this.loseSwap) {
      this.loseSwap = false;
      throw new Error('Lost response');
    }
  };
  put = async (text: string, id: string = crypto.randomUUID()) => {
    if (!this.blobs.has(id)) this.blobs.set(id, text);
    return { id, digest: await digestText(text) };
  };
  get = async (ref: BlobRef) => {
    const s = this.blobs.get(ref.id);
    if (!s) throw new Error('Missing blob');
    return s;
  };
  trash = async (ref: BlobRef) => {
    this.blobs.delete(ref.id);
  };
}
describe('compacted Drive generations', () => {
  it('fences an offline writer, retains its library, merges only approved data and collects verified history', async () => {
    const legacy = new MockDrive(),
      drive = new FakeLedger(),
      a = await client(legacy),
      b = await client(legacy);
    const signal = new AbortController().signal;
    const sync = (c: typeof a) => syncLedger(c.store, drive, c.session, signal);
    await a.seed();
    await sync(a);
    await sync(b);
    await b.edit((l) => {
      l.videos[0].lastOpenedAt = '2031-06-01T12:00:00.000Z';
      l.videos[0].youtubeDate = '2020-02-29';
      l.items[0].notes = 'offline';
      l.items.push({ ...l.items[0], id: 'extra', name: 'device only' });
    });
    await a.edit((l) => {
      l.items[0].notes = 'laptop';
      l.items[0].starred = true;
    });
    await sync(a);
    const oldHead = await drive.load();
    await rollover(drive, oldHead, (await a.store.state())!.registers, async () => {});
    const revision = drive.revision;
    await expect(sync(b)).rejects.toThrow('Review this device');
    expect(drive.revision).toBe(revision);
    expect((await b.read()).items).toHaveLength(2);
    const review = await previewRecovery(b.store, drive, b.session);
    const choices = {
      [JSON.stringify([videoId, 'verse'])]: 'both',
      [JSON.stringify([videoId, null, 'youtubeDate'])]: 'device',
    } as const;
    await applyRecovery(b.store, drive, b.session, signal, review, choices, async () => {});
    expect((await b.read()).videos[0].lastOpenedAt).toBe('2031-06-01T12:00:00.000Z');
    const restored = (await b.read()).items;
    expect(restored.map((i) => i.notes).sort()).toEqual(['laptop', 'offline']);
    expect(restored.some((i) => i.id === 'extra')).toBe(false);
    const fresh = await client(legacy);
    await sync(fresh);
    expect((await fresh.read()).videos[0].youtubeDate).toBe('2020-02-29');
    expect((await fresh.read()).items.find(item => item.id === 'verse')?.starred).toBe(true);
    expect((await fresh.read()).items.map((i) => i.notes).sort()).toEqual(['laptop', 'offline']);
    await expect(drive.swap(oldHead.revision, oldHead.head)).rejects.toThrow('Precondition');
    const initial = drive.blobs.size;
    await retireSlice(drive, await drive.load(), async () => {});
    expect(drive.blobs.size).toBe(initial);
    drive.head.retired.forEach((r) => (r.after = 0));
    await retireSlice(drive, await drive.load(), async () => {});
    expect(drive.head.retired).toHaveLength(0);
    expect(drive.blobs.size).toBe(drive.head.base.length + drive.head.tail.length);
  });
  it('restores from the second recovery copy and keeps newer local edits if the approved merge response is lost', async () => {
    const legacy = new MockDrive(),
      drive = new FakeLedger(),
      a = await client(legacy);
    const signal = new AbortController().signal,
      sync = () => syncLedger(a.store, drive, a.session, signal);
    await a.seed();
    await sync();
    await rollover(drive, await drive.load(), (await a.store.state())!.registers, async () => {});
    drive.blobs.set(drive.head.base[0].id, 'invalid');
    await expect(sync()).rejects.toThrow('Review this device');
    await a.edit((l) => {
      l.items[0].notes = 'original recovery';
    });
    const review = await previewRecovery(a.store, drive, a.session);
    drive.loseSwap = true;
    const key = JSON.stringify([videoId, 'verse']);
    await expect(
      applyRecovery(a.store, drive, a.session, signal, review, { [key]: 'device' }, async () => {}),
    ).rejects.toThrow('Lost response');
    await a.edit((l) => {
      l.items[0].notes = 'added after approval';
    });
    await expect(
      applyRecovery(a.store, drive, a.session, signal, review, {}, async () => {}),
    ).rejects.toThrow('preserved');
    expect(drive.head.tail).toHaveLength(1);
    expect((await a.read()).items[0].notes).toBe('added after approval');
    const replace = await previewRecovery(a.store, drive, a.session);
    await applyRecovery(a.store, drive, a.session, signal, replace, {}, async () => {});
    expect((await a.read()).items[0].notes).toBe('original recovery');
  });
  it('finishes a prepared rollover after interruption and rejects a racing writer using the prior revision', async () => {
    const source = await client(new MockDrive()),
      ledger = new FakeLedger(),
      signal = new AbortController().signal;
    await source.seed();
    await syncLedger(source.store, ledger, source.session, signal);
    const before = await ledger.load(),
      registers = (await source.store.state())!.registers;
    const writer: Batch = {
      id: crypto.randomUUID(),
      version: 1,
      format: 'LoopMe Drive',
      writes: [
        { key: JSON.stringify([videoId, 'verse', 'notes']), value: 'concurrent', replaces: [] },
      ],
    };
    const put = ledger.put;
    let fail = true;
    ledger.put = async (text, id) => {
      const ref = await put(text, id);
      if (fail) {
        fail = false;
        throw new Error('interrupted');
      }
      return ref;
    };
    await expect(rollover(ledger, before, registers, async () => {})).rejects.toThrow(
      'interrupted',
    );
    const staged = await ledger.load();
    expect(staged.head.preparing).toHaveLength(2);
    await expect(appendLedger(ledger, before, [writer], async () => {})).rejects.toThrow(
      'Precondition',
    );
    await expect(appendLedger(ledger, staged, [writer], async () => {})).rejects.toThrow(
      'checkpoint',
    );
    await rollover(ledger, staged, registers, async () => {});
    expect(ledger.head.base.map((f) => f.id)).toEqual(staged.head.preparing);
    expect(ledger.head.generation).toBe(1);
    expect(ledger.head.tail).toHaveLength(0);
    const fresh = await client(new MockDrive());
    await syncLedger(fresh.store, ledger, fresh.session, signal);
    expect((await fresh.read()).items[0].notes).toBe('slow');
  });
  it('restores score notes and their stable IDs from a compact base on a fresh client', async () => {
    const ledger = new FakeLedger(), signal = new AbortController().signal;
    const source = await client(new MockDrive()), fresh = await client(new MockDrive());
    await source.seed();
    const note = { id: crypto.randomUUID(), midi: 63, at: 230, release: 600, string: 2, fret: 8 };
    await source.edit(b => { b.items[0].score = [note]; });
    await syncLedger(source.store, ledger, source.session, signal);
    await rollover(ledger, await ledger.load(), (await source.store.state())!.registers, async () => {});
    await syncLedger(fresh.store, ledger, fresh.session, signal);
    expect((await fresh.read()).items[0].score).toEqual([note]);
  });
  it('restores 10,000 successive note edits in one content download after automatic rollover', async () => {
    const ledger = new FakeLedger(),
      signal = new AbortController().signal;
    const [author, offline, fresh] = await Promise.all(
      [0, 1, 2].map(() => client(new MockDrive())),
    );
    await author.seed();
    await syncLedger(author.store, ledger, author.session, signal);
    await syncLedger(offline.store, ledger, offline.session, signal);
    let parent = ledger.head.tail[0].batch,
      bytes = 0;
    for (let i = 1; i <= 10000; i++) {
      const batch: Batch = {
        id: crypto.randomUUID(),
        format: 'LoopMe Drive',
        version: 1,
        writes: [
          {
            key: JSON.stringify([videoId, 'verse', 'notes']),
            value: 'Edit ' + i,
            replaces: [parent],
          },
        ],
      };
      const text = JSON.stringify(batch);
      bytes += text.length;
      const ref = await ledger.put(text);
      ledger.head.tail.push({ batch: batch.id, ref });
      parent = batch.id;
    }
    ledger.revision++;
    await syncLedger(author.store, ledger, author.session, signal);
    expect(ledger.head.generation).toBe(1);
    expect(ledger.head.tail).toHaveLength(0);
    const get = ledger.get;
    let reads = 0;
    ledger.get = async (ref) => {
      reads++;
      return get(ref);
    };
    await syncLedger(fresh.store, ledger, fresh.session, signal);
    expect(reads).toBe(1);
    expect((await fresh.read()).items[0].notes).toBe('Edit 10000');
    expect(ledger.head.base.reduce((n, f) => n + ledger.blobs.get(f.id)!.length, 0)).toBeLessThan(
      bytes / 10,
    );
    await expect(syncLedger(offline.store, ledger, offline.session, signal)).rejects.toThrow(
      'Review this device',
    );
    expect((await offline.read()).items[0].notes).toBe('slow');
  }, 30000);
  it('bootstraps from a verified checkpoint with zero individual history downloads; corrupt checkpoints fall back to full replay', async () => {
    const drive = new MockDrive();
    const catalog: CheckpointFile[] = [],
      bodies = new Map<string, string>();
    const accelerated = Object.assign(drive, {
      checkpoints: {
        listCheckpoints: async () => catalog,
        writeCheckpoint: async (id: string, text: string, digest: string, count: number) => {
          bodies.set(id, text);
          catalog.push({ id, digest, count, size: text.length });
        },
        readCheckpoint: async (id: string) => bodies.get(id)!,
      },
    });
    const origin = await client(drive);
    await origin.seed();
    await origin.edit(library => { library.videos[0].youtubeDate = '2020-02-29'; });
    await origin.sync();
    const key = JSON.stringify([videoId, 'verse', 'notes']);
    let parent = [...drive.files.values()][0].id;
    for (let i = 1; i < CHECKPOINT_INTERVAL; i++) {
      const id = crypto.randomUUID();
      await drive.create(crypto.randomUUID(), {
        format: 'LoopMe Drive',
        version: 1,
        id,
        writes: [{ key, value: 'Revision ' + i, replaces: [parent] }],
      });
      parent = id;
    }
    await origin.sync();
    await refreshCheckpoint(origin.store, accelerated, origin.session, new AbortController().signal);
    expect(catalog).toHaveLength(1);
    const read = drive.read;
    let reads = 0;
    drive.read = async (id) => {
      reads++;
      return read(id);
    };
    const fresh = await client(accelerated);
    await fresh.sync();
    expect(reads).toBe(0);
    const restored = await fresh.read();
    expect(restored.items[0].notes).toBe('Revision 255');
    expect(restored.videos[0].youtubeDate).toBe('2020-02-29');
    bodies.set(catalog[0].id, '{}');
    const another = await client(drive);
    await another.sync();
    expect(reads).toBe(CHECKPOINT_INTERVAL);
    expect((await another.read()).items[0].notes).toBe('Revision 255');
  });
});

describe('practice lists across Drive clients', () => {
  const routine = (): import('../routineSchema').Routine => ({
    id: 'warmup',
    name: 'Warm-up',
    rule: { mode: 'passes', count: 3 },
    items: [
      { key: videoId + ':verse', name: 'Verse' },
      {
        key: 'shared:1',
        name: 'Solo',
        rule: { mode: 'minutes', count: 2 },
        source: { videoId: 'bbbbbbbbbbb', videoTitle: 'Lesson', startMs: 100, endMs: 2400 },
      },
    ],
  });
  it.each([false, true])(
    'preserves references and concurrent appends when the local order sorts first: %s',
    async (localFirst) => {
      const d = new MockDrive(),
        a = await client(d),
        b = await client(d),
        c = await client(d);
      await a.seed();
      await a.edit((l) => {
        l.version = 2;
        l.lists = [routine()];
      });
      await a.sync();
      await b.sync();
      expect((await b.read()).lists).toEqual([routine()]);
      await a.edit((l) => {
        l.lists![0].speed = 0.75;
        l.lists![0].name = 'Daily';
        l.lists![0].items.reverse();
      });
      await b.edit((l) => {
        l.lists![0].rule = { mode: 'manual' };
        l.lists![0].items[0].skipped = true;
        l.lists![0].items[0].speed = 0.5;
        l.lists![0].items[0].rule = { mode: 'passes', count: 5 };
      });
      await a.sync();
      await b.sync();
      await a.sync();
      await c.sync();
      const result = (await c.read()).lists![0];
      expect(result.speed).toBe(0.75);
      expect(result.items[1].skipped).toBe(true);
      expect(result.items[1].speed).toBe(0.5);
      expect(result.name).toBe('Daily');
      expect(result.rule.mode).toBe('manual');
      expect(result.items.map((i) => i.name)).toEqual(['Solo', 'Verse']);
      expect(result.items[0].source).toEqual(routine().items[1].source);
      expect(result.items[1].rule).toEqual({ mode: 'passes', count: 5 });
      expect((await a.read()).lists).toEqual((await b.read()).lists);
      expect((await b.store.state())?.conflicts).toHaveLength(0);
      // Simultaneous appends retain both distinct entries, including after order review.
      await a.edit((l) => {
        l.lists![0].items.push({ key: 'a', name: 'A' });
      });
      await b.edit((l) => {
        l.lists![0].items.push({ key: 'b', name: 'B' });
      });
      const first = '00000000-0000-4000-8000-000000000001',
        last = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
      const uuid = vi.spyOn(crypto, 'randomUUID');
      try {
        uuid.mockReturnValueOnce(localFirst ? last : first);
        await a.sync();
        uuid.mockReturnValueOnce(localFirst ? first : last);
        await b.sync();
      } finally {
        uuid.mockRestore();
      }
      const conflict = (await b.store.state())!.conflicts.find(
        (c) => pathOf(c.key)[2] === 'listItems',
      )!;
      expect(conflict.label).toContain('passage order');
      await resolve(b.store, b.session, conflict, conflict.values[0]);
      await b.sync();
      await a.sync();
      expect((await a.read()).lists![0].items.map((item) => item.key).sort()).toEqual(
        ['shared:1', videoId + ':verse', 'a', 'b'].sort(),
      );
      expect((await a.store.state())!.conflicts).toHaveLength(0);
    },
  );
  it('retains lists through rollover and recovers an offline list only after explicit approval', async () => {
    const mock = new MockDrive(),
      ledger = new FakeLedger(),
      signal = new AbortController().signal;
    const a = await client(mock),
      b = await client(mock),
      c = await client(mock);
    const sync = (who: typeof a) => syncLedger(who.store, ledger, who.session, signal);
    await a.edit((l) => {
      l.version = 2;
      l.lists = [routine()];
    });
    await sync(a);
    await sync(b);
    await b.edit((l) => {
      l.lists![0].name = 'Offline';
    });
    await rollover(ledger, await ledger.load(), (await a.store.state())!.registers, async () => {});
    const revision = ledger.revision;
    await expect(sync(b)).rejects.toThrow('Review this device');
    expect(ledger.revision).toBe(revision);
    const review = await previewRecovery(b.store, ledger, b.session);
    expect(review.remote.lists).toEqual([routine()]);
    await applyRecovery(
      b.store,
      ledger,
      b.session,
      signal,
      review,
      { [JSON.stringify(['@list:warmup', ''])]: 'both' },
      async () => {},
    );
    await sync(c);
    expect((await c.read()).lists?.map((l) => l.name).sort()).toEqual(['Offline', 'Warm-up']);
    expect((await c.read()).lists?.every((l) => l.items[1].source?.endMs === 2400)).toBe(true);
  });
  it('upgrades standalone v1 lists exactly once and fences the former list writer', async () => {
    const name = crypto.randomUUID(),
      old = await openDB(name + 'practice-lists', 1, {
        upgrade(db) {
          db.createObjectStore('lists', { keyPath: 'id' });
        },
      });
    await old.put('lists', routine());
    old.close();
    const first = driveStore(name);
    const backup = await first.update((s, l) => ({ state: bind(s, account), result: l }));
    expect(backup.version).toBe(2);
    expect(backup.lists).toEqual([routine()]);
    await first.update((s, l) => ({
      state: s!,
      library: { ...l, version: 1, lists: undefined },
      result: null,
    }));
    const fresh = driveStore(name);
    const restored = await fresh.update((s, l) => ({ state: s!, result: l }));
    expect(restored.lists).toBeUndefined();
    await expect(openDB(name + 'practice-lists', 1)).rejects.toMatchObject({
      name: 'VersionError',
    });
  });
});

describe('large returning libraries', () => {
  function setupDrive() {
    const files = new Map<string, CheckpointFile & { text: string }>();
    const drive = Object.assign(new MockDrive(), { checkpoints: {
      listCheckpoints: async () => [...files.values()],
      readCheckpoint: async (id: string) => files.get(id)!.text,
      writeCheckpoint: async (id: string, text: string, digest: string, count: number) => {
        files.set(id, { id, text, digest, count, size: text.length, rolling: true });
      },
      replaceCheckpoint: async (slot: CheckpointFile, text: string, digest: string, count: number) => {
        if (files.get(slot.id)?.digest !== slot.digest) throw Error('stale snapshot');
        files.set(slot.id, { id: slot.id, text, digest, count, size: text.length, rolling: true });
      },
    } });
    return { drive, files };
  }
  function addEdits(drive: MockDrive, count: number) {
    const key = JSON.stringify([videoId, 'verse', 'notes']);
    let parent = [...drive.files.values()].reverse().find((b) => b.writes.some((w) => w.key === key))!.id;
    for (let i = 0; i < count; i++) {
      const batch: Batch = { format: 'LoopMe Drive', version: 1, id: crypto.randomUUID(),
        writes: [{ key, value: 'Edit ' + drive.files.size, replaces: [parent] }] };
      drive.files.set(crypto.randomUUID(), batch);
      parent = batch.id;
    }
  }
  const signal = new AbortController().signal;

  it('confirms a pending edit after 414 unseen files within 10 seconds at one second per transport call', async () => {
    const { drive } = setupDrive();
    const laptop = await client(drive), phone = await client(drive);
    await laptop.seed();
    await laptop.sync();
    addEdits(drive, 75);
    await phone.sync();
    await phone.edit((l) => { l.items[0].name = 'Offline rename'; });
    addEdits(drive, 412);
    await laptop.sync();
    await refreshCheckpoint(laptop.store, drive, laptop.session, signal);
    addEdits(drive, 2);
    expect(drive.files.size).toBe(490);
    let requests = 0, payloadBytes = 0;
    const mediaReads: string[] = [];
    function delayed<Args extends unknown[], R>(fn: (...args: Args) => Promise<R>) {
      return async (...args: Args) => {
        requests++;
        await new Promise((done) => setTimeout(done, 1000));
        return fn(...args);
      };
    }
    const instrumented: Transport = { ...drive, list: delayed(drive.list), create: delayed(drive.create),
      reserve: delayed(drive.reserve), read: delayed(async (id: string) => {
        mediaReads.push(id);
        const batch = await drive.read(id);
        payloadBytes += new Blob([JSON.stringify(batch)]).size;
        return batch;
      }),
      checkpoints: { ...drive.checkpoints, listCheckpoints: delayed(drive.checkpoints.listCheckpoints),
        readCheckpoint: delayed(async (id: string) => {
          const body = await drive.checkpoints.readCheckpoint(id);
          payloadBytes += new Blob([body]).size;
          return body;
        }) },
    };
    const start = performance.now();
    await runSync(phone.store, instrumented, phone.session, signal);
    const elapsed = performance.now() - start;
    console.info('Drive benchmark', { elapsedMs: Math.round(elapsed), requests, mediaReads: mediaReads.length, payloadBytes });
    expect(elapsed).toBeLessThan(10000);
    expect(requests).toBe(9);
    expect(mediaReads).toHaveLength(3); // two tail edits plus verification of the phone upload
    expect(new Set(mediaReads).size).toBe(mediaReads.length);
    expect((await phone.store.state())!.pending).toHaveLength(0);
    await laptop.sync();
    expect((await laptop.read()).items[0]).toMatchObject({ name: 'Offline rename', notes: 'Edit 489' });
  }, 20000);

  it('resumes staged files after reopening without applying partial history', async () => {
    const { drive } = setupDrive();
    const laptop = await client(drive), phone = await client(drive);
    await laptop.seed();
    await laptop.sync();
    addEdits(drive, 40);
    const reads = new Set<string>();
    let inFlight = 0, maxActive = 0, fail = true;
    const read = drive.read;
    drive.read = async (id) => {
      maxActive = Math.max(maxActive, ++inFlight);
      try {
        await new Promise((done) => setTimeout(done, 2));
        if (fail && reads.size >= 12) throw Error('offline');
        expect(reads.has(id)).toBe(false);
        reads.add(id);
        return await read(id);
      } finally { inFlight--; }
    };
    await expect(phone.sync()).rejects.toThrow('offline');
    expect((await phone.read()).items).toHaveLength(0);
    expect(Object.keys((await phone.store.state())!.known)).toHaveLength(0);
    fail = false;
    await runSync(driveStore(phone.name), drive, phone.session, signal);
    expect(maxActive).toBe(6);
    expect(reads.size).toBe(41);
    expect((await phone.read()).items[0].notes).toBe('Edit 40');
  });

  it('uses one immutable pack for a tail, and falls back when its payload is corrupt', async () => {
    const { drive } = setupDrive();
    const packs = new Map<string, CheckpointFile & { text: string }>();
    const packed = Object.assign(drive, { packs: {
      list: async () => [...packs.values()],
      read: async (id: string) => packs.get(id)!.text,
      write: async (id: string, text: string, digest: string, count: number) => {
        packs.set(id, { id, text, digest, size: text.length, count });
      },
    } });
    const a = await client(packed);
    await a.seed(); await a.sync();
    addEdits(drive, 8);
    await a.sync(); await refreshCheckpoint(a.store, packed, a.session, signal);
    addEdits(drive, 8);
    await a.sync(); await refreshCheckpoint(a.store, packed, a.session, signal);
    expect(packs.size).toBe(1);
    const read = vi.spyOn(drive, 'read');
    const first = await client(packed);
    await first.sync();
    expect(read).not.toHaveBeenCalled();
    expect((await first.read()).items[0].notes).toBe('Edit 16');

    const pack = [...packs.values()][0];
    const bad = JSON.parse(pack.text);
    bad.files[0][1] += ' ';
    pack.text = JSON.stringify(bad);
    pack.digest = await digestText(pack.text); // container valid, individual receipt invalid
    const second = await client(packed);
    await second.sync();
    expect(read).toHaveBeenCalledTimes(8);
    expect((await second.read()).items[0].notes).toBe('Edit 16');
  });

  it('verifies a lost upload response even when a newer checkpoint covers that batch', async () => {
    const { drive } = setupDrive();
    const laptop = await client(drive), phone = await client(drive);
    await laptop.seed(); await laptop.sync(); await phone.sync();
    await phone.edit((l) => { l.items[0].name = 'Uploaded once'; });
    drive.loseResponse = true;
    await expect(phone.sync()).rejects.toThrow('Lost response');
    addEdits(drive, 10);
    await laptop.sync();
    await laptop.edit((l) => { l.items[0].name = 'Later laptop rename'; });
    await laptop.sync();
    await refreshCheckpoint(laptop.store, drive, laptop.session, signal);
    const before = drive.files.size;
    const create = vi.spyOn(drive, 'create');
    const read = vi.spyOn(drive, 'read');
    await phone.sync();
    expect(read).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(drive.files.size).toBe(before);
    expect((await phone.store.state())!.pending).toHaveLength(0);
    expect((await phone.read()).items[0].name).toBe('Later laptop rename');
    expect((await phone.store.state())!.conflicts).toHaveLength(0);
  });

  it('keeps the outbox and local values if checkpoint coverage conceals different uploaded bytes', async () => {
    const { drive } = setupDrive();
    const a = await client(drive), b = await client(drive);
    await a.seed(); await a.sync(); await b.sync();
    await b.edit((l) => { l.items[0].name = 'Original queued value'; });
    drive.loseResponse = true;
    await expect(b.sync()).rejects.toThrow('Lost response');
    const pending = (await b.store.state())!.pending[0];
    const remote = drive.files.get(pending.file!)!;
    remote.writes.find((w) => pathOf(w.key)[2] === 'name')!.value = 'Different remote value';
    addEdits(drive, 10);
    await a.sync();
    await refreshCheckpoint(a.store, drive, a.session, signal);
    await expect(b.sync()).rejects.toThrow('differs from the queued edit');
    expect((await b.store.state())!.pending).toEqual([pending]);
    expect((await b.read()).items[0].name).toBe('Original queued value');
  });

  it('uses originals when a valid checkpoint omits a previously confirmed local receipt', async () => {
    const { drive } = setupDrive();
    const a = await client(drive), b = await client(drive);
    await a.seed(); await a.sync(); await b.sync();
    await b.edit((l) => { l.items[0].name = 'Already confirmed'; });
    await b.sync();
    const [file, batch] = [...drive.files].at(-1)!;
    // A snapshot was prepared against a cut that did not yet include this file.
    drive.files.delete(file);
    addEdits(drive, 10);
    await a.sync();
    await refreshCheckpoint(a.store, drive, a.session, signal);
    drive.files.set(file, batch);
    const read = vi.spyOn(drive, 'read');
    await b.sync();
    expect(read).toHaveBeenCalledTimes(10);
    expect((await b.read()).items[0]).toMatchObject({ name: 'Already confirmed', notes: 'Edit 10' });
  });

  it('keeps offline changes made during the fetch and tolerates a full staging cache', async () => {
    const { drive } = setupDrive();
    const laptop = await client(drive), phone = await client(drive);
    await laptop.seed(); await laptop.sync(); await phone.sync();
    addEdits(drive, 12); await laptop.sync();
    await refreshCheckpoint(laptop.store, drive, laptop.session, signal);
    addEdits(drive, 2);
    vi.spyOn(phone.store, 'cacheDownload').mockRejectedValue(new DOMException('Full', 'QuotaExceededError'));
    await runSync(phone.store, drive, phone.session, signal, () =>
      phone.edit((library) => { library.items[0].name = 'Edited during download'; }));
    expect((await phone.read()).items[0]).toMatchObject({ name: 'Edited during download', notes: 'Edit 14' });
    await laptop.sync();
    expect((await laptop.read()).items[0].name).toBe('Edited during download');
  });

  it('isolates staged downloads by deployment, account, identity and checksum', async () => {
    const d = new MockDrive(), a = await client(d), b = await client(d);
    await a.seed(); await a.sync();
    const [id, batch] = [...d.files][0];
    await a.store.cacheDownload(account.id, id, 'first', batch);
    expect(await b.store.cachedDownload(account.id, id, 'first')).toBeUndefined();
    expect(await a.store.cachedDownload('other', id, 'first')).toBeUndefined();
    expect(await a.store.cachedDownload(account.id, id, 'changed')).toBeUndefined();
    await a.store.pruneDownloads(account.id, new Map([[id, 'changed']]));
    expect(await a.store.cachedDownload(account.id, id, 'first')).toBeUndefined();
  });

  it('rotates two verified snapshots and preserves competing offline versions', async () => {
    const { drive, files } = setupDrive();
    const a = await client(drive), b = await client(drive);
    await a.seed();
    await a.sync();
    await b.sync();
    await b.edit((l) => { l.items[0].notes = 'Offline note'; });
    for (let i = 0; i < 3; i++) {
      addEdits(drive, 8);
      await a.sync();
      await refreshCheckpoint(a.store, drive, a.session, signal);
    }
    expect(files.size).toBe(2);
    expect([...files.values()].map((f) => f.count).sort((x,y) => x-y)).toEqual([17,25]);
    await b.sync();
    expect((await b.store.state())!.conflicts[0].values.sort()).toEqual(['Edit 24','Offline note']);
  });
});

it('merges independent score notes across clients and keeps releases and deletions', async () => {
  const drive = new MockDrive(), a = await client(drive), b = await client(drive);
  await a.seed(); await a.sync(); await b.sync();
  const bass = { id: crypto.randomUUID(), midi: 48, at: 120, release: null, grace: [{ midi: 47 }, { midi: 46 }] };
  const treble = { id: crypto.randomUUID(), midi: 67, at: 120, release: 510 };
  await a.edit(lib => { lib.items[0].score = [bass]; });
  await b.edit(lib => { lib.items[0].score = [treble]; });
  await a.sync(); await b.sync(); await a.sync();
  expect((await a.read()).items[0].score).toEqual([bass, treble]);
  await a.edit(lib => { lib.items[0].score![0].release = 740; });
  await b.edit(lib => { lib.items[0].score = [bass]; });
  await b.sync(); await a.sync(); await b.sync();
  expect((await b.read()).items[0].score).toEqual([{ ...bass, release: 740 }]);
});

it('syncs a passage after concurrent score additions pass the old per-passage limit', async () => {
  const drive = new MockDrive(), a = await client(drive), b = await client(drive);
  await a.seed(); await a.sync(); await b.sync();
  const notes = Array.from({ length: 4096 }, () => ({
    id: crypto.randomUUID(), midi: 60, at: 120, release: null,
  }));
  const other = { id: crypto.randomUUID(), midi: 67, at: 120, release: 510 };
  await a.edit(lib => { lib.items[0].score = notes; });
  await b.edit(lib => { lib.items[0].score = [other]; });
  await a.sync(); await b.sync(); await a.sync();
  for (const device of [a, b]) {
    const score = (await device.read()).items[0].score;
    expect(score).toHaveLength(notes.length + 1);
    expect(score?.at(-1)).toEqual(other);
  }
});
