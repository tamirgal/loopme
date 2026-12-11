# Fast catch-up for Google Drive

## Decision and target

Keep IndexedDB for local transactions and Google Drive for user-owned storage. Use the existing immutable edit files as the source of truth. Add verified snapshots, immutable bundles of recent edits, and resumable parallel downloads. This works on existing libraries, including when a phone has edited a passage offline.

The release target is **under 10 seconds from network return to a confirmed upload** for an already-authorized phone with 76 known files, 414 unseen files, one offline edit and a recent verified snapshot. First sign-in, initial preparation of a snapshot, and recovery of a library with no usable accelerator have different costs. Measure those paths separately.

The incident took about eight minutes. The previous implementation downloaded all missing files serially and discarded partial downloads on reload. The benchmark reproduces the number of edits with synthetic content. Elapsed time on the original phone included unknown network and browser delays.

## Read and merge

1. Obtain the Drive changes cursor before the initial owned-file inventory. List the edit, snapshot and pack kinds together, follow pagination, then consume changes from that cursor. Respect the deployment marker and account binding. Check all previously acknowledged file IDs and checksums against that inventory. After uploading, read back the batch. If the changes feed omits its reserved ID, fetch the file metadata directly and verify ownership, deployment, file kind, byte count and checksum against the frozen upload. Save the receipt locally and recheck that ID on each sync until the feed includes it, including after a reload. Missing or modified acknowledged history pauses sync.
2. For a gap of at least eight files, try the two highest-coverage eligible checkpoints. Budget the snapshot bytes against the missing files and estimated request waves at six simultaneous reads. The initial heuristic values a saved round trip at 128 KiB. Verify SHA-256, account, format, receipts and candidate values. Require the snapshot to include every existing local receipt with its original checksum and mutation ID. If a queued mutation is already covered, read its original file to verify the ambiguous upload, then keep the snapshot’s resulting value. The rest of the covered history stays skipped.
3. For a remaining gap of eight or more, try the newest eligible change pack. Verify its account and SHA-256, then verify every embedded original against its listed file ID, byte length and Drive MD5. Replay only files the device still needs. Corrupt, missing and unsupported accelerators fall back to originals. MD5 here matches Drive's content identity. The snapshot and pack digests use SHA-256.
4. Fetch leftover originals with up to six workers. Persist each validated batch in a disposable IndexedDB keyed by deployment, account, Drive file ID and checksum. On failure, stop scheduling work and drain in-flight workers. A retry can reuse completed original downloads. Discard obsolete entries and remove consumed ones. If staging storage fills, release disposable entries and continue the merge in memory.
5. Flush editors. In the same IndexedDB transaction, capture current edits against the old baseline, install the verified remote state, reapply pending edits, and replay missing batches in dependency order. Check again that the local receipts and pending queue are compatible with the snapshot. Keep unrelated device state. A competing rename produces conflict review. A rename and an independent note edit both survive.
6. Publish the pending batch using its durably reserved file ID. Verify the uploaded content and Drive listing before removing the pending entry. A lost response can be retried with the same ID. Completed library data and pending edits remain in the main database if the tab closes. Discovery metadata, a snapshot and a pack may be fetched again after reopening.

## Snapshot and pack publication

Maintenance runs separately after a successful foreground sync, with a separate transport and changes cursor. It runs at most once per minute per active session. It reconstructs a confirmed remote cut from a verified checkpoint and original edits, checks the cut against the writer's receipts and verifies each new publication by reading it back. The writer's current UI state never becomes a shared snapshot directly.

| Confirmed history | Publication |
|---|---|
| Fewer than eight total edits, or fewer than eight beyond the latest accelerator | Wait for more changes. |
| No usable base, or at least 32 edits beyond the latest snapshot | Publish a complete checkpoint. Use two rolling slots so a previous copy remains available. Older immutable checkpoints are preserved. |
| Eight to 31 edits beyond a usable base | Publish one immutable pack containing the original batches since that base. A reader needs at most one such pack. If the pack exceeds 4 MiB or reserialization changes the original bytes, publish a full checkpoint instead. |

Two devices may create equivalent accelerator files. A full checkpoint slot is replaced with a single multipart content-and-metadata update using its strong revision and `If-Match`. A stale writer leaves the newer slot in place. If Drive omits a strong revision, the writer creates a new immutable file. Even a failed or interrupted acceleration update leaves the original edits discoverable. Duplicate slot creation, immutable fallback snapshots and historical packs can increase storage. This release performs no remote deletion.

**Choice of index.** Drive's owned-file inventory and change feed already serve as an index for the production format. Using that index keeps older writers compatible and handles libraries with multiple same-named folders. A new authoritative shared head would require every writer, including stale tabs, to participate in a migration. The separate compact-generation trial retains its conditional head, generation recovery and retirement rules. Promoting it remains a separate decision.

**Data boundaries.** User-created edits, ordering and deletions travel through the existing Drive merge protocol. Staged downloads and progress belong to the receiving device. The cache uses a separate database so both current and previous releases can open the library's version 4 database. Backup versions 1 and 2 and loop, video, library and practice-list links retain their existing formats. Accelerators, account identity and local progress are outside the recipient's share link.

## Performance evidence

The production build runs against intercepted Google OAuth and Drive in two independent browser profiles. The receiver uses a 320px viewport, goes offline, creates a practice list, then comes online with 414 unseen files. A snapshot covers 488 of 490 original files. Every Google HTTP request from that phone receives an additional one-second delay. Timing stops after the upload has been verified and the UI reports Synced. The other browser subsequently opens the uploaded list.

| Browser | Foreground time | Content reads | Content bytes | Total response body bytes |
|---|---:|---:|---:|---:|
| Chromium | 7.1 s | 4 | 58,474 | 200,514 |
| Playwright WebKit on macOS | 7.1 s | 4 | 58,474 | 200,514 |

At 320px and 1280px the snapshot phase label fit on one line, with the progress bar and disconnect control inside the panel. Both timing observations started nine Google HTTP requests. The four content reads were one snapshot, two tail files in parallel and one upload verification. The total includes mock metadata, including change-feed responses. These are decoded response bytes, excluding headers, requests, TLS and transport compression. These measurements exercise a warm authenticated session against a mock, not a physical iPhone or live Google latency.

## Verification and rollout plan

| Condition | Expected outcome and validation |
|---|---|
| Performance regression | Engine and production-browser tests enforce the 10-second target. Both enforce the expected content reads and check convergence on the other device. |
| Interrupted original replay | Inject a failure after at least 12 reads, reopen the store, and catch up. No partial library is visible and no completed original is fetched twice. Check the six-worker ceiling. |
| In-flight local edit, conflicting offline edits, or lost upload acknowledgement | Exercise each race with independent clients. Check preservation of both versions, stable IDs and exact-once acknowledgement. |
| Corrupt checkpoint, corrupt packed original or changed Drive checksum | Reject the accelerator, verify originals, or pause if authoritative history fails integrity checks. |
| Rotation race, absent ETag or old checkpoint | Test two publishers racing on a slot, a new immutable publication when the ETag is absent, and preservation of older snapshots. |
| Storage limits and isolation | Simulate cache quota failure. Test account, deployment, ID and checksum separation. Enforce existing per-file, checkpoint and total-history size bounds. |
| Existing user workflows | Run full unit and static acceptance suites plus the legacy and compact two-client checks. These cover deletions, ordering, conflict resolution, recovery after compaction, backup restore and shared-link recipient workflows. |

Reproduce with Node 22, npm and Python Playwright:

```sh
npm ci
npm test
npm run build
python -m playwright install chromium webkit
python scripts/check_static.py
python scripts/check_drive_sync.py
python scripts/check_drive_sync.py --webkit --benchmark-only
```

**Before production rollout**, run the same workload against an authorized disposable real Drive account on a physical iPhone and a desktop. Measure repeated warm catch-ups, a cold reconnect, stale or missing snapshots and a background/resume cycle. Record median and slowest elapsed time, metadata versus media bytes, request count, retries and duplicate reads. Race two actual snapshot updates against the same revision and inspect the surviving checkpoint and both original edits. Verify refresh after a lost upload acknowledgement. No credentialed production or physical-device result is claimed here.

Roll out the compatible reader and writer first. An updated foreground client must have time to prepare a current checkpoint; older accounts may take the fallback path on their first catch-up. Verify deep links and real playback on the approved Pages origin after deployment. Rolling the app back leaves the edit history and user database usable by older clients.

## If sync is still slow

| Observation | Next experiment |
|---|---|
| Warm catch-up exceeds the target with four content reads | Time authorization separately from inventory, snapshot, folder lookup, upload and verification. Check Drive throttling and browser suspension. Avoid increasing concurrency until the dominant request is known. |
| Metadata bytes dominate cold reconnect | Persist the account-bound changes cursor **together with its matching inventory** in one transaction. Test interrupted pagination, removals, permission changes and fallback to a full listing. |
| Many original downloads remain | Record snapshot age, receipt coverage and the reason for fallback. Tune the 8/32 thresholds and maintenance scheduling. Evaluate earlier snapshot preparation on short desktop sessions. |
| Few files are fetched but total bytes or parsing time dominate | Measure transfer, decompression, checksum calculation and IndexedDB commit time separately. Trial compressed snapshots or size-bounded shards and retain the existing reader for migration. |
| Reloads repeat expensive snapshot or pack reads | Cache those verified bytes by account, content digest and format version. Current durable staging covers individual original files. |
| Real Drive rate-limits six workers | Test smaller or adaptive pools with retry-after handling and jitter. Keep dependency ordering in the atomic merge. |
| Pack metadata, duplicate accelerators or retained history accumulate | Measure listing cost and storage growth. Design owner-checked, generation-aware garbage collection with a rollback window. Keep original-history retirement behind the compact trial's recovery gates. |
| Drive cannot meet latency or multiwriter requirements after these changes | Compare an opt-in transactional backend against real-device targets, operational cost and user-owned storage requirements. A shared SQLite file on Drive would still require cross-device merge and publication control. |

Google documents file-content batching restrictions and cursor semantics in its [performance guide](https://developers.google.com/workspace/drive/api/guides/performance) and [changes guide](https://developers.google.com/workspace/drive/api/guides/manage-changes). The existing generation design and its recovery constraints are in [Compacting Google Drive history](google-drive-compaction.md).
