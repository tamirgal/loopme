import { PracticeNav } from '../PracticeNav';
import { useMemo, useState } from 'react';
import { useThemeAttrs, useThemeRoot } from '../theme';
import { DriveControl } from './DriveControl';
import type { RecoveryPreview } from './engine';
import { planRecovery, type RecoveryChoice } from './recovery';

export function RecoveryReview({
  preview,
  account,
  apply,
  reload,
  error,
  journal,
}: {
  preview: RecoveryPreview | undefined;
  account: string;
  error: string;
  journal: boolean;
  apply: (choices: Record<string, RecoveryChoice>) => Promise<void>;
  reload: () => Promise<void>;
}) {
  useThemeRoot();
  const theme = useThemeAttrs();
  const [choices, setChoices] = useState<Record<string, RecoveryChoice>>({});
  const [filter, setFilter] = useState('');
  const [bulk, setBulk] = useState<RecoveryChoice>('device');
  const [limit, setLimit] = useState(20);
  const [confirm, setConfirm] = useState<'merge' | 'replace' | null>(null);
  const [busy, setBusy] = useState(false),
    [problem, setProblem] = useState('');
  const plan = useMemo(
    () => preview && planRecovery(preview.device, preview.remote, new Set(preview.locked), choices),
    [preview, choices],
  );
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setProblem('');
    try {
      await fn();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const rows = plan?.rows ?? [],
    matching = rows.filter((r) => r.label.toLowerCase().includes(filter.toLowerCase()));
  const selected = rows.filter((r) => choices[r.id] === 'device' || choices[r.id] === 'both');
  function backup() {
    if (!preview) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(preview.device)], { type: 'application/json' }),
    );
    link.download = 'loopme-device-backup.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return (
    <main className="pr drive-review" {...theme}>
      <header>
        <a href="#/library">← Back to library</a>
        <DriveControl />
      </header>
      <PracticeNav />
      <h1>Review this device before syncing</h1>
      <p>
        Drive history has been compacted. Choose what to bring from this device into{' '}
        {account || 'your Drive library'}.
      </p>
      {preview && plan && (
        <fieldset disabled={busy} className="drive-recovery">
          <p>
            On this device: {preview.device.videos.length} videos, {preview.device.items.length}{' '}
            passages and {preview.device.lists?.length ?? 0} practice lists. In Drive:{' '}
            {preview.remote.videos.length} videos, {preview.remote.items.length} passages and{' '}
            {preview.remote.lists?.length ?? 0} practice lists.
          </p>
          <button onClick={backup}>Export local backup</button>
          {journal ? (
            <button onClick={() => void run(() => apply({}))}>Resume approved recovery</button>
          ) : confirm ? (
            <>
              <h2>
                {confirm === 'replace' ? 'Replace this device from Drive?' : 'Apply this merge?'}
              </h2>
              <p>
                {confirm === 'replace'
                  ? 'No changes will be uploaded.'
                  : selected.length + ' choices selected for import.'}{' '}
                This device will adopt{' '}
                {confirm === 'replace' ? preview.remote.items.length : plan.library.items.length}{' '}
                passages and {preview.remote.lists?.length ?? 0} practice lists. Unselected
                device-only content will leave its active library.
              </p>
              <button onClick={() => setConfirm(null)}>Back to choices</button>
              <button onClick={() => void run(() => apply(confirm === 'replace' ? {} : choices))}>
                {confirm === 'replace' ? 'Replace this device' : 'Apply reviewed merge'}
              </button>
            </>
          ) : (
            <>
              <label>
                Find a video, passage or list
                <input
                  type="search"
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setLimit(20);
                  }}
                />
              </label>
              <div className="drive-recovery-bulk">
                <label>
                  For matching passages and videos
                  <select value={bulk} onChange={(e) => setBulk(e.target.value as RecoveryChoice)}>
                    <option value="device">Include device-only entries</option>
                    <option value="both">Keep both versions of differing passages</option>
                    <option value="drive">Keep Drive version</option>
                  </select>
                </label>
                <button
                  onClick={() =>
                    setChoices((old) => ({
                      ...old,
                      ...Object.fromEntries(
                        matching
                          .filter(
                            (r) =>
                              bulk === 'drive' ||
                              (bulk === 'device' ? r.addition && !r.locked : r.both),
                          )
                          .map((r) => [r.id, bulk]),
                      ),
                    }))
                  }
                >
                  Apply to matching entries
                </button>
              </div>
              {matching.slice(0, limit).map((r) => (
                <details key={r.id}>
                  <summary>
                    {r.label} ·{' '}
                    {choices[r.id] === 'both'
                      ? 'Keep both'
                      : choices[r.id] === 'device'
                        ? 'Use device'
                        : 'Keep Drive'}
                  </summary>
                  <div className="drive-versions">
                    <section>
                      <h3>This device</h3>
                      <p>{r.local}</p>
                    </section>
                    <section>
                      <h3>Google Drive</h3>
                      <p>{r.remote}</p>
                    </section>
                  </div>
                  <select
                    aria-label={'Decision for ' + r.label}
                    value={choices[r.id] ?? 'drive'}
                    onChange={(e) =>
                      setChoices({ ...choices, [r.id]: e.target.value as RecoveryChoice })
                    }
                  >
                    <option value="drive">Keep Drive</option>
                    {!r.locked && (
                      <option value="device">
                        {r.addition ? 'Add to Drive' : 'Use device version'}
                      </option>
                    )}
                    {r.both && <option value="both">Keep both versions</option>}
                  </select>
                </details>
              ))}
              {matching.length > limit && (
                <button onClick={() => setLimit(limit + 20)}>Show more</button>
              )}
              {!matching.length && (
                <p>
                  {rows.length
                    ? 'No matching entries.'
                    : 'Both libraries have the same saved content.'}
                </p>
              )}
              <p>
                {selected.length} selected · {rows.length} differences
              </p>
              <button onClick={() => setConfirm('merge')}>Preview merge</button>
              <button onClick={() => setConfirm('replace')}>
                Use Drive library on this device
              </button>
            </>
          )}
        </fieldset>
      )}
      {(error || problem) && <p role="alert">{problem || error}</p>}
      <button
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await reload();
            setChoices({});
            setConfirm(null);
          })
        }
      >
        Refresh review
      </button>
      <a href="#/library"> Stay paused</a>
    </main>
  );
}
