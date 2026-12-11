import { z } from 'zod';
import { applyBatch, validateBatch, type Registers } from './model';
import type { RemoteFile } from './engine';

// Checkpoints are disposable acceleration files until every retirement gate has passed.
export const CHECKPOINT_INTERVAL = 256;
export const MAX_CHECKPOINT_BYTES = 16 * 1024 * 1024;
const hex = z.string().regex(/^[a-f0-9]{32}$/);
const receipt = z.tuple([z.string().regex(/^[\w-]+$/), hex, z.uuid()]);
const schema = z
  .object({
    format: z.literal('LoopMe checkpoint'),
    version: z.literal(1),
    account: z.string().min(1),
    coverage: z.array(receipt).min(1).max(20000),
    candidates: z.array(z.tuple([z.string(), z.array(z.tuple([z.uuid(), z.unknown()])).min(1)])),
  })
  .strict();
export type Checkpoint = ReturnType<typeof createCheckpoint>;
export interface CheckpointFile {
  rolling?: boolean;
  id: string;
  digest: string;
  count: number;
  size: number;
}
export interface CheckpointStorage {
  listCheckpoints(): Promise<CheckpointFile[]>;
  readCheckpoint(id: string): Promise<string>;
  replaceCheckpoint?(slot: CheckpointFile, text: string, digest: string, count: number): Promise<string | void>;
  writeCheckpoint(id: string, text: string, digest: string, count: number): Promise<void>;
}

export function createCheckpoint(
  account: string,
  known: Record<string, { checksum: string; batch: string }>,
  registers: Registers,
) {
  return {
    format: 'LoopMe checkpoint',
    version: 1,
    account,
    coverage: Object.keys(known)
      .sort()
      .map((id) => [id, known[id].checksum, known[id].batch] as const),
    candidates: Object.keys(registers)
      .sort()
      .map((key) => [
        key,
        Object.keys(registers[key])
          .sort()
          .map((id) => [id, registers[key][id]]),
      ]),
  };
}
export async function digestText(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
export async function decodeCheckpoint(
  text: string,
  digest: string,
  account: string,
  files: Map<string, RemoteFile>,
) {
  if (new Blob([text]).size > MAX_CHECKPOINT_BYTES || (await digestText(text)) !== digest)
    throw new Error('Checkpoint integrity check failed.');
  const data = schema.parse(JSON.parse(text));
  if (data.account !== account) throw new Error('Checkpoint belongs to another account.');
  const known: Record<string, { checksum: string; batch: string }> = Object.create(null);
  const batches = new Map<string, string>();
  for (const [id, checksum, batch] of data.coverage) {
    if (
      !files.has(id) ||
      files.get(id)!.checksum !== checksum ||
      known[id] ||
      (batches.has(batch) && batches.get(batch) !== checksum)
    )
      throw new Error('Invalid checkpoint coverage.');
    batches.set(batch, checksum);
    known[id] = { checksum, batch };
  }
  const registers: Registers = Object.create(null);
  for (const [key, values] of data.candidates) {
    if (registers[key]) throw new Error('Duplicate checkpoint field.');
    for (const [id, value] of values) {
      if (!batches.has(id) || registers[key]?.[id] !== undefined)
        throw new Error('Invalid checkpoint candidate.');
      const batch = validateBatch({
        format: 'LoopMe Drive',
        version: 1,
        id,
        writes: [{ key, value, replaces: [] }],
      });
      applyBatch(registers, batch);
    }
  }
  return { known, registers };
}
