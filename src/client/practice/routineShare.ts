import { decode, encode } from '@msgpack/msgpack';
import { z } from 'zod';
import type { LibraryEntry } from '../../shared/practiceLibrary';
import { changeList, type Routine } from './routines';
import { decodeShareBytes, encodeShareBytes } from './shareLink';

import { ruleSchema as rule, speedSchema } from './routineSchema';
const passage = z.object({
  name: z.string().min(1), videoId: z.string().regex(/^[\w-]{11}$/), videoTitle: z.string(),
  startMs: z.int().nonnegative(), endMs: z.int().positive(), skipped: z.literal(true).optional(), rule: rule.optional(), speed: speedSchema.optional(),
}).refine(p => p.endMs > p.startMs);
const snapshot = z.object({ name: z.string().trim().min(1).max(80), speed: speedSchema.optional(), rule, passages: z.array(passage).min(1) });
const prefix = '#/assignment/';
const sizeMessage = 'This list is too long for a link. Split it into shorter practice lists.';

export async function routineLink(list: Routine, entries: Map<string, LibraryEntry>) {
  const passages = list.items.map(item => {
    const loop = entries.get(item.key);
    if (!loop || loop.endMs === null) throw new Error('Remove unavailable loops before sharing this list.');
    const { videoId, videoTitle, name, startMs, endMs } = loop;
    return { videoId, videoTitle, name, startMs, endMs, skipped: item.skipped, speed: item.speed, rule: item.rule };
  });
  const data = snapshot.parse({ name: list.name, speed: list.speed, rule: list.rule, passages });
  const { deflated, payload } = await encodeShareBytes(encode(data, { ignoreUndefined: true }), sizeMessage);
  const url = new URL(import.meta.env.BASE_URL, document.baseURI);
  url.hash = prefix + (deflated ? 'z1' : 's1') + payload;
  if (url.href.length > 8000) throw new Error(sizeMessage);
  return url.href;
}

export async function readRoutineLink(route: string): Promise<Routine> {
  const match = /^#\/assignment\/([zs])1([\w-]+)$/.exec(route);
  if (!match || route.length > 8000) throw new Error('Invalid practice list link');
  const bytes = await decodeShareBytes(match[2], match[1] === 'z');
  const data = snapshot.parse(decode(bytes, { maxMapLength: 8, maxArrayLength: 65536, maxStrLength: 262144 }));
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  const id = 'shared-' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  return { id, name: data.name, speed: data.speed, rule: data.rule, items: data.passages.map((p, i) => ({
    key: id + ':' + i, name: p.name, skipped: p.skipped, speed: p.speed, rule: p.rule,
    source: { videoId: p.videoId, videoTitle: p.videoTitle, startMs: p.startMs, endMs: p.endMs },
  })) };
}

export function snapshotEntries(list?: Routine): LibraryEntry[] {
  return list?.items.flatMap(item => item.source ? [{
    ...item.source, key: item.key, loopId: item.key, name: item.name, kind: 'loop' as const,
    channel: '', artist: '', notes: '', tags: [], ownTags: [], videoTags: [],
  }] : []) ?? [];
}

export async function saveSharedRoutine(list: Routine) {
  await changeList(list.id, () => {}, list);
}
