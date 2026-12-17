import { encode, decode } from '@msgpack/msgpack';
import { validateBackup, type Backup } from './api';

declare const __VIDEO_PREVIEW_PAGES__: string[];

const linkLimit = 8000;
const byteLimit = 256 * 1024;
const tooLarge = 'This link is too large. Select fewer passages or use Export file.';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function packId(id: string) {
  return uuid.test(id) ? Uint8Array.from(id.replaceAll('-', '').match(/../g)!, pair => parseInt(pair, 16)) : id;
}
function unpackId(id: unknown) {
  if (!(id instanceof Uint8Array)) return id;
  if (id.length !== 16) throw new Error('Invalid identifier');
  const hex = Array.from(id, n => n.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}
// Preserve non-canonical ISO dates from older JSON imports verbatim.
function relative(date: string, base: number) {
  const ms = Date.parse(date);
  return new Date(ms).toISOString() === date ? ms - base || undefined : date;
}
function dateAt(value: unknown, base: number) {
  if (typeof value === 'string') return value;
  if (value !== undefined && !Number.isSafeInteger(value)) throw new Error('Invalid date offset');
  return new Date(base + Number(value ?? 0)).toISOString();
}
type Fields = Record<string, unknown>;
function tuple(required: unknown[], optional: Fields) {
  return Object.values(optional).some(v => v !== undefined) ? [...required, optional] : required;
}
export function packLibrary(backup: Backup) {
  const epoch = Date.parse(backup.videos[0]?.createdAt ?? '1970-01-01T00:00:00Z');
  const groups = new Map<string, Backup['items']>();
  for (const item of backup.items) {
    if (!groups.has(item.videoId)) groups.set(item.videoId, []);
    groups.get(item.videoId)!.push(item);
  }
  const videos = backup.videos.map(v => {
    const items = groups.get(v.videoId) ?? [];
    const records = items.map(i => tuple([packId(i.id), i.startMs, i.endMs === null ? null : i.endMs - i.startMs, i.name], {
      q: i.score?.length ? i.score : undefined, n: i.notes || undefined, t: i.tags, c: relative(i.createdAt, epoch), u: relative(i.updatedAt, Date.parse(i.createdAt)),
    }));
    const selected = items.findIndex(i => i.id === v.lastLoopId);
    const range = v.range;
    return tuple([v.videoId, records], {
      t: v.title || undefined, h: v.channel || undefined, a: v.artist, g: v.tags, r: v.tagsRev,
      d: v.durationMs || undefined, p: v.lastPositionMs || undefined, s: v.speed === 1 ? undefined : v.speed,
      w: range.startMs !== null || range.endMs !== null || range.enabled ? [range.startMs, range.endMs, +range.enabled] : undefined,
      i: selected >= 0 ? selected : v.lastLoopId ?? undefined, c: relative(v.createdAt, epoch),
      u: relative(v.updatedAt, Date.parse(v.createdAt)), o: relative(v.lastOpenedAt, Date.parse(v.createdAt)),
    });
  });
  return encode([epoch, ...videos], { ignoreUndefined: true });
}

function fields(raw: unknown): Fields {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Object.getPrototypeOf(raw) !== Object.prototype) throw new Error('Invalid fields');
  return raw as Fields;
}
export function unpackLibrary(bytes: Uint8Array) {
  const raw = decode(bytes, { maxArrayLength: byteLimit, maxMapLength: 24, maxStrLength: byteLimit, maxBinLength: 16 });
  if (!Array.isArray(raw) || !Number.isSafeInteger(raw[0])) throw new Error('Invalid library');
  const [epoch, ...rows] = raw;
  const items: unknown[] = [];
  const videos = rows.map(row => {
    if (!Array.isArray(row) || !Array.isArray(row[1])) throw new Error('Invalid video');
    const [videoId, records, options] = row;
    const v = fields(options);
    const ids = records.map((record: unknown) => {
      if (!Array.isArray(record)) throw new Error('Invalid passage');
      const [packedId, startMs, duration, name, options] = record;
      const i = fields(options);
      const id = unpackId(packedId);
      const createdAt = dateAt(i.c, epoch);
      items.push({ videoId, id, startMs, endMs: duration === null ? null : startMs + duration, name,
        score: i.q, notes: i.n ?? '', tags: i.t, createdAt, updatedAt: dateAt(i.u, Date.parse(createdAt)) });
      return id;
    });
    const createdAt = dateAt(v.c, epoch);
    const range = v.w ?? [null, null, 0];
    if (!Array.isArray(range) || range.length !== 3 || ![0,1].includes(range[2])) throw new Error('Invalid range');
    return { videoId, title: v.t ?? '', channel: v.h ?? '', artist: v.a, tags: v.g, tagsRev: v.r,
      durationMs: v.d ?? 0, lastPositionMs: v.p ?? 0, speed: v.s ?? 1,
      range: { startMs: range[0], endMs: range[1], enabled: !!range[2] },
      lastLoopId: typeof v.i === 'number' ? ids[v.i] : v.i ?? null, createdAt,
      updatedAt: dateAt(v.u, Date.parse(createdAt)), lastOpenedAt: dateAt(v.o, Date.parse(createdAt)) };
  });
  return validateBackup({ format: 'LoopMe', version: 1, videos, items });
}

export async function encodeShareBytes(packed: Uint8Array, sizeMessage = tooLarge) {
  if (packed.length > byteLimit) throw new Error(sizeMessage);
  const compressed = new Uint8Array(await new Response(new Blob([new Uint8Array(packed)]).stream()
    .pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  const deflated = compressed.length < packed.length;
  const bytes = deflated ? compressed : packed;
  if (bytes.length > linkLimit) throw new Error(sizeMessage);
  const payload = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return { deflated, payload };
}

export async function libraryLink(backup: Backup, scope: 'library' | 'video' = 'library') {
  const { deflated, payload } = await encodeShareBytes(packLibrary(backup));
  const base = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
    ? 'https://tamirgal.github.io/loopme/' : new URL('.', document.baseURI).href;
  // Version 1 had no scope. Single-video v1 links open the player; v2 explicitly shares a library.
  const page = backup.videos[0]?.videoId + '.html';
  const path = scope === 'video' && backup.videos.length === 1 && __VIDEO_PREVIEW_PAGES__.includes(page) ? 'v/' + page : '';
  const url = base + path + (deflated ? '#z' : '#s') + (scope === 'video' ? '1' : '2') + payload;
  if (url.length > linkLimit) throw new Error(tooLarge);
  return url;
}

export async function readLibraryLink(route: string) {
  if (route.length > linkLimit || !/^#[sz][12][A-Za-z0-9_-]+$/.test(route)) throw new Error('Invalid link');
  return unpackLibrary(await decodeShareBytes(route.slice(3), route.startsWith('#z')));
}

export async function decodeShareBytes(payload: string, deflated: boolean) {
  if (payload.length > linkLimit) throw new Error('Invalid link');
  const bytes = Uint8Array.from(atob(payload.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  if (!deflated) return bytes;
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > byteLimit) { await reader.cancel(); throw new Error(tooLarge); }
    chunks.push(new Uint8Array(value));
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}
