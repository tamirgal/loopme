import { prepareScoreUpdate, type ScoreUpdate } from '../../shared/scoreTransfer';
import { isNewSubdivision } from '../../shared/scoreBars';
import { matchesPitch, selectionChanges, type ScoreChange, type SelectionCommand, noteSchema, noteOrder, shiftedNoteTiming, latestNoteStart, type ScoreNote } from '../../shared/score';
import { openDB, type DBSchema, type IDBPTransaction } from 'idb';
import { z } from 'zod';
import { buildLibrary, MAX_TAGS, normalizeTags, tagVocabulary } from '../../shared/practiceLibrary';
import { newPracticeVideo, nextLoopName, shelfItem, MIN_LOOP_MS, type PracticeLoop, type PracticeVideo } from '../../shared/practice';
import type { Batch } from './drive/model';
import type { SyncState } from './drive/engine';
import { namespace } from '../../shared/deployment';

import { routineSchema, type Routine } from './routineSchema';

const ms = z.number().int().safe().nonnegative();
// Version 1 backups also accept compact UTC offsets. Preserve the original timestamp.
const isoDate = z.iso.datetime({ offset: true });
const date = z.string().refine(value =>
  isoDate.safeParse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')).success, 'Invalid timestamp.');
const vid = z.string().regex(/^[\w-]{11}$/);
// Check lengths before Zod visits individual entries or constructs validation errors.
function boundedArray<T extends z.ZodType>(entry: T, limit: number, label: string) {
  return z.custom<unknown[]>(value => Array.isArray(value) && value.length <= limit,
    { message: `Expected a list of at most ${limit} ${label}.` }).pipe(z.array(entry));
}
const tags = boundedArray(z.string(), MAX_TAGS, 'tags').refine(t => JSON.stringify(normalizeTags(t)) === JSON.stringify(t)).optional();
const range = z.object({ startMs: ms.nullable(), endMs: ms.nullable(), enabled: z.boolean() })
  .refine(r => !r.enabled || (r.startMs !== null && r.endMs !== null && r.endMs - r.startMs >= MIN_LOOP_MS));
const videoSchema = z.object({
  videoId: vid, title: z.string(), channel: z.string(), artist: z.string().optional(), tags,
  youtubeDate: z.iso.date().optional(), tagsRev: ms.optional(), durationMs: ms, lastPositionMs: ms, speed: z.number().finite().positive(),
  range, lastLoopId: z.string().nullable(), createdAt: date, updatedAt: date, lastOpenedAt: date,
}).strict();
const itemSchema = z.object({
  score: z.array(noteSchema).refine(ns => new Set(ns.map(n => n.id)).size === ns.length)
    .transform(ns => ns.length ? ns.sort(noteOrder) : undefined).optional(),
  videoId: vid, id: z.string().min(1), name: z.string(), notes: z.string(), tags, starred: z.boolean().default(false).optional(),
  startMs: ms, endMs: ms.nullable(), createdAt: date, updatedAt: date,
}).strict().refine(l => l.endMs === null || l.endMs - l.startMs >= MIN_LOOP_MS);
const backupSchema = z.object({
  format: z.literal('LoopMe'), version: z.literal([1,2,3,4,5,6,7,8,9]), lists:boundedArray(routineSchema, 2000, 'practice lists').optional(), videos: boundedArray(videoSchema, 2_000, 'videos'),
  items: boundedArray(itemSchema, 10_000, 'loops and bookmarks'),
}).strict().superRefine((b, ctx) => {
  if((b.version===1 && b.lists!==undefined) || (b.version===2 && !b.lists) || new Set(b.lists?.map(l=>l.id)).size!==(b.lists?.length??0))ctx.addIssue({code:'custom',message:'Invalid practice list collection.'});
  const ids = new Set(b.videos.map(v => v.videoId));
  const keys = new Set(b.items.map(i => JSON.stringify([i.videoId, i.id])));
  if (ids.size !== b.videos.length || keys.size !== b.items.length || b.items.some(i => !ids.has(i.videoId)))
    ctx.addIssue({ code: 'custom', message: 'Duplicate keys or an item with no parent video.' });
});
type Video = z.infer<typeof videoSchema>;
type Item = z.infer<typeof itemSchema>;
interface Schema extends DBSchema {
  lists:{key:string;value:Routine};
  migrations:{key:string;value:boolean};
  drive: {key: string; value: SyncState};
  videos: { key: string; value: Video };
  items: { key: [string, string]; value: Item; indexes: { byVideo: string } };
}
async function connect(name = namespace) {
  const db = await openDB<Schema>(name, 9, { async upgrade(db, old, _version, tx) {
    if (old < 1) {
      db.createObjectStore('videos', { keyPath: 'videoId' });
      db.createObjectStore('items', { keyPath: ['videoId', 'id'] }).createIndex('byVideo', 'videoId');
    }
    if(old<3){db.createObjectStore('lists',{keyPath:'id'});db.createObjectStore('migrations');}
    if (old < 2) db.createObjectStore('drive');
    if (old > 0 && old < 7) {
      let cursor = await tx.objectStore('items').openCursor();
      while (cursor) {
        await cursor.update({ ...cursor.value, ...(old < 4 ? { starred: false } : {}), score: cursor.value.score ?? [] });
        cursor = await cursor.continue();
      }
    }
  }, blocked() { window.dispatchEvent(new Event('loopme-storage-blocked')); }, blocking() { db.close(); connection = undefined; } });
  // The released list editor used a separate database. Upgrading it fences older
  // writers before reading the snapshot. The destination marker commits with all lists.
  try {
    if(!await db.get('migrations','lists-v1')){
      const old=await openDB(name+'practice-lists',2,{upgrade(source){
        if(!source.objectStoreNames.contains('lists'))source.createObjectStore('lists',{keyPath:'id'});
      },blocked(){window.dispatchEvent(new Event('loopme-storage-blocked'));}});
      let lists:Routine[];
      try{lists=(await old.getAll('lists')).map(value=>routineSchema.parse(value));}finally{old.close();}
      const tx=db.transaction(['migrations','lists'],'readwrite');
      if(!await tx.objectStore('migrations').get('lists-v1')){
        for(const list of lists)await tx.objectStore('lists').add(list);
        await tx.objectStore('migrations').put(true,'lists-v1');
      }
      await tx.done;
    }
    return db;
  }catch(error){db.close();throw error;}
}
let connection: ReturnType<typeof connect> | undefined;
function database() {
  return connection ??= connect().catch(e => {
    connection = undefined;
    throw new Error('Allow browser site storage and try again. ' + e.message);
  });
}
type Mode = 'readonly' | 'readwrite';
type Tx<M extends Mode = Mode> = IDBPTransaction<Schema, ['videos', 'items', 'lists'], M>;
async function transaction<T, M extends Mode>(mode: M, run: (tx: Tx<M>) => Promise<T>, libraryWrite = true) {
  const db = await database();
  const tx = db.transaction(['videos', 'items', 'lists'], mode);
  try {
    const result = await run(tx);
    await tx.done;
    if (mode === 'readwrite' && libraryWrite) window.dispatchEvent(new Event('loopme-library-write'));
    return result;
  } catch (e) {
    try { tx.abort(); } catch { /* already finished */ }
    await tx.done.catch(() => {});
    throw e;
  }
}
interface DownloadCache extends DBSchema {
  downloads: { key: [string, string, string]; value: Batch };
}
export function driveStore(dbName = namespace) {
  // Disposable staging has its own database so older releases can reopen the main library.
  const openCache = () => openDB<DownloadCache>(dbName + ':drive-downloads', 1, {
    upgrade(database) { database.createObjectStore('downloads'); },
  });
  let staging: ReturnType<typeof openCache> | undefined;
  const cache = () => staging ??= openCache().catch((error) => { staging = undefined; throw error; });
  let isolated: ReturnType<typeof connect> | undefined;
  const db = () => dbName === namespace ? database() : (isolated ??= connect(dbName));
  return {
    async cachedDownload(account: string, id: string, checksum: string) {
      return (await cache()).get('downloads', [account, id, checksum]);
    },
    async cacheDownload(account: string, id: string, checksum: string, batch: Batch) {
      await (await cache()).put('downloads', batch, [account, id, checksum]);
    },
    async removeDownloads(account: string, files: { id: string; checksum: string }[]) {
      const tx = (await cache()).transaction('downloads', 'readwrite');
      await Promise.all(files.map((file) => tx.store.delete([account, file.id, file.checksum])));
      await tx.done;
    },
    async pruneDownloads(account: string, remaining: Map<string, string>) {
      const tx = (await cache()).transaction('downloads', 'readwrite');
      const keys = await tx.store.getAllKeys();
      await Promise.all(keys.filter(([owner, id, checksum]) =>
        owner === account && remaining.get(id) !== checksum).map((key) => tx.store.delete(key)));
      await tx.done;
    },
    async state() { return (await db()).get('drive','sync'); },
    async update<T>(run: (state: SyncState | undefined, local: Backup) => {state: SyncState; library?: Backup; result: T}) {
      const database = await db();
      const tx = database.transaction(['drive','videos','items','lists'],'readwrite');
      const videos = tx.objectStore('videos'), items = tx.objectStore('items'), drive = tx.objectStore('drive');
      try {
        const lists=tx.objectStore('lists');
        const [state, currentVideos, currentItems,currentLists] = await Promise.all([drive.get('sync'),videos.getAll(),items.getAll(),lists.getAll()]);
        const {state:next,library,result} = run(state,libraryBackup(currentVideos,currentItems,currentLists));
        if (library) {
          const safe = validateBackup(library);
          const nextLists=new Map(safe.lists?.map(l=>[l.id,l]));
          const oldLists=new Map(currentLists.map(l=>[l.id,l]));
          for(const l of currentLists)if(!nextLists.has(l.id))await lists.delete(l.id);
          for(const [id,list] of nextLists)if(JSON.stringify(list)!==JSON.stringify(oldLists.get(id)))await lists.put(list);
          const videoIds = new Set(safe.videos.map(v => v.videoId));
          const itemKeys = new Set(safe.items.map(i => JSON.stringify([i.videoId,i.id])));
          for (const v of currentVideos) if (!videoIds.has(v.videoId)) await videos.delete(v.videoId);
          for (const i of currentItems) if (!itemKeys.has(JSON.stringify([i.videoId,i.id]))) await items.delete([i.videoId,i.id]);
          const oldVideos = new Map(currentVideos.map(v => [v.videoId, v]));
          const oldItems = new Map(currentItems.map(i => [JSON.stringify([i.videoId,i.id]), i]));
          for (const v of safe.videos) {
            if (!oldVideos.has(v.videoId) || JSON.stringify(videoSchema.parse(oldVideos.get(v.videoId))) !== JSON.stringify(v)) await videos.put(v);
          }
          for (const i of safe.items) {
            const key = JSON.stringify([i.videoId,i.id]);
            if (!oldItems.has(key) || JSON.stringify(itemSchema.parse(oldItems.get(key))) !== JSON.stringify(i)) await items.put(i);
          }
        }
        await drive.put(next,'sync');
        await tx.done;
        return result;
      } catch (error) { try { tx.abort(); } catch { /* already aborted */ } await tx.done.catch(() => {}); throw error; }
    },
  };
}

const now = () => new Date().toISOString();
async function required(tx: Tx, id: string) {
  const v = await tx.objectStore('videos').get(id);
  if (!v) throw new Error('This video was removed. Reopen its link to start again.');
  return v;
}
export const assemble = (v: Video, items: Item[]): PracticeVideo => ({
  ...v, loops: items.map(({ videoId: _parent, ...loop }) => loop).sort((a,b) => a.createdAt.localeCompare(b.createdAt)),
});
async function hydrated(tx: Tx, v: Video) {
  return assemble(v, await tx.objectStore('items').index('byVideo').getAll(v.videoId));
}
export function libraryBackup(videos:Video[],items:Item[],lists:Routine[]):Backup{
  let version: Backup['version'] = lists.length ? 2 : 1;
  const records = items.map(({ score, ...item }) => {
    if (!score?.length) return item;
    for (const note of score) {
      const required = note.bar?.tuplets.some(isNewSubdivision) ? 9 : note.bar?.tuplets.includes(8) ? 8 : note.grace ? 7 : note.bar ? 6
        : note.cue || note.keySignature ? 5 : note.midi === null ? 4 : 3;
      if (required > version) version = required;
    }
    return { ...item, score };
  });
  return { format: 'LoopMe', version, videos, items: records, ...(lists.length ? { lists } : {}) };
}
export const exportBackup = () => transaction('readonly',async tx=>libraryBackup(...await Promise.all([
  tx.objectStore('videos').getAll(),tx.objectStore('items').getAll(),tx.objectStore('lists').getAll()
])));
export const readLists=()=>transaction('readonly',tx=>tx.objectStore('lists').getAll());
export const deleteList = (id: string) => transaction('readwrite', tx => tx.objectStore('lists').delete(id));
export async function changeList(id:string,change:(list:Routine)=>void,initial?:string|Routine){
  return transaction('readwrite',async tx=>{
    const store=tx.objectStore('lists');
    const list:Routine|undefined=(await store.get(id))??(typeof initial==='string'?{id,name:initial,rule:{mode:'once'},items:[]}:initial);
    if(!list)throw new Error('This list is unavailable.');
    change(list);
    await store.put(routineSchema.parse(list));
  });
}
async function allVideos() {
  const [videos,items]=await transaction('readonly',tx=>Promise.all([tx.objectStore('videos').getAll(),tx.objectStore('items').getAll()]));
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    if (!groups.has(item.videoId)) groups.set(item.videoId, []);
    groups.get(item.videoId)!.push(item);
  }
  return videos.map(v => assemble(v, groups.get(v.videoId) ?? []));
}
type StatePatch = Partial<Pick<Video,'tags'|'tagsRev'|'range'|'speed'|'title'|'channel'|'artist'|'durationMs'|'lastLoopId'>> & { positionMs?: number };
async function writeScoreChanges(videoId: string, loopId: string, request: ScoreChange[] | SelectionCommand | ScoreUpdate) {
  return transaction('readwrite', async tx => {
    const store = tx.objectStore('items');
    const item = await store.get([videoId, loopId]);
    if (!item || item.endMs === null) throw new Error('Select a saved loop to edit its score.');
    const loopEnd = item.endMs;
    const notes = item.score ?? [];
    const changes = Array.isArray(request) ? request
      : 'format' in request ? prepareScoreUpdate(videoId, item, request).changes
      : selectionChanges(request, notes, item.startMs, loopEnd);
    if (!changes.length) return { score: notes, edits: [] };
    const ids = new Set(changes.map(change => change.id));
    const original = new Map(notes.map(note => [note.id, note]));
    const score = notes.filter(note => !ids.has(note.id));
    const key = (n: ScoreNote) => n.at + '/' + n.midi;
    const occupied = new Set(score.filter(n => n.midi !== null).map(key));
    const edits = changes.map(({ id, change, expected, togglePitch }) => {
      const previous = original.get(id);
      const before = previous ? noteSchema.parse(previous) : null;
      if (expected !== undefined && JSON.stringify(before) !== JSON.stringify(expected))
        throw new Error('This note changed since your edit. Its latest version has been kept.');
      let patch = change;
      if (togglePitch && change) {
        if (!before) throw new Error('This event has been removed.');
        if (change.midi != null && matchesPitch(before, { ...change, midi: change.midi })) patch = { midi: null, string: undefined, fret: undefined, step: undefined, accidental: undefined };
      }
      if (before && expected === undefined && change?.at !== undefined && change.release === undefined) {
        if (change.at < item.startMs || change.at > latestNoteStart(before, item.startMs, loopEnd))
          throw new Error('Choose a start that keeps the event inside the loop.');
        patch = { ...change, ...shiftedNoteTiming(before, change.at, loopEnd) };
      }
      const after = patch ? noteSchema.parse({ ...(expected === undefined ? previous : null), ...patch, id,
        ...(patch.midi === null ? { grace: undefined } : {}) }) : null;
      if (after) {
        if (after.bar && (after.at < item.startMs || after.at > loopEnd))
          throw new Error('Choose a barline time inside the loop.');
        if (after.bar && score.some(n => n.bar && n.at === after.at))
          throw new Error('A barline already exists at that time.');
        if (after.cue && (after.at < item.startMs || after.at >= loopEnd || (after.release ?? loopEnd) > loopEnd))
          throw new Error('Choose a cue time inside the loop.');
        if (after.cue && score.some(n => n.at === after.at && n.cue?.kind === after.cue?.kind))
          throw new Error('A cue of this kind already starts here. Edit the existing cue or choose another time.');
        if (after.midi !== null && occupied.has(key(after))) throw new Error('This pitch already starts at that time.');
        occupied.add(key(after));
        score.push(after);
      }
      return { id, before, after };
    });
    score.sort(noteOrder);
    await store.put(itemSchema.parse({ ...item, score, updatedAt: now() }));
    return { score, edits };
  });
}

export const practiceApi = {
  library: async () => buildLibrary(await allVideos()),
  tags: async () => tagVocabulary(await allVideos()),
  shelf: async () => (await allVideos()).map(shelfItem).sort((a,b) => Date.parse(b.lastOpenedAt) - Date.parse(a.lastOpenedAt) || a.videoId.localeCompare(b.videoId)),
  video: (id: string) => transaction('readonly', async tx => hydrated(tx, await required(tx,id))),
  open: (id: string, startMs: number | null = null) => transaction('readwrite', async tx => {
    const store = tx.objectStore('videos');
    const { loops, ...defaults } = newPracticeVideo(vid.parse(id), now());
    const v = { ...(await store.get(id) ?? defaults), lastOpenedAt: defaults.lastOpenedAt };
    if (startMs !== null) { v.lastPositionMs = ms.parse(startMs); v.range = { ...v.range, enabled: false }; }
    await store.put(v);
    return hydrated(tx,v);
  }),
  recordPlayback: (id: string) => transaction('readwrite', async tx => {
    const store = tx.objectStore('videos');
    const video = await store.get(id);
    if (video) await store.put({ ...video, lastOpenedAt: now() });
  }),
  forget: (id: string) => transaction('readwrite', async tx => {
    const items = tx.objectStore('items');
    for (const key of await items.index('byVideo').getAllKeys(id)) await items.delete(key);
    await tx.objectStore('videos').delete(id);
  }),
  patchState: (id: string, body: StatePatch) => transaction('readwrite', async tx => {
    const v = await required(tx,id);
    const { positionMs, ...patch } = body;
    if (patch.tags && (patch.tagsRev ?? 0) < (v.tagsRev ?? 0)) { delete patch.tags; delete patch.tagsRev; }
    const next = videoSchema.parse({ ...v, ...patch, lastPositionMs: Math.round(positionMs ?? v.lastPositionMs), updatedAt: now() });
    await tx.objectStore('videos').put(next);
    return next;
  }, Object.keys(body).some(key => ['title','channel','durationMs','artist','tags'].includes(key))),
  setYouTubeDate: (id: string, youtubeDate: string | undefined) => transaction('readwrite', async tx => {
    const video = await required(tx, id);
    if (video.youtubeDate === youtubeDate) return video;
    const next = videoSchema.parse({ ...video, youtubeDate, updatedAt: now() });
    await tx.objectStore('videos').put(next);
    return next;
  }),
  addLoop: (id: string, body: { startMs: number; endMs?: number | null; name?: string; notes?: string }) => transaction('readwrite', async tx => {
    const v = await hydrated(tx,await required(tx,id));
    const endMs = body.endMs ?? null;
    const item = itemSchema.parse({ ...body, videoId: id, id: crypto.randomUUID(), endMs,
      name: body.name ?? nextLoopName(v.loops,endMs === null ? 'point' : 'loop'), notes: body.notes ?? '', createdAt: now(), updatedAt: now() });
    await tx.objectStore('items').add(item);
    const { loops, ...record } = v;
    await tx.objectStore('videos').put({ ...record, lastLoopId: item.id, updatedAt: now() });
    return item;
  }),
  writeScoreChanges,
  async writeScoreNote(videoId: string, loopId: string, id: string, change: Partial<ScoreNote> | null, expected?: ScoreNote | null) {
    const { score, edits } = await writeScoreChanges(videoId, loopId, [{ id, change, expected }]);
    return { score, edit: edits[0] };
  },
  patchLoop: (id: string, loopId: string, patch: Partial<Pick<PracticeLoop,'starred'|'tags'|'startMs'|'endMs'|'notes'|'name'>>) => transaction('readwrite', async tx => {
    const store = tx.objectStore('items');
    const old = await store.get([id,loopId]);
    if (!old) throw new Error('This item was removed. Refresh the library.');
    const item = itemSchema.parse({ ...old, ...patch, updatedAt: now() });
    await store.put(item);
    return item;
  }),
  deleteLoop: (id: string, loopId: string) => transaction('readwrite', async tx => {
    await tx.objectStore('items').delete([id,loopId]);
    const v = await required(tx,id);
    if (v.lastLoopId === loopId) await tx.objectStore('videos').put({ ...v, lastLoopId: null, updatedAt: now() });
  }),
};

// Review and apply share a transaction. A concurrent tab cannot edit a reviewed row between them.
export async function importBackup(raw: unknown, approve: (conflicts: string[]) => boolean) {
  const backup = validateBackup(raw);
  return transaction('readwrite', async tx => {
    const conflicts: string[] = [];
    const videos: Video[] = [], items: Item[] = [];
    for (const incoming of backup.videos) {
      const current = await tx.objectStore('videos').get(incoming.videoId);
      if (current && JSON.stringify(videoSchema.parse(current)) === JSON.stringify(incoming)) continue;
      if (current) conflicts.push('Video ' + (current.title || current.videoId) + ' (' + current.videoId + ')');
      videos.push(incoming);
    }
    for (const incoming of backup.items) {
      const current = await tx.objectStore('items').get([incoming.videoId,incoming.id]);
      if (current && JSON.stringify(itemSchema.parse(current)) === JSON.stringify(incoming)) continue;
      if (current) conflicts.push('Item ' + current.name + ' (' + current.videoId + '/' + current.id + ')');
      items.push(incoming);
    }
    const lists:Routine[]=[];
    for(const incoming of backup.lists??[]){
      const old=await tx.objectStore('lists').get(incoming.id);
      if(old && JSON.stringify(routineSchema.parse(old))===JSON.stringify(incoming))continue;
      if(old)conflicts.push('Practice list '+incoming.name);
      lists.push(incoming);
    }
    if (conflicts.length && !approve(conflicts)) return null;
    for(const list of lists)await tx.objectStore('lists').put(list);
    for (const video of videos) await tx.objectStore('videos').put(video);
    for (const item of items) await tx.objectStore('items').put(item);
    return { videos: videos.length, items: items.length,...(lists.length?{lists:lists.length}:{}) };
  });
}

export type Backup = z.infer<typeof backupSchema>;
export function validateBackup(raw: unknown): Backup {
  const result = backupSchema.safeParse(raw);
  if (!result.success) throw new Error(result.error.issues[0]?.message || 'Invalid LoopMe backup.');
  return result.data;
}

export async function importBackupFile(file: File, approve: (conflicts: string[]) => boolean) {
  if (file.size > 8 * 1024 * 1024) throw new Error('The backup exceeds the 8 MiB import limit.');
  return importBackup(JSON.parse(await file.text()), approve);
}
export type ShareChoice = 'local' | 'shared' | 'both';

function samePassage(a: Item, b: Item) {
  return (!b.score || JSON.stringify(a.score) === JSON.stringify(b.score)) && a.name === b.name && a.notes === b.notes && a.startMs === b.startMs &&
    a.endMs === b.endMs && JSON.stringify(a.tags ?? []) === JSON.stringify(b.tags ?? []);
}

async function planShare(tx: Tx, backup: Backup) {
  const videos: Video[] = [];
  const items: Item[] = [];
  const conflicts: { local: Item; shared: Item; copyId: string }[] = [];
  let saved = 0;
  const videoStore = tx.objectStore('videos');
  const itemStore = tx.objectStore('items');
  const key = (videoId: string, id: string) => JSON.stringify([videoId, id]);
  const reserved = new Set(backup.items.map(i => key(i.videoId, i.id)));
  for (const v of backup.videos) {
    if (!await videoStore.getKey(v.videoId)) videos.push(v);
  }
  for (const shared of backup.items) {
    const local = await itemStore.get([shared.videoId, shared.id]);
    if (!local) { items.push(shared); continue; }
    if (samePassage(local, shared)) { saved++; continue; }
    let copyId = shared.id + '~shared';
    for (;;) {
      const existing = await itemStore.get([shared.videoId, copyId]);
      if (!reserved.has(key(shared.videoId, copyId))) {
        if (!existing) {
          conflicts.push({ local, shared, copyId });
          reserved.add(key(shared.videoId, copyId));
          break;
        }
        if (samePassage(existing, shared)) { saved++; break; }
      }
      copyId += '~';
    }
  }
  return { videos, items, conflicts, saved };
}
export const previewShare = (backup: Backup) => transaction('readonly', tx => planShare(tx, backup));
export type SharePreview = Awaited<ReturnType<typeof previewShare>>;
export const mergeShare = (backup: Backup, review: SharePreview, choices: ShareChoice[]) =>
  transaction('readwrite', async tx => {
    const current = await planShare(tx, backup);
    if (JSON.stringify(current) !== JSON.stringify(review)) return { refreshed: current };
    for (const video of current.videos) await tx.objectStore('videos').add(video);
    const items = tx.objectStore('items');
    for (const item of current.items) await items.add(item);
    for (const [index, conflict] of current.conflicts.entries()) {
      if (choices[index] === 'shared') await items.put({ ...conflict.shared, score: conflict.shared.score ?? conflict.local.score, starred: !!conflict.local.starred });
      if (choices[index] === 'both') await items.add({ ...conflict.shared, id: conflict.copyId });
    }
    return {};
  });
