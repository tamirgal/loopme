import 'fake-indexeddb/auto';
import { it, expect, vi } from 'vitest';
import { exportBackup, importBackup, importBackupFile, practiceApi as api } from './api';
import { EMPTY_QUERY, searchLibrary } from '../../shared/practiceLibrary';
import { startFromLink } from '../../shared/practice';

it.each(['?t=90','?v=aaaaaaaaaaa&t=1m30s','?start=90','#t=90'])('reads a linked instant from %s', suffix => {
  expect(startFromLink('https://youtu.be/aaaaaaaaaaa' + suffix)).toBe(90000);
});
it('restores exact items and search, reviews conflicts, and rejects invalid input atomically', async () => {
  const id = 'aaaaaaaaaaa';
  expect(await api.shelf()).toEqual([]);
  await api.open(id);
  const loop = await api.addLoop(id,{ name:'Verse', startMs:12345, endMs:17891, notes:'soft attack' });
  await api.addLoop(id,{ name:'Cue', startMs:23001, endMs:null });
  await Promise.all([
    api.patchLoop(id,loop.id,{tags:['accent']}),
    api.patchLoop(id,loop.id,{starred:true}),
    api.patchState(id,{title:'Study', channel:'Workshop', artist:'Example Trio', tags:['rhythm'],tagsRev:2}),
    api.patchState(id,{positionMs:34123,range:{startMs:12345,endMs:17891,enabled:true}}),
    api.patchState(id,{tags:['old'],tagsRev:1}),
  ]);
  expect((await api.open(id)).lastPositionMs).toBe(34123);
  const linked = await api.open(id,0);
  expect(linked).toMatchObject({lastPositionMs:0, range:{enabled:false},tags:['rhythm']});
  expect(linked.loops).toHaveLength(2);
  const search = async () => searchLibrary(await api.library(),{...EMPTY_QUERY,q:'trio workshop study verse soft accent rhythm'});
  const before = await search();
  expect(before).toHaveLength(1);
  expect(searchLibrary(await api.library(), {...EMPTY_QUERY,kinds:['starred']})).toEqual(before);
  const backup = await exportBackup();
  await api.forget(id);
  expect((await exportBackup()).items).toEqual([]);
  const unexpected = () => { throw new Error('Unexpected conflict'); };
  expect(await importBackup(backup,unexpected)).toEqual({videos:1,items:2});
  expect(await exportBackup()).toEqual(backup);
  expect(await search()).toEqual(before);
  expect(await importBackup(backup,unexpected)).toEqual({videos:0,items:0});
  await api.patchLoop(id,loop.id,{notes:'new'});
  const changed = await exportBackup();
  expect(await importBackup(backup,conflicts => { expect(conflicts).toHaveLength(1); return false; })).toBeNull();
  expect(await exportBackup()).toEqual(changed);
  await expect(importBackup({...backup, items:[...backup.items,{...backup.items[0],startMs:-1}]},unexpected)).rejects.toThrow();
  expect(await exportBackup()).toEqual(changed);
  await importBackup(backup,() => true);
  expect(await exportBackup()).toEqual(backup);
});

it('rechecks a shared preview atomically and preserves local edits unless explicitly replaced', async () => {
  const { previewShare, mergeShare } = await import('./api');
  const id = 'bbbbbbbbbbb';
  await api.open(id);
  const loop = await api.addLoop(id, { startMs: 1234, name: 'Original' });
  const shared = await exportBackup();
  await api.patchLoop(id, loop.id, { name: 'Local' });
  const preview = await previewShare(shared);
  await api.patchLoop(id, loop.id, { name: 'Newer local' });
  const result = await mergeShare(shared, preview, ['shared']);
  expect(result.refreshed?.conflicts[0].local.name).toBe('Newer local');
  await mergeShare(shared, result.refreshed!, []);
  expect((await api.video(id)).loops[0].name).toBe('Newer local');
  await mergeShare(shared, result.refreshed!, ['shared']);
  expect((await api.video(id)).loops[0].name).toBe('Original');
});

it('rejects an oversized backup before reading the file', async () => {
  const file = new File([], 'backup.json');
  const read = vi.fn();
  Object.defineProperties(file, { size: { value: 8 * 1024 * 1024 + 1 }, text: { value: read } });
  await expect(importBackupFile(file, () => true)).rejects.toThrow('8 MiB');
  expect(read).not.toHaveBeenCalled();
});

it('preserves a local score when a shared passage omits it and reviews a supplied change', async () => {
  const { previewShare, mergeShare, libraryBackup } = await import('./api');
  const id = 'share-score';
  const { loops: _, ...video } = await api.open(id);
  const loop = await api.addLoop(id, { startMs: 100, endMs: 1100, name: 'Original' });
  const note = { id: crypto.randomUUID(), midi: 60, at: 200, release: null };
  await api.writeScoreNote(id, loop.id, note.id, note);
  const item = { ...loop, videoId: id };
  const withoutScore = libraryBackup([video], [item], []);
  expect((await previewShare(withoutScore)).saved).toBe(1);
  const renamed = libraryBackup([video], [{ ...item, name: 'Shared name' }], []);
  await mergeShare(renamed, await previewShare(renamed), ['shared']);
  expect((await api.video(id)).loops[0]).toMatchObject({ name: 'Shared name', score: [note] });
  const newScore = [{ ...note, midi: 62 }];
  const changed = libraryBackup([video], [{ ...item, name: 'Shared name', score: newScore }], []);
  const review = await previewShare(changed);
  expect(review.conflicts).toHaveLength(1);
  await mergeShare(changed, review, ['shared']);
  expect((await api.video(id)).loops[0].score).toEqual(newScore);
});

it('exports and restores the full grace sequence and drops it when the anchor becomes a break', async () => {
  const id = 'grace-study';
  await api.open(id);
  const loop = await api.addLoop(id, { startMs: 100, endMs: 1100, name: 'Grace study' });
  const note = { id: crypto.randomUUID(), midi: 65, at: 300, release: null,
    grace: [{ midi: 60, string: 2, fret: 5 }, { midi: 62 }] };
  await api.writeScoreNote(id, loop.id, note.id, note);
  const backup = await exportBackup();
  expect(backup.version).toBe(7);
  await api.forget(id);
  await importBackup(JSON.parse(JSON.stringify(backup)), () => true);
  expect((await api.video(id)).loops[0].score).toEqual([note]);
  await api.writeScoreNote(id, loop.id, note.id, { midi: null });
  expect((await api.video(id)).loops[0].score).toEqual([{ id: note.id, midi: null, at: 300, release: null }]);
  await api.forget(id);
});

it.each([['videos', 2001], ['items', 10001]] as const)(
  'rejects excessive %s before visiting the first record', async (field, count) => {
    const records = new Array(count);
    Object.defineProperty(records, 0, { get() { throw new Error('Visited a record'); } });
    const before = await exportBackup();
    await expect(importBackup({format: 'LoopMe', version: 1, videos: [], items: [], [field]: records},
      () => true)).rejects.toThrow('at most');
    expect(await exportBackup()).toEqual(before);
  });

it('restores a version 1 record with an older UTC offset spelling', async () => {
  const timestamp = '2026-04-14T09:00:00+0200';
  const record = { videoId: 'ccccccccccc', title: 'Study', channel: '', durationMs: 0,
    lastPositionMs: 0, speed: 1, range: { startMs: null, endMs: null, enabled: false },
    lastLoopId: null, createdAt: timestamp, updatedAt: timestamp, lastOpenedAt: timestamp };
  await importBackup({ format: 'LoopMe', version: 1, videos: [record], items: [] }, () => true);
  expect((await exportBackup()).videos).toContainEqual(record);
});

it('records a calendar date, rejects invalid dates and restores it from a backup', async () => {
  const id = 'ddddddddddd';
  await api.open(id);
  await api.setYouTubeDate(id, '2020-02-29');
  await expect(api.setYouTubeDate(id, '2023-02-29')).rejects.toThrow();
  const backup = JSON.parse(JSON.stringify(await exportBackup()));
  await api.forget(id);
  await importBackup(backup, () => true);
  expect((await api.shelf()).find(video => video.videoId === id)?.youtubeDate).toBe('2020-02-29');
  await api.setYouTubeDate(id, undefined);
  expect((await api.video(id)).youtubeDate).toBeUndefined();
});

it('exports, restores and updates individual notes of a scored passage without losing concurrent writes', async () => {
  const video = 'scoretest01';
  await api.open(video);
  const loop = await api.addLoop(video, { startMs: 100, endMs: 1100 });
  const low = { id: crypto.randomUUID(), midi: 60, at: 150, release: null };
  const high = { id: crypto.randomUUID(), midi: 67, at: 150, release: 650 };
  await Promise.all([api.writeScoreNote(video, loop.id, low.id, low), api.writeScoreNote(video, loop.id, high.id, high)]);
  const changed = await api.writeScoreNote(video, loop.id, low.id, { midi: null });
  expect(changed.score).toEqual([{ ...low, midi: null }, high]);
  const silent = await api.writeScoreNote(video, loop.id, high.id, { midi: null });
  expect(silent.score).toHaveLength(2);
  await api.writeScoreNote(video, loop.id, low.id, { midi: low.midi });
  await api.writeScoreNote(video, loop.id, high.id, { midi: high.midi });
  const backup = await exportBackup();
  expect(backup.version).toBe(3);
  await api.deleteLoop(video, loop.id);
  await importBackup(backup, () => true);
  expect((await api.video(video)).loops[0].score).toEqual([low, high]);
  await api.writeScoreNote(video, loop.id, low.id, { release: 800 });
  const rest = { id: crypto.randomUUID(), at: 850, release: 950, midi: null };
  await api.writeScoreNote(video, loop.id, rest.id, rest);
  const withRest = await exportBackup();
  expect(withRest.version).toBe(4);
  await api.deleteLoop(video, loop.id);
  await importBackup(withRest, () => true);
  expect((await api.video(video)).loops[0].score).toContainEqual(rest);
  await api.writeScoreNote(video, loop.id, rest.id, null);
  await expect(api.writeScoreNote(video, loop.id, low.id, null, low)).rejects.toThrow('changed since your edit');
  await api.writeScoreNote(video, loop.id, high.id, null);
  expect((await api.video(video)).loops[0].score).toEqual([{ ...low, release: 800 }]);
});

it('moves a phrase through its own onsets and rolls back collisions and stale group undo', async () => {
  const video = 'batchtest01';
  await api.open(video);
  const loop = await api.addLoop(video, { startMs: 100, endMs: 2000 });
  const first = { id: crypto.randomUUID(), midi: 60, at: 200, release: 350 };
  const second = { id: crypto.randomUUID(), midi: 60, at: 400, release: null };
  const other = { id: crypto.randomUUID(), midi: 60, at: 800, release: null };
  const events = [first, second, other];
  await api.writeScoreChanges(video, loop.id, events.map(n => ({ id: n.id, change: n })));
  const move = { ids: [first.id, second.id], action: 'move' as const, amount: 200 };
  const moved = await api.writeScoreChanges(video, loop.id, move);
  expect(moved.score).toEqual([{ ...first, at: 400, release: 550 }, { ...second, at: 600 }, other]);
  await expect(api.writeScoreChanges(video, loop.id, move)).rejects.toThrow('already starts');
  expect((await api.video(video)).loops[0].score).toEqual(moved.score);
  await api.writeScoreNote(video, loop.id, second.id, { midi: 61 });
  const undo = moved.edits.map(e => ({ id: e.id, change: e.before, expected: e.after }));
  await expect(api.writeScoreChanges(video, loop.id, undo)).rejects.toThrow('changed since');
  expect((await api.video(video)).loops[0].score?.[0]).toEqual(moved.score[0]);
});

it('toggles consecutive pitch taps against the stored event and preserves its timing', async () => {
  const video = 'pitchtest01';
  await api.open(video);
  const loop = await api.addLoop(video, { startMs: 100, endMs: 2000 });
  const rest = { id: crypto.randomUUID(), midi: null, at: 220, release: 710 };
  await api.writeScoreNote(video, loop.id, rest.id, rest);
  const tap = () => api.writeScoreChanges(video, loop.id, [{
    id: rest.id, change: { midi: 60, string: 2, fret: 5 }, togglePitch: true,
  }]);
  const [on, off] = await Promise.all([tap(), tap()]);
  expect(on.score).toEqual([{ ...rest, midi: 60, string: 2, fret: 5 }]);
  expect(off.score).toEqual([rest]);
});

it('restores chord symbols and text together from a cue-only backup', async () => {
  const video = 'cuebackup01';
  await api.open(video);
  const loop = await api.addLoop(video, { startMs: 100, endMs: 1600 });
  const chord = { id: crypto.randomUUID(), at: 500, release: null, midi: null, cue: { kind: 'chord' as const, text: 'G7♭9' } };
  const text = { ...chord, id: crypto.randomUUID(), release: 900, cue: { kind: 'text' as const, text: 'Hold the bass' } };
  await api.writeScoreChanges(video, loop.id, [chord, text].map(change => ({ id: change.id, change })));
  const backup = await exportBackup();
  expect(backup.version).toBe(5);
  await api.deleteLoop(video, loop.id);
  await importBackup(backup, () => true);
  expect((await api.video(video)).loops[0].score).toEqual(expect.arrayContaining([chord, text]));
});

it.each([[0, 6], [8, 8], [6, 9], [7, 9], [2, 9]] as const)('round-trips beat subdivision %i without retiming the notes', async (subdivision, version) => {
  const video = 'barbackup01';
  await api.open(video);
  const loop = await api.addLoop(video, { startMs: 100, endMs: 1600 });
  const bar = { id: crypto.randomUUID(), midi: null, at: 450, release: null,
    bar: { meter: '4/4' as const, tuplets: [subdivision, 3, 5, 0] as (0 | 2 | 3 | 5 | 6 | 7 | 8)[], pickup: { at: 231, slots: 3 } } };
  const end = { ...bar, id: crypto.randomUUID(), at: 1600, bar: { meter: '4/4' as const, tuplets: [] } };
  const tone = { id: crypto.randomUUID(), midi: 60, at: 231, release: 370 };
  await api.writeScoreChanges(video, loop.id, [bar, tone, end].map(change => ({ id: change.id, change })));
  const backup = await exportBackup();
  expect(backup.version).toBe(version);
  await api.deleteLoop(video, loop.id);
  await importBackup(backup, () => true);
  expect((await api.video(video)).loops[0].score).toEqual([tone, bar, end]);
  await api.forget(video);
});

it('imports score updates atomically, preserving other events and rejecting stale updates', async () => {
  const { scoreContext, scoreRevision } = await import('../../shared/scoreTransfer');
  const video = 'transfer001';
  await api.open(video);
  const loop = await api.addLoop(video, { name: 'Example', startMs: 100, endMs: 2000, notes: 'Keep' });
  const context = scoreContext(video, loop);
  const note = { id: crypto.randomUUID(), midi: 60, at: 200, release: 400 };
  const chord = { id: crypto.randomUUID(), midi: null, at: 200, release: null, cue: { kind: 'chord' as const, text: 'C' } };
  const bar = { id: crypto.randomUUID(), midi: null, at: 100, release: null, bar: { meter: '4/4' as const, tuplets: [6, 0, 0, 0] as const } };
  const technique = { id: crypto.randomUUID(), midi: null, at: 300, release: 450, cue: { kind: 'text' as const, text: 'Vibrato' } };
  const key = { id: crypto.randomUUID(), midi: null, at: 100, release: null, keySignature: 'C major' };
  const otherEvents = [chord, { ...bar, bar: { ...bar.bar, tuplets: [...bar.bar.tuplets] } }, technique, key];
  const base = { format: 'LoopMeScoreUpdate' as const, version: 1 as const, videoId: video, loopId: loop.id, startMs: 100, endMs: 2000 };
  const replace = { ...base, expectedRevision: context.scoreRevision, operation: 'replace' as const, events: [note, ...otherEvents] };
  await api.writeScoreChanges(video, loop.id, replace);
  expect((await api.writeScoreChanges(video, loop.id, replace)).edits).toEqual([]);
  const result = [{ ...note, string: 2, fret: 5 }, ...otherEvents];
  const patch = { ...base, expectedRevision: scoreRevision([note, ...otherEvents]), resultRevision: scoreRevision(result),
    operation: 'patch' as const, changes: [{ action: 'edit' as const, id: note.id, fields: { string: 2, fret: 5 } }] };
  const [first, retry] = await Promise.all([api.writeScoreChanges(video, loop.id, patch), api.writeScoreChanges(video, loop.id, patch)]);
  expect(first.score).toEqual(expect.arrayContaining(result));
  expect(retry.edits).toEqual([]);
  await expect(api.writeScoreChanges(video, loop.id, replace)).rejects.toThrow('score has changed');
  await expect(api.writeScoreChanges(video, loop.id, { ...patch, endMs: 1999 })).rejects.toThrow('range has changed');
  const saved = (await api.video(video)).loops[0];
  expect(saved.notes).toBe('Keep');
  expect(saved.score).toEqual(expect.arrayContaining(result));
  await api.forget(video);
});

it('rejects a competing update or invalid score and can atomically delete events', async () => {
  const { scoreRevision } = await import('../../shared/scoreTransfer');
  const video = 'transfer002';
  await api.open(video);
  const loop = await api.addLoop(video, { startMs: 100, endMs: 2000 });
  const note = { id: crypto.randomUUID(), midi: 60, at: 500, release: 600 };
  const base = { format: 'LoopMeScoreUpdate' as const, version: 1 as const, videoId: video, loopId: loop.id,
    startMs: 100, endMs: 2000, operation: 'replace' as const, expectedRevision: scoreRevision([]) };
  await expect(api.writeScoreChanges(video, loop.id, { ...base, events: [{ ...note, string: 0, fret: 5 }] })).rejects.toThrow();
  await expect(api.writeScoreChanges(video, loop.id, { ...base, events: [note, { ...note, id: crypto.randomUUID() }] })).rejects.toThrow('Duplicate');
  const results = await Promise.allSettled([
    api.writeScoreChanges(video, loop.id, { ...base, events: [note] }),
    api.writeScoreChanges(video, loop.id, { ...base, events: [{ ...note, midi: 61 }] }),
  ]);
  expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
  const remove = { ...base, operation: 'patch' as const, expectedRevision: scoreRevision([note]),
    resultRevision: scoreRevision([]), changes: [{ action: 'remove' as const, id: note.id }] };
  expect((await api.writeScoreChanges(video, loop.id, remove)).score).toEqual([]);
  expect((await api.writeScoreChanges(video, loop.id, remove)).edits).toEqual([]);
  await api.forget(video);
});
