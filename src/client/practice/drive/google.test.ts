import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, expect, it, vi } from 'vitest';
import { namespace } from '../../../shared/deployment';
import { digestText } from './checkpoint';
import { GoogleDrive } from './google';
import { checksumOf } from './packs';

afterEach(() => vi.unstubAllGlobals());

it('requires the original Drive size and checksum before staging a downloaded file', async () => {
  vi.stubGlobal('Blob', NodeBlob);
  const drive = new GoogleDrive('synthetic', new AbortController().signal);
  const batch = { format: 'LoopMe Drive', version: 1, id: crypto.randomUUID(), writes: [
    { key: JSON.stringify(['aaaaaaaaaaa', null, 'title']), value: 'Phrase', replaces: [] },
  ] };
  const text = JSON.stringify(batch);
  const bytes = new TextEncoder().encode(text);
  const file = { id: 'change', size: bytes.length, checksum: checksumOf(bytes) };
  vi.stubGlobal('fetch', async () => new Response(text));
  expect(await drive.readVerified(file)).toEqual(batch);
  await expect(drive.readVerified({ ...file, checksum: '0'.repeat(32) })).rejects.toThrow('changed');
  await expect(drive.readVerified({ ...file, size: file.size + 1 })).rejects.toThrow('changed');
});

it('conditionally replaces a rolling snapshot and rejects a concurrent stale publication', async () => {
  const marker = await digestText(location.origin + namespace);
  let revision = '"one"';
  const props = { loopme: marker, kind: 'checkpoint', rolling: 'v1', digest: 'old', count: '16' };
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method !== 'PATCH') return Response.json({ ownedByMe: true, appProperties: props },
      { headers: { etag: revision } });
    if (new Headers(init.headers).get('if-match') !== revision) return Response.json({}, { status: 412 });
    expect(init.body).toContain('"digest":"new"');
    expect(init.body).toContain('snapshot contents');
    expect(init.body).not.toContain('"parents"');
    revision = '"two"';
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetch);
  const put = new GoogleDrive('synthetic', new AbortController().signal).checkpoints.replaceCheckpoint!;
  const slot = { id: 'slot', size: 200, digest: 'old', count: 16, rolling: true };
  const write = () => put(slot, 'snapshot contents', 'new', 48);
  const outcomes = await Promise.allSettled([write(), write()]);
  expect(outcomes.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/slot?uploadType=multipart'))).toHaveLength(2);
  props.rolling = '';
  await expect(write()).rejects.toThrow('Checkpoint changed');
});

it('creates a fresh checkpoint when Drive omits a strong revision', async () => {
  const methods: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    methods.push(init.method ?? 'GET');
    if (url.includes('generateIds')) return Response.json({ ids: ['fresh'] });
    if (url.includes('/files?')) {
      if (init.method === 'POST') {
        expect(init.body).toContain('"id":"fresh"');
        return Response.json({});
      }
      return Response.json({ files: [{ id: 'folder' }] });
    }
    return Response.json({});
  });
  const put = new GoogleDrive('synthetic', new AbortController().signal).checkpoints.replaceCheckpoint!;
  expect(await put({ id: 'slot', size: 32, digest: 'old', count: 8 }, 'new snapshot', 'new', 40)).toBe('fresh');
  expect(methods).toEqual(['GET', 'GET', 'GET', 'POST']);
});
