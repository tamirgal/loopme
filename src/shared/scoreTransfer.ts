import { z } from 'zod';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { noteSchema, noteOrder, type ScoreNote, type ScoreChange } from './score';
import type { PracticeLoop } from './practice';

const target = z.object({
  videoId: z.string().regex(/^[\w-]{11}$/), loopId: z.string().min(1),
  startMs: z.int().nonnegative(), endMs: z.int().positive(),
});
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const events = z.array(noteSchema).max(10000);
export const scoreContextSchema = target.extend({
  format: z.literal('LoopMeScoreContext'), version: z.literal(1), loopName: z.string(),
  events, scoreRevision: revision,
}).strict();
const fields = z.object(noteSchema.shape).omit({ id: true }).partial().strict();
const patch = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), event: noteSchema }).strict(),
  z.object({ action: z.literal('remove'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('edit'), id: z.uuid(), fields,
    unset: z.array(z.enum(['bar','keySignature','cue','grace','string','fret','step','accidental'])).optional() }).strict(),
]);
const updateBase = target.extend({
  format: z.literal('LoopMeScoreUpdate'), version: z.literal(1),
  expectedRevision: revision, resultRevision: revision.optional(),
});
export const scoreUpdateSchema = z.discriminatedUnion('operation', [
  updateBase.extend({ operation: z.literal('replace'), events }).strict(),
  updateBase.extend({ operation: z.literal('patch'), resultRevision: revision, changes: z.array(patch).max(10000) }).strict(),
]);
export type ScoreUpdate = z.infer<typeof scoreUpdateSchema>;
export type ScoreTarget = Pick<PracticeLoop, 'id' | 'name' | 'startMs' | 'endMs' | 'score'>;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort().filter(key => record[key] !== undefined);
    return Object.fromEntries(keys.map(key => [key, canonical(record[key])]));
  }
  return value;
}
export function scoreRevision(score: ScoreNote[]) {
  const ordered = [...score].sort((a, b) => {
    const timeAndPitch = a.at - b.at || (a.midi ?? -1) - (b.midi ?? -1);
    return timeAndPitch || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  const json = JSON.stringify(canonical(ordered));
  return bytesToHex(sha256(new TextEncoder().encode(json)));
}
export function scoreContext(videoId: string, loop: ScoreTarget) {
  if (loop.endMs === null) throw new Error('Select a saved loop.');
  const score = loop.score ?? [];
  return scoreContextSchema.parse({ format: 'LoopMeScoreContext', version: 1, videoId, loopId: loop.id, loopName: loop.name,
    startMs: loop.startMs, endMs: loop.endMs, events: score, scoreRevision: scoreRevision(score) });
}
export function prepareScoreUpdate(videoId: string, loop: ScoreTarget, raw: unknown) {
  const update = scoreUpdateSchema.parse(raw);
  if (videoId !== update.videoId || loop.id !== update.loopId) throw new Error('This update targets a different saved loop.');
  if (loop.startMs !== update.startMs || loop.endMs !== update.endMs) throw new Error('The loop range has changed.');
  const before = (loop.score ?? []).map(event => noteSchema.parse(event));
  const current = scoreRevision(before);
  if (current !== update.expectedRevision) {
    const alreadyApplied = current === update.resultRevision ||
      (update.operation === 'replace' && current === scoreRevision(update.events));
    if (alreadyApplied) return { score: before, changes: [] as ScoreChange[] };
    throw new Error('The score has changed. Export a fresh context and prepare the update again.');
  }
  const records = new Map(before.map(n => [n.id, n]));
  const touched = new Set<string>();
  if (update.operation === 'replace') {
    records.clear();
    for (const event of update.events) {
      if (records.has(event.id)) throw new Error('Duplicate event ID.');
      records.set(event.id, event);
    }
  } else for (const change of update.changes) {
    const id = change.action === 'add' ? change.event.id : change.id;
    if (touched.has(id)) throw new Error('Multiple changes for one event.');
    touched.add(id);
    const previous = records.get(id);
    if (change.action === 'add') {
      if (previous) throw new Error('Event already exists.');
      records.set(id, change.event);
    } else {
      if (!previous) throw new Error('Event does not exist.');
      if (change.action === 'remove') records.delete(id);
      else {
        const next = { ...previous, ...change.fields };
        for (const key of change.unset ?? []) delete next[key];
        records.set(id, noteSchema.parse(next));
      }
    }
  }
  const score = [...records.values()].sort(noteOrder);
  const occupied = new Set<string>();
  for (const n of score) {
    if (n.at < update.startMs || n.at > update.endMs || (!n.bar && n.at === update.endMs) || (n.release !== null && n.release > update.endMs))
      throw new Error('An event falls outside the loop range.');
    const key = n.midi !== null ? 'note/' + n.at + '/' + n.midi
      : n.bar ? 'bar/' + n.at
      : n.cue ? n.cue.kind + '/' + n.at
      : n.keySignature ? 'key' : null;
    if (key && occupied.has(key)) throw new Error('Duplicate score event.');
    if (key) occupied.add(key);
  }
  const result = scoreRevision(score);
  if (update.resultRevision && result !== update.resultRevision) throw new Error('The result revision does not match the update.');
  const original = new Map(before.map(n => [n.id, n]));
  const changes: ScoreChange[] = [];
  for (const id of new Set([...original.keys(), ...records.keys()])) {
    const expected = original.get(id) ?? null;
    const change = records.get(id) ?? null;
    if (JSON.stringify(canonical(expected)) !== JSON.stringify(canonical(change))) changes.push({ id, expected, change });
  }
  return { score, changes };
}
