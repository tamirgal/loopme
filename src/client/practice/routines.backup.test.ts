import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { changeList, exportBackup, importBackup, readLists } from './api';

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
  const backup = await exportBackup();
  expect(backup.version).toBe(2);
  await changeList('routine', (list) => {
    list.name = 'Today';
  });
  expect(await importBackup(backup, () => false)).toBeNull();
  expect((await readLists())[0].name).toBe('Today');
  await importBackup(backup, () => true);
  expect(await readLists()).toEqual(backup.lists);
  await importBackup({ format: 'LoopMe', version: 1, videos: [], items: [] }, () => true);
  expect(await readLists()).toEqual(backup.lists);
  const invalid = structuredClone(backup);
  invalid.lists![0].items.push(invalid.lists![0].items[0]);
  await expect(importBackup(invalid, () => true)).rejects.toThrow();
  expect(await readLists()).toEqual(backup.lists);
});
