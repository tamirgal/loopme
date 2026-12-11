// A generation is published through a single conditional head update. Blob
// names, Drive list ordering and wall clocks are never used for arbitration.
import { z } from 'zod';
import {
  MAX_BYTES,
  validateBatch,
  type Registers,
  type Batch,
  type Value,
  same,
  pathOf,
} from './model';
import { digestText, MAX_CHECKPOINT_BYTES } from './checkpoint';

export interface BlobRef {
  id: string;
  digest: string;
}
export interface Head {
  format: 'LoopMe compact Drive';
  version: 1;
  account: string;
  library: string;
  preparing?: [string, string];
  legacy?: { id: string; checksum: string }[];
  generation: number;
  base: BlobRef[];
  tail: { ref: BlobRef; batch: string }[];
  retired: { ref: BlobRef; after: number }[];
}
export interface Published {
  head: Head;
  revision: string;
}
export interface Ledger {
  canRetire?: boolean;
  rolloverInterval?: number;
  reserve(): Promise<string>;
  load(): Promise<Published>;
  swap(revision: string, head: Head): Promise<void>;
  put(text: string, id?: string): Promise<BlobRef>;
  get(ref: BlobRef): Promise<string>;
  trash(ref: BlobRef): Promise<void>;
}
const refSchema = z
  .object({ id: z.string().regex(/^[\w-]+$/), digest: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
const headSchema = z
  .object({
    format: z.literal('LoopMe compact Drive'),
    version: z.literal(1),
    account: z.string().min(1),
    library: z.uuid(),
    preparing: z.tuple([z.string().min(1), z.string().min(1)]).optional(),
    legacy: z
      .array(
        z
          .object({
            id: z.string().regex(/^[\w-]+$/),
            checksum: z.string().regex(/^[a-f0-9]{32}$/),
          })
          .strict(),
      )
      .max(20000)
      .optional(),
    generation: z.number().int().nonnegative().safe(),
    base: z.array(refSchema).max(2),
    tail: z.array(z.object({ ref: refSchema, batch: z.uuid() }).strict()).max(20000),
    retired: z
      .array(z.object({ ref: refSchema, after: z.number().int().nonnegative().safe() }).strict())
      .max(20000),
  })
  .strict();
export function parseHead(raw: unknown): Head {
  const h = headSchema.parse(raw);
  const ids = [...h.base, ...h.tail.map((x) => x.ref), ...h.retired.map((x) => x.ref)].map(
    (x) => x.id,
  );
  ids.push(...(h.preparing ?? []));
  if (
    (h.generation === 0 ? h.base.length !== 0 : h.base.length !== 2) ||
    new Set(ids).size !== ids.length ||
    new Set(h.tail.map((x) => x.batch)).size !== h.tail.length ||
    (h.base.length === 2 && h.base[0].digest !== h.base[1].digest)
  )
    throw new Error('Invalid Drive generation inventory.');
  return h;
}
export const emptyHead = (account: string): Head => ({
  format: 'LoopMe compact Drive',
  version: 1,
  account,
  library: crypto.randomUUID(),
  generation: 0,
  base: [],
  tail: [],
  retired: [],
});
export async function checkedRead(ledger: Ledger, ref: BlobRef) {
  const text = await ledger.get(ref);
  if ((await digestText(text)) !== ref.digest)
    throw new Error('Drive recovery copy failed verification.');
  return text;
}
export async function readBase(ledger: Ledger, head: Head): Promise<Registers> {
  if (!head.base.length) return {};
  let failure: unknown;
  for (const ref of head.base) {
    try {
      const raw = JSON.parse(await checkedRead(ledger, ref));
      if (
        raw.format !== 'LoopMe compact base' ||
        raw.library !== head.library ||
        raw.generation !== head.generation ||
        raw.account !== head.account ||
        !Array.isArray(raw.fields)
      )
        throw new Error('Invalid Drive recovery copy.');
      const registers: Registers = Object.create(null);
      for (const entry of raw.fields) {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          typeof entry[0] !== 'string' ||
          registers[entry[0]] ||
          !Array.isArray(entry[1]) ||
          !entry[1].length
        )
          throw new Error('Invalid checkpoint field.');
        const [key, values] = entry;
        const candidates: Record<string, Value> = Object.create(null);
        for (const [id, value] of values) {
          const b = validateBatch({
            id,
            version: 1,
            format: 'LoopMe Drive',
            writes: [{ key, value, replaces: [] }],
          });
          if (Object.hasOwn(candidates, id)) throw new Error('Duplicate checkpoint candidate.');
          candidates[b.id] = b.writes[0].value;
        }
        registers[key] = candidates;
      }
      return registers;
    } catch (e) {
      failure = e;
    }
  }
  throw failure;
}
export function baseText(head: Head, registers: Registers) {
  // Once the generation is retired, old pending writes require approval.
  // Resolved deletions may be forgotten. Delete/edit conflicts still have a
  // true candidate and retain the full subtree needed by conflict review.
  const alive = (v: string, i: string | null) =>
    Object.values(registers[JSON.stringify([v, i, 'present'])] ?? {}).includes(true);
  const fields = Object.keys(registers)
    .sort()
    .flatMap((key) => {
      const [v, i, field] = pathOf(key),
        values = Object.entries(registers[key]);
      if (
        !alive(v, null) ||
        !alive(v, i) ||
        (field === 'listEntry' && !values.some(([, val]) => val !== false)) ||
        (field === 'tag' && !values.some(([, val]) => val === true))
      )
        return [];
      // Every distinct equal-valued candidate can be replaced by one existing dot at
      // the generation boundary. No old writer can publish against this base.
      const distinct: [string, Value][] = [];
      for (const [id, value] of values.sort(([a], [b]) => a.localeCompare(b)))
        if (!distinct.some(([, x]) => same(x, value))) distinct.push([id, value]);
      return [[key, distinct]];
    });
  return JSON.stringify({
    format: 'LoopMe compact base',
    library: head.library,
    account: head.account,
    generation: head.generation + 1,
    fields,
  });
}
export async function appendLedger(
  ledger: Ledger,
  published: Published,
  batches: Batch[],
  guard: () => Promise<unknown>,
  reserved: Map<string, string> = new Map(),
  onProgress?: (completed: number) => void,
) {
  if (published.head.preparing) throw new Error('Drive checkpoint in progress. Retry sync.');
  const head = published.head,
    tail = [...head.tail];
  onProgress?.(0);
  for (const [index, batch] of batches.entries()) {
    validateBatch(batch);
    const existing = tail.find((e) => e.batch === batch.id);
    if (existing) {
      if (!same(JSON.parse(await checkedRead(ledger, existing.ref)), batch))
        throw new Error('Queued Drive edit has conflicting content.');
    } else {
      const text = JSON.stringify(batch);
      if (new Blob([text]).size > MAX_BYTES)
        throw new Error('Selected changes exceed the 4 MiB upload limit. Review fewer entries.');
      await guard();
      const ref = await ledger.put(text, reserved.get(batch.id));
      if ((await checkedRead(ledger, ref)) !== text)
        throw new Error('Drive upload verification failed.');
      tail.push({ batch: batch.id, ref });
    }
    onProgress?.(index + 1);
  }
  if (tail.length !== head.tail.length) {
    await guard();
    await ledger.swap(published.revision, parseHead({ ...head, tail }));
  }
}
export async function rollover(
  ledger: Ledger,
  published: Published,
  registers: Registers,
  guard: () => Promise<unknown>,
) {
  const text = baseText(published.head, registers);
  if (new Blob([text]).size > MAX_CHECKPOINT_BYTES)
    throw new Error('Library checkpoint exceeds 16 MiB. Your existing Drive history is retained.');
  if (
    published.head.retired.length + published.head.tail.length + published.head.base.length >
    20000
  ) {
    await retireSlice(ledger, published, guard);
    throw new Error('Drive cleanup must finish before the next checkpoint.');
  }
  if (!published.head.preparing) {
    const preparing: [string, string] = [await ledger.reserve(), await ledger.reserve()];
    await guard();
    await ledger.swap(published.revision, { ...published.head, preparing });
    published = await ledger.load();
    if (published.head.preparing?.join() !== preparing.join())
      throw new Error('Drive checkpoint advanced. Retry sync.');
  }
  const head = published.head,
    base: BlobRef[] = [];
  for (let i = 0; i < 2; i++) {
    await guard();
    const ref = await ledger.put(text, head.preparing![i]);
    if ((await checkedRead(ledger, ref)) !== text)
      throw new Error('Drive checkpoint publication failed.');
    base.push(ref);
  }
  const after = Date.now() + 7 * 86400000;
  const legacyIds = new Set(head.legacy?.map((file) => file.id));
  const retired = [
    ...head.retired,
    ...[...head.base, ...head.tail.map((x) => x.ref)]
      .filter((ref) => !legacyIds.has(ref.id))
      .map((ref) => ({ ref, after })),
  ];
  const next = parseHead({
    ...head,
    generation: head.generation + 1,
    preparing: undefined,
    base,
    tail: [],
    retired,
  });
  await guard();
  await ledger.swap(published.revision, next);
}
export async function retireSlice(
  ledger: Ledger,
  published: Published,
  guard: () => Promise<unknown>,
) {
  const head = published.head;
  const due = head.retired.filter((x) => x.after <= Date.now()).slice(0, 8);
  if (ledger.canRetire === false || head.preparing || !due.length || head.base.length !== 2) return;
  for (const ref of head.base) await checkedRead(ledger, ref);
  for (const { ref } of due) {
    await guard();
    if ((await ledger.load()).revision !== published.revision) return;
    await ledger.trash(ref);
  }
  await guard();
  await ledger.swap(published.revision, {
    ...head,
    retired: head.retired.filter((x) => !due.includes(x)),
  });
}
