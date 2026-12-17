import { noteSchema, noteOrder, type ScoreNote } from '../../../shared/score';
import { z } from 'zod';
import { speedSchema, ruleSchema, routineItemSchema, routineSchema, type Routine } from '../routineSchema';
import type { Backup } from '../api';
import { MIN_LOOP_MS, newPracticeVideo } from '../../../shared/practice';
import { normalizeTag, MAX_TAGS } from '../../../shared/practiceLibrary';

export const listEntity = (id: string) => '@list:' + id;
export const isListEntity = (id: string) => id.startsWith('@list:');
type Field =
  | 'listSpeed'
  | 'scoreNote'
  | 'starred'
  | 'loopSkip'
  | 'loopSpeed'
  | 'listName'
  | 'listRule'
  | 'listItems'
  | 'listEntry'
  | 'present'
  | 'title'
  | 'channel'
  | 'artist'
  | 'youtubeDate'
  | 'durationMs'
  | 'lastOpenedAt'
  | 'createdAt'
  | 'name'
  | 'notes'
  | 'timing'
  | 'tag';
type Path = [string, string | null, Field, string?];
export type Value = boolean | string | number | [number, number | null];
export type Projection = Map<string, Value>;
type Candidates = Record<string, Value>;
export type Registers = Record<string, Candidates>;
const ms = z.number().int().nonnegative().safe();
const uuid = z.uuid();
const pathSchema = z.tuple(
  [
    z.string().refine((key) => /^[\w-]{11}$/.test(key) || (isListEntity(key) && key.length > 6)),
    z.string().min(1).nullable(),
    z.enum([
      'listSpeed',
      'scoreNote',
      'starred',
      'loopSkip',
      'loopSpeed',
      'listEntry',
      'listName',
      'listRule',
      'listItems',
      'present',
      'title',
      'channel',
      'artist',
      'youtubeDate',
      'durationMs',
      'lastOpenedAt',
      'createdAt',
      'name',
      'notes',
      'timing',
      'tag',
    ]),
  ],
  z.string(),
);
const writeSchema = z
  .object({
    key: z.string(),
    value: z.union([z.boolean(), z.string(), ms, z.tuple([ms, ms.nullable()])]),
    replaces: z.array(uuid),
  })
  .strict();
const batchSchema = z
  .object({
    format: z.literal('LoopMe Drive'),
    version: z.literal(1),
    id: uuid,
    writes: z.array(writeSchema).min(1).max(200000),
  })
  .strict();
export type Batch = z.infer<typeof batchSchema>;
export const MAX_BYTES = 4 * 1024 * 1024;
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const pathOf = (key: string): Path => JSON.parse(key);
const keyOf = (v: string, i: string | null, f: Field, t?: string) =>
  JSON.stringify(t === undefined ? [v, i, f] : [v, i, f, t]);
export function editFileKind(key: string) {
  const [entity, , field] = pathOf(key);
  if (field === 'listSpeed' || field === 'loopSpeed') return 'speed-edits';
  if (field === 'scoreNote') return 'score-edits';
  if (field === 'starred') return 'star-edits';
  if (field === 'loopSkip') return 'skip-edits';
  if (field === 'lastOpenedAt') return 'activity-edits';
  return isListEntity(entity) ? 'list-edits' : 'edits';
}
export function validateBatch(raw: unknown): Batch {
  const b = batchSchema.parse(raw),
    keys = new Set<string>();
  for (const w of b.writes) {
    const p = pathSchema.parse(JSON.parse(w.key));
    const [, item, field, tag] = p,
      value = w.value;
    const itemFields = ['present', 'createdAt', 'tag', 'name', 'notes', 'timing', 'starred', 'scoreNote'];
    const videoFields = ['youtubeDate', 'lastOpenedAt', 'present', 'createdAt', 'tag', 'title', 'channel', 'artist', 'durationMs'];
    let valid =
      (isListEntity(p[0])
        ? item === null &&
          ['present', 'loopSkip', 'loopSpeed', 'listSpeed', 'listName', 'listRule', 'listItems', 'listEntry'].includes(field)
        : (item === null ? videoFields : itemFields).includes(field)) &&
      p.length === (field === 'scoreNote' || field === 'tag' || field === 'loopSkip' || field === 'loopSpeed' || field === 'listEntry' ? 4 : 3);
    if (field === 'loopSkip') valid &&= !!tag && typeof value === 'boolean';
    else if (field === 'listSpeed' || field === 'loopSpeed')
      valid &&= (field !== 'loopSpeed' || !!tag) && (value === false || (typeof value === 'number' && speedSchema.safeParse(value / 100).success));
    else if (field === 'listRule')
      valid &&= typeof value === 'string' && ruleSchema.safeParse(JSON.parse(value)).success;
    else if (field === 'listItems')
      valid &&=
        typeof value === 'string' &&
        z
          .array(z.string().min(1))
          .refine((keys) => new Set(keys).size === keys.length)
          .safeParse(JSON.parse(value)).success;
    else if (field === 'listEntry')
      valid &&=
        !!tag &&
        (value === false ||
          (typeof value === 'string' && routineItemSchema.parse(JSON.parse(value)).key === tag));
    else if (field === 'scoreNote')
      valid &&= uuid.safeParse(tag).success && (value === false || (typeof value === 'string' && noteSchema.parse(JSON.parse(value)).id === tag));
    else if (field === 'listName')
      valid &&= typeof value === 'string' && value.length > 0 && value.length <= 80;
    else if (field === 'tag')
      valid &&= !!tag && normalizeTag(tag) === tag && typeof value === 'boolean';
    else if (field === 'present' || field === 'starred') valid &&= typeof value === 'boolean';
    else if (field === 'timing')
      valid &&= Array.isArray(value) && (value[1] === null || value[1] - value[0] >= MIN_LOOP_MS);
    else if (field === 'youtubeDate') valid &&= value === false || z.iso.date().safeParse(value).success;
    else if (field === 'durationMs') valid &&= typeof value === 'number';
    else if (field === 'createdAt' || field === 'lastOpenedAt')
      valid &&= typeof value === 'string' && Number.isFinite(Date.parse(value));
    else valid &&= typeof value === 'string';
    if (!valid || keys.has(w.key) || JSON.stringify(p) !== w.key || w.replaces.includes(b.id))
      throw new Error('Invalid Drive edit.');
    keys.add(w.key);
  }
  return b;
}

export function project(b: Backup): Projection {
  const fields: Projection = new Map();
  for (const row of [...b.videos, ...b.items]) {
    const item = 'id' in row ? row.id : null;
    const put = (f: Field, value: Value, tag?: string) =>
      fields.set(keyOf(row.videoId, item, f, tag), value);
    put('present', true);
    put('createdAt', row.createdAt);
    for (const t of row.tags ?? []) put('tag', true, t);
    if ('id' in row) {
      for (const note of row.score ?? []) put('scoreNote', JSON.stringify(noteSchema.parse(note)), note.id);
      if (row.starred) put('starred', true);
      put('name', row.name);
      put('notes', row.notes);
      put('timing', [row.startMs, row.endMs]);
    } else {
      if (Date.parse(row.lastOpenedAt) > Date.parse(row.createdAt)) put('lastOpenedAt', row.lastOpenedAt);
      put('title', row.title);
      put('channel', row.channel);
      put('durationMs', row.durationMs);
      put('artist', row.artist ?? '');
      if (row.youtubeDate) put('youtubeDate', row.youtubeDate);
    }
  }
  for (const list of b.lists ?? []) {
    const entity = listEntity(list.id);
    fields.set(keyOf(entity, null, 'present'), true);
    if (list.speed !== undefined) fields.set(keyOf(entity, null, 'listSpeed'), list.speed * 100);
    for (const { speed, skipped, ...item } of list.items) {
      if (skipped) fields.set(keyOf(entity, null, 'loopSkip', item.key), true);
      if (speed !== undefined) fields.set(keyOf(entity, null, 'loopSpeed', item.key), speed * 100);
      fields.set(
        keyOf(entity, null, 'listEntry', item.key),
        JSON.stringify(routineItemSchema.parse(item)),
      );
    }
    fields.set(keyOf(entity, null, 'listName'), list.name);
    fields.set(keyOf(entity, null, 'listRule'), JSON.stringify(ruleSchema.parse(list.rule)));
    fields.set(
      keyOf(entity, null, 'listItems'),
      JSON.stringify(list.items.map((item) => item.key)),
    );
  }
  return fields;
}

export function makeBatch(
  before: Projection,
  after: Projection,
  registers: Registers,
): Batch | null {
  const changes: Projection = new Map();
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const value = after.get(key);
    if (same(value, before.get(key))) continue;
    const [video, item, field] = pathOf(key);
    const present = keyOf(video, item, 'present');
    if (value === undefined && field !== 'present' && field !== 'tag' && field !== 'listEntry' && field !== 'listSpeed' && field !== 'loopSpeed' && field !== 'loopSkip' && field !== 'starred' && field !== 'youtubeDate' && field !== 'scoreNote')
      continue;
    if (field === 'lastOpenedAt') {
      // A visit neither restores a deleted video nor supersedes a newer visit.
      if (typeof value === 'string' && !Object.values(registers[key] ?? {}).some(
        stamp => Date.parse(String(stamp)) >= Date.parse(value)
      )) changes.set(key, value);
      continue;
    }
    changes.set(key, value ?? false);
    // Touch existence so a concurrent delete and child edit remain reviewable.
    if (after.has(present)) changes.set(present, true);
    const parent = keyOf(video, null, 'present');
    if (after.has(parent)) changes.set(parent, true);
  }
  if (!changes.size) return null;
  return {
    format: 'LoopMe Drive',
    version: 1,
    id: crypto.randomUUID(),
    writes: [...changes].map(([key, value]) => ({
      key,
      value,
      replaces: Object.keys(registers[key] ?? {}).filter(
        (id) => !(pathOf(key)[2] === 'present' && value === true && registers[key][id] === false),
      ),
    })),
  };
}

// Apply a causally ordered batch once. Independent writers add candidates without erasing one another.
export function applyBatch(registers: Registers, batch: Batch) {
  for (const { key, value, replaces } of batch.writes) {
    const candidates = (registers[key] ??= {});
    for (const id of replaces) delete candidates[id];
    candidates[batch.id] = value;
  }
}

export interface Conflict {
  descriptions?: string[];
  displayed?: Value;
  excessTags?: boolean;
  key: string;
  label: string;
  values: Value[];
  versions: string[];
}
export function renderLibrary(registers: Registers, local: Backup, preferred: Projection) {
  const chosen: Projection = new Map(),
    conflicts: Conflict[] = [];
  for (const [key, candidates] of Object.entries(registers)) {
    const versions = Object.keys(candidates).sort();
    let values = versions
      .map((id) => candidates[id])
      .filter((v, i, all) => all.findIndex((other) => same(v, other)) === i);
    const [video, item, field] = pathOf(key);
    if (['title', 'channel', 'durationMs'].includes(field) && values.some(Boolean))
      values = values.filter(Boolean);
    const preference = preferred.get(key);
    let value = values.find((v) => same(v, preference));
    if (value === undefined && field === 'listItems' && typeof preference === 'string') {
      // A device displays the selected order plus independent additions. Match this
      // materialized order on subsequent renders so a review remains stable.
      const keys = new Set<string>(JSON.parse(preference));
      value = values.find((candidate) => {
        const order = new Set<string>(
          (JSON.parse(String(candidate)) as string[]).filter((k) => keys.has(k)),
        );
        for (const k of [...keys].sort()) order.add(k);
        return JSON.stringify([...order]) === preference;
      });
    }
    value ??= values[0];
    if (field === 'createdAt')
      value = [...values].sort((a, b) => Date.parse(String(a)) - Date.parse(String(b)))[0];
    else if (field === 'lastOpenedAt')
      value = [...values].sort((a, b) => Date.parse(String(b)) - Date.parse(String(a)))[0];
    else if (values.length > 1) {
      if (field === 'present') value = true; // keep the affected subtree available for review
      conflicts.push({
        key,
        displayed: value,
        label: [video, item, field].filter(Boolean).join(' · '),
        values,
        versions,
      });
    }
    chosen.set(key, value);
  }
  const lists: Routine[] = [];
  const videos: Backup['videos'] = [],
    items: Backup['items'] = [];
  const oldVideos = new Map(local.videos.map((v) => [v.videoId, v]));
  const oldItems = new Map(local.items.map((i) => [JSON.stringify([i.videoId, i.id]), i]));
  const listEntries = new Map<string, Map<string, Routine['items'][number]>>();
  const scores = new Map<string, ScoreNote[]>();
  const tags = new Map<string, string[]>();
  for (const [key, value] of chosen) {
    const [v, i, field, t] = pathOf(key);
    if (field === 'listEntry' && typeof value === 'string' && t) {
      const entries = listEntries.get(v) ?? new Map();
      const item = routineItemSchema.parse(JSON.parse(value));
      if (chosen.get(keyOf(v, null, 'loopSkip', t))) item.skipped = true;
      const speed = chosen.get(keyOf(v, null, 'loopSpeed', t));
      if (typeof speed === 'number') item.speed = speed / 100;
      entries.set(t, item);
      listEntries.set(v, entries);
    }
    if (field === 'scoreNote' && typeof value === 'string') {
      const entity = JSON.stringify([v, i]);
      const notes = scores.get(entity) ?? [];
      notes.push(noteSchema.parse(JSON.parse(value)));
      scores.set(entity, notes);
    }
    if (field === 'tag' && value && t) {
      const entity = JSON.stringify([v, i]),
        list = tags.get(entity) ?? [];
      list.push(t);
      tags.set(entity, list);
    }
  }
  for (const [key, present] of chosen) {
    const [videoId, id, field] = pathOf(key);
    if (field !== 'present' || !present || !chosen.get(keyOf(videoId, null, 'present'))) continue;
    const get = (f: Field) => chosen.get(keyOf(videoId, id, f));
    if (isListEntity(videoId)) {
      const entries = listEntries.get(videoId) ?? new Map<string, Routine['items'][number]>();
      // Concurrent appends remain present whichever order the user selects.
      const order = new Set<string>(JSON.parse(String(get('listItems'))));
      for (const key of [...entries.keys()].sort()) order.add(key);
      lists.push(
        routineSchema.parse({
          id: videoId.slice(6),
          name: get('listName'),
          ...(get('listSpeed') ? { speed: Number(get('listSpeed')) / 100 } : {}),
          rule: JSON.parse(String(get('listRule'))),
          items: [...order].flatMap((key) => entries.get(key) ?? []),
        }),
      );
      continue;
    }
    const createdAt = get('createdAt') as string;
    if (!createdAt) throw new Error('The Drive library is missing a creation date.');
    let list = tags.get(JSON.stringify([videoId, id]))?.sort();
    if (list && list.length > MAX_TAGS) {
      const versions = list
        .flatMap((tag) => Object.keys(registers[keyOf(videoId, id, 'tag', tag)]))
        .sort();
      conflicts.push({ key, excessTags: true, label: '', values: list, versions });
      list = list.slice(0, MAX_TAGS);
    }
    if (id === null) {
      const old = oldVideos.get(videoId);
      const { loops: _, ...defaults } = newPracticeVideo(videoId, createdAt);
      // Independently adding the same video counts as a first visit on each device.
      const visits = Object.values(registers[keyOf(videoId, null, 'createdAt')]);
      const lastOpenedAt = visits.reduce<string>((latest, visit) =>
        Date.parse(String(visit)) > Date.parse(latest) ? String(visit) : latest,
        String(get('lastOpenedAt') ?? createdAt));
      const youtubeDate = get('youtubeDate');
      videos.push({
        ...defaults,
        ...old,
        videoId,
        createdAt,
        lastOpenedAt,
        title: get('title') as string,
        channel: get('channel') as string,
        durationMs: get('durationMs') as number,
        youtubeDate: typeof youtubeDate === 'string' ? youtubeDate : undefined,
        artist: (get('artist') as string) || undefined,
        tags: list,
        tagsRev: same([...(old?.tags ?? [])].sort(), list ?? [])
          ? old?.tagsRev
          : Math.max(Date.now(), (old?.tagsRev ?? 0) + 1),
      });
    } else {
      const timing = get('timing') as [number, number | null];
      items.push({
        videoId,
        id,
        createdAt,
        updatedAt: oldItems.get(JSON.stringify([videoId, id]))?.updatedAt ?? createdAt,
        startMs: timing[0],
        endMs: timing[1],
        score: scores.get(JSON.stringify([videoId, id]))?.sort(noteOrder),
        starred: get('starred') === true,
        name: get('name') as string,
        notes: get('notes') as string,
        tags: list,
      });
    }
  }
  const active = new Set(items.map((i) => JSON.stringify([i.videoId, i.id])));
  for (const v of videos)
    if (v.lastLoopId && !active.has(JSON.stringify([v.videoId, v.lastLoopId]))) v.lastLoopId = null;
  for (const c of conflicts) {
    const [v, i, field] = pathOf(c.key);
    if (isListEntity(v)) {
      if (field === 'listItems')
        c.descriptions = c.values.map(
          (raw) =>
            (JSON.parse(String(raw)) as string[])
              .map((key, i) => i + 1 + '. ' + (listEntries.get(v)?.get(key)?.name ?? key))
              .join('\n') || '(empty list)',
        );
      c.label =
        'Practice list · ' +
        (chosen.get(keyOf(v, null, 'listName')) || v.slice(6)) +
        ' · ' +
        ({
          listSpeed: 'list speed',
          loopSkip: 'skip ' + (listEntries.get(v)?.get(pathOf(c.key)[3] ?? '')?.name ?? 'loop'),
          loopSpeed: 'speed for ' + (listEntries.get(v)?.get(pathOf(c.key)[3] ?? '')?.name ?? 'loop'),
          listName: 'name',
          listRule: 'advance rule',
          listItems: 'passage order',
          listEntry: 'passage ' + (listEntries.get(v)?.get(pathOf(c.key)[3] ?? '')?.name ?? ''),
          present: 'deletion',
        }[field as string] ?? field);
      continue;
    }
    const video = chosen.get(keyOf(v, null, 'title')) || v;
    const name = i === null ? video : video + ' · ' + (chosen.get(keyOf(v, i, 'name')) || i);
    c.label =
      name +
      ' · ' +
      (c.excessTags
        ? 'Too many tags. Choose one to remove.'
        : field === 'present'
          ? 'deletion'
          : field === 'youtubeDate' ? 'YouTube publish date' : field);
  }
  return {
    backup: {
      format: 'LoopMe',
      version: lists.length ? 2 : 1,
      videos,
      items,
      ...(lists.length ? { lists } : {}),
    } as Backup,
    conflicts: conflicts.filter((c) => {
      const [v, i] = pathOf(c.key);
      return chosen.get(keyOf(v, null, 'present')) && chosen.get(keyOf(v, i, 'present'));
    }),
  };
}
