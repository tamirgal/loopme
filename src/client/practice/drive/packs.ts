// Optional immutable bundles. The original Drive files remain the source of truth.
import { md5 } from '@noble/hashes/legacy.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { digestText } from './checkpoint';
import { MAX_BYTES, validateBatch, type Batch } from './model';
import type { RemoteFile } from './engine';

export interface PackFile {
  id: string;
  digest: string;
  count: number; // number of history files at publication
  size: number;
}
export interface PackStorage {
  list(): Promise<PackFile[]>;
  read(id: string): Promise<string>;
  write(id: string, text: string, digest: string, count: number): Promise<void>;
}
export function checksumOf(bytes: Uint8Array) {
  return bytesToHex(md5(bytes));
}
const packSchema = z.object({
  format: z.literal('LoopMe change pack'), version: z.literal(1), account: z.string(),
  files: z.array(z.tuple([z.string(), z.string()])).min(1).max(32),
}).strict();
export function encodePack(account: string, entries: { file: RemoteFile; batch: Batch }[]) {
  const files = [];
  for (const { file, batch } of entries) {
    const raw = JSON.stringify(batch);
    // Original writers may have used different whitespace or field order.
    if (checksumOf(new TextEncoder().encode(raw)) !== file.checksum) return;
    files.push([file.id, raw]);
  }
  const text = JSON.stringify({ format: 'LoopMe change pack', version: 1, account, files });
  if (new Blob([text]).size <= MAX_BYTES) return text;
}
export async function decodePack(text: string, digest: string, account: string, inventory: Map<string, RemoteFile>) {
  if (new Blob([text]).size > MAX_BYTES || await digestText(text) !== digest)
    throw new Error('Change pack integrity check failed.');
  const pack = packSchema.parse(JSON.parse(text));
  if (pack.account !== account) throw new Error('Incorrect change pack account.');
  const entries = new Map<string, Batch>();
  for (const [id, raw] of pack.files) {
    const file = inventory.get(id);
    const bytes = new TextEncoder().encode(raw);
    if (!file || entries.has(id) || bytes.length !== file.size || checksumOf(bytes) !== file.checksum)
      throw new Error('Change pack differs from original Drive files.');
    entries.set(id, validateBatch(JSON.parse(raw)));
  }
  return entries;
}
