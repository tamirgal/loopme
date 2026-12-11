import type { RemoteFile, Store, SyncProgress, Transport } from './engine';
import { MAX_BYTES, validateBatch, type Batch } from './model';

export const DOWNLOAD_CONCURRENCY = 6;

export async function downloadHistory(
  files: RemoteFile[], drive: Transport, store: Store, account: string, signal: AbortSignal,
  report?: (progress: SyncProgress) => void,
) {
  const results: { file: RemoteFile; batch: Batch }[] = [];
  let next = 0;
  let failed = false;
  let cacheAvailable = true;
  async function worker() {
    while (!failed && next < files.length) {
      signal.throwIfAborted();
      const file = files[next++];
      if (file.size > MAX_BYTES) throw new Error('Drive change file exceeds the supported size.');
      let batch: Batch | undefined;
      if (cacheAvailable) {
        try { batch = await store.cachedDownload(account, file.id, file.checksum); }
        catch { cacheAvailable = false; }
      }
      if (!batch) {
        batch = drive.readVerified ? await drive.readVerified(file) : validateBatch(await drive.read(file.id));
        try {
          if (cacheAvailable) await store.cacheDownload(account, file.id, file.checksum, batch);
        } catch {
          cacheAvailable = false;
          // Release disposable bytes so the atomic library update can still commit.
          await store.pruneDownloads(account, new Map()).catch(() => {});
        }
      }
      results.push({ file, batch });
      report?.({ label: 'Downloading change files', completed: results.length, total: files.length });
    }
  }
  if (files.length) report?.({ label: 'Downloading change files', completed: 0, total: files.length });
  const workers = Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, files.length) }, async () => {
    try { await worker(); } catch (error) { failed = true; throw error; }
  });
  const outcomes = await Promise.allSettled(workers);
  for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason;
  return results;
}
