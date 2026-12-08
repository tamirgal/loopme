import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openDB } from 'idb';
import { driveStore, type Backup } from '../api';
import { newPracticeVideo } from '../../../shared/practice';
import { bind, resolve, resolveMany, runSync, type RemoteFile, type Transport } from './engine';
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
      l.videos[0].speed = 0.8;
      l.videos[0].range = { startMs: 0, endMs: 3400, enabled: true };
    });
    await b.sync();
    expect(d.files.size).toBe(count);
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
    db.close();
    const store = driveStore(name);
    const migrated = await store.update((s, l) => ({
      state: bind(s, account),
      result: l.videos[0],
    }));
    expect(migrated).toEqual(v);
  });
});
