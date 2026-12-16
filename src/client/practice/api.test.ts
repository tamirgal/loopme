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
