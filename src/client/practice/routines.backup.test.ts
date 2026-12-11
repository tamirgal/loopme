import 'fake-indexeddb/auto';
import { readRoutineLink, routineLink, saveSharedRoutine, snapshotEntries } from './routineShare';
import { appendItems, type Routine } from './routines';
import { afterEach, expect, it, vi } from 'vitest';
import { Blob as StreamBlob } from 'node:buffer';

afterEach(() => vi.unstubAllGlobals());
import { changeList, exportBackup, importBackup, practiceApi, readLists } from './api';

it('restores list backups atomically and preserves lists when importing version 1', async () => {
  await changeList(
    'routine',
    (list) => {
      list.items.push({
        key: 'aaaaaaaaaaa:verse',
        name: 'Verse',
        rule: { mode: 'passes', count: 2 },
      });
    },
    'Daily study',
  );
  const videoId = 'aaaaaaaaaaa';
  await practiceApi.open(videoId);
  const loop = await practiceApi.addLoop(videoId, { name: 'Verse', startMs: 100, endMs: 900 });
  await practiceApi.patchLoop(videoId, loop.id, { starred: true });
  const backup = await exportBackup();
  await practiceApi.patchLoop(videoId, loop.id, { starred: false });
  expect(backup.version).toBe(2);
  await changeList('routine', (list) => {
    list.name = 'Today';
  });
  expect(await importBackup(backup, () => false)).toBeNull();
  expect((await readLists())[0].name).toBe('Today');
  await importBackup(backup, () => true);
  expect(await readLists()).toEqual(backup.lists);
  expect((await practiceApi.video(videoId)).loops[0].starred).toBe(true);
  await importBackup({ format: 'LoopMe', version: 1, videos: [], items: [] }, () => true);
  expect(await readLists()).toEqual(backup.lists);
  const invalid = structuredClone(backup);
  invalid.lists![0].items.push(invalid.lists![0].items[0]);
  await expect(importBackup(invalid, () => true)).rejects.toThrow();
  expect(await readLists()).toEqual(backup.lists);
});

it('opens, saves and re-shares a standalone practice-list link with order and rule overrides', async () => {
  vi.stubGlobal('Blob', StreamBlob);
  const list: Routine = {
    id: 'example',
    name: 'Two passages', speed: 0.75,
    rule: { mode: 'passes', count: 3 },
    items: [
      {
        key: 'first',
        name: 'Intro',
        source: { videoId: 'aaaaaaaaaaa', videoTitle: 'Lesson', startMs: 120, endMs: 340 },
      },
      {
        key: 'second',
        name: 'Coda', skipped: true, speed: 0.5,
        rule: { mode: 'manual' },
        source: { videoId: 'bbbbbbbbbbb', videoTitle: 'Etude', startMs: 300, endMs: 900 },
      },
    ],
  };
  const share = (r: Routine) => routineLink(r, new Map(snapshotEntries(r).map((e) => [e.key, e])));
  const received = await readRoutineLink(new URL(await share(list)).hash);
  expect(received.items.map((i) => i.name)).toEqual(['Intro', 'Coda']);
  expect(received.items[1].skipped).toBe(true);
  expect(received.speed).toBe(0.75);
  expect(received.items.map(i => i.speed)).toEqual([undefined, 0.5]);
  expect(received.rule).toEqual(list.rule);
  expect(received.items[1].rule).toEqual({ mode: 'manual' });
  expect(received.items.map((i) => i.source)).toEqual(list.items.map((i) => i.source));
  await saveSharedRoutine(received);
  const saved = (await readLists()).find((l) => l.id === received.id)!;
  expect(await readRoutineLink(new URL(await share(saved)).hash)).toEqual(received);
});

it('appends a video queue once and preserves each list’s playback rules', () => {
  const list: Routine = {
    id: 'daily', name: 'Daily', rule: { mode: 'manual' },
    items: [{ key: 'a', name: 'First' }],
  };
  const queue: Routine['items'] = [
    { key: 'b', name: 'Second' },
    { key: 'a', name: 'First' },
    { key: 'c', name: 'Third', rule: { mode: 'passes', count: 2 } },
  ];
  appendItems(list, queue, { mode: 'once' });
  appendItems(list, queue, { mode: 'once' });
  expect(list.rule).toEqual({ mode: 'manual' });
  expect(list.items).toEqual([
    { key: 'a', name: 'First' },
    { key: 'b', name: 'Second', rule: { mode: 'once' } },
    queue[2],
  ]);
});
