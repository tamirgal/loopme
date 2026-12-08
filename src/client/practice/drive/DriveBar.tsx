import { useCallback, useEffect, useRef, useState } from 'react';
import { driveStore, exportBackup } from '../api';
import { namespace } from '../../../shared/deployment';
import { bind, resolve, runSync, type SyncState } from './engine';
import { authorize, clientId, DriveError, GoogleDrive, loadGoogle } from './google';
import { makeBatch, pathOf, project, type Conflict, type Value } from './model';

const store = driveStore();
const tabKey = namespace + ':drive-event';
const notify = (kind: string) => {
  try {
    localStorage.setItem(tabKey, kind + ':' + crypto.randomUUID());
  } catch {
    /* IDB guards each transfer */
  }
};
const describe = (value: Value) =>
  typeof value === 'boolean'
    ? value
      ? 'Keep'
      : 'Delete'
    : Array.isArray(value)
      ? value[0] + ' ms' + (value[1] === null ? ' (bookmark)' : ' to ' + value[1] + ' ms')
      : String(value) || '(empty)';
interface Session {
  drive: GoogleDrive;
  controller: AbortController;
  id: string;
  expires: number;
}

export function DriveBar() {
  const [state, setState] = useState<SyncState>();
  const [stage, setStage] = useState<'closed' | 'loading' | 'ready' | 'connecting'>('closed');
  const [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [pending, setPending] = useState(0);
  const [online, setOnline] = useState(navigator.onLine),
    [review, setReview] = useState(false);
  const session = useRef<Session | null>(null),
    signing = useRef<AbortController | null>(null),
    running = useRef(false);
  const retryAt = useRef(0),
    failures = useRef(0),
    paused = useRef(false);
  const refresh = useCallback(async () => {
    const s = await store.state();
    setState(s);
    if (s) {
      const local = await exportBackup();
      const dirty = makeBatch(new Map(s.baseline), project(local), s.registers);
      const records = new Set<string>();
      for (const batch of [...s.pending.map((p) => p.batch), ...(dirty ? [dirty] : [])]) {
        for (const w of batch.writes) records.add(JSON.stringify(pathOf(w.key).slice(0, 2)));
      }
      setPending(records.size);
    }
  }, []);
  const stop = () => {
    session.current?.controller.abort();
    session.current = null;
    signing.current?.abort();
    signing.current = null;
  };
  const sync = useCallback(async () => {
    const current = session.current;
    if (!current || running.current) return;
    if (Date.now() >= current.expires) {
      stop();
      setMessage('Reconnect Google Drive.');
      return;
    }
    if (!navigator.onLine || document.hidden || paused.current || Date.now() < retryAt.current) return;
    running.current = true;
    setBusy(true);
    try {
      const run = async () => {
        const flush = async () => {
          const pending: Promise<unknown>[] = [];
          window.dispatchEvent(new CustomEvent('loopme-drive-flush', { detail: pending }));
          await Promise.all(pending);
        };
        await runSync(store, current.drive, current.id, current.controller.signal, flush, () => {
          window.dispatchEvent(new Event('loopme-drive-applied'));
          notify('applied');
        });
      };
      if (navigator.locks)
        await navigator.locks.request(tabKey, { signal: current.controller.signal }, run);
      else await run();
      if (session.current === current) {
        setMessage('');
        failures.current = 0;
        retryAt.current = 0;
      }
    } catch (e) {
      if (session.current === current) {
        if (e instanceof DriveError && e.status === 401) stop();
        else if (e instanceof DriveError && !e.retryable) paused.current = true;
        retryAt.current =
          Date.now() +
          Math.min(120000, 2000 * 2 ** Math.min(++failures.current, 6)) * (0.8 + Math.random() * 0.4);
        setMessage((e as Error).message);
      }
    } finally {
      running.current = false;
      setBusy(false);
      await refresh();
    }
  }, [refresh]);
  useEffect(() => {
    let timer = 0;
    const safeRefresh = () => {
      void refresh().catch((e) => setMessage(e.message));
    };
    const wake = () => {
      setOnline(navigator.onLine);
      void sync().catch((e) => setMessage(e.message));
    };
    const edited = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        safeRefresh();
        wake();
      }, 600);
    };
    const other = (event: StorageEvent) => {
      if (event.key !== tabKey) return;
      if (event.newValue?.startsWith('off:')) {
        stop();
        setMessage('');
        setStage('closed');
      }
      if (event.newValue?.startsWith('applied:'))
        window.dispatchEvent(new Event('loopme-drive-applied'));
      safeRefresh();
    };
    safeRefresh();
    const blocked = () => setMessage('Close older LoopMe tabs to finish updating browser storage.');
    window.addEventListener('loopme-storage-blocked', blocked);
    window.addEventListener('loopme-library-write', edited);
    window.addEventListener('storage', other);
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    document.addEventListener('visibilitychange', wake);
    const poll = window.setInterval(wake, 15000);
    return () => {
      window.removeEventListener('loopme-storage-blocked', blocked);
      stop();
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener('loopme-library-write', edited);
      window.removeEventListener('storage', other);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [sync, refresh]);
  async function prepare() {
    if (!clientId) {
      setMessage('Google Drive is unavailable on this deployment. Your library is saved locally.');
      return;
    }
    setMessage('');
    setStage('loading');
    try {
      await loadGoogle();
      setStage('ready');
    } catch (e) {
      setMessage((e as Error).message);
      setStage('closed');
    }
  }
  async function connect() {
    setStage('connecting');
    const controller = new AbortController();
    signing.current = controller;
    try {
      const token = await authorize();
      controller.signal.throwIfAborted();
      const drive = new GoogleDrive(token.access_token, controller.signal),
        account = await drive.account();
      const old = await store.state();
      bind(old, account);
      if (!old) {
        const local = await exportBackup(),
          remote = await drive.list();
        if (
          !window.confirm(
            'Connect this library to ' +
              account.email +
              '?\n\nThis device has ' +
              local.videos.length +
              ' videos and ' +
              local.items.length +
              ' passages. ' +
              (remote.length
                ? 'An existing Drive library will be merged. Differing edits can be reviewed.'
                : 'Your saved library will be stored in Google Drive.'),
          )
        )
          return;
      }
      const id = await store.update((previous) => {
        controller.signal.throwIfAborted();
        if (previous?.session !== old?.session)
          throw new Error('The Drive connection changed in another tab. Try again.');
        const s = bind(previous, account);
        if (previous?.enabled) s.session = previous.session;
        return { state: s, result: s.session };
      });
      controller.signal.throwIfAborted();
      session.current = {
        drive,
        controller,
        id,
        expires: Date.now() + Number(token.expires_in) * 1000,
      };
      paused.current = false;
      retryAt.current = 0;
      setMessage('');
      notify('connected');
      await refresh();
      await sync();
    } catch (e) {
      if (!controller.signal.aborted) setMessage((e as Error).message);
    } finally {
      signing.current = null;
      setStage('closed');
    }
  }
  async function disconnect() {
    stop();
    await store.update((s) => {
      if (!s) throw new Error('No Drive account linked.');
      return { state: { ...s, enabled: false, session: crypto.randomUUID() }, result: null };
    });
    notify('off');
    setStage('closed');
    setMessage('');
    await refresh();
  }
  async function applyChoice(c: Conflict, value: Value, both = false) {
    if (!state || !session.current) return;
    await resolve(store, state.session, c, value, both);
    window.dispatchEvent(new Event('loopme-drive-applied'));
    notify('applied');
    await refresh();
    await sync();
  }
  const handle = (fn: () => Promise<unknown>) => void fn().catch((e) => setMessage(e.message));
  if (!clientId && !state && !message) return null;
  const active = !!session.current && state?.enabled;
  const status = !state
    ? ''
    : !state.enabled
      ? 'Google Drive sync is off on this device'
      : !online
        ? 'Offline · Google Drive sync paused'
        : !active || message
          ? 'Google Drive sync paused'
          : busy
            ? 'Syncing with Google Drive…'
            : pending
              ? 'Saved on this device'
              : state.conflicts.length
                ? 'Drive edits need review'
                : state.lastSync
                  ? 'Synced with Google Drive'
                  : 'Checking Google Drive';
  return (
    <aside
      id="drive-sync"
      tabIndex={-1}
      className="drive-bar"
      data-paused={!!state && (!active || !online || !!message)}
      aria-label="Google Drive sync"
    >
      <div className="drive-actions">
        {status && <strong role="status">{status}</strong>}
        {state && (
          <small>
            {state.account.email} ·{' '}
            {state.lastSync
              ? 'Last synced ' + new Date(state.lastSync).toLocaleString()
              : 'First sync pending'}
            {pending > 0 &&
              ' · ' +
                pending +
                ' changed ' +
                (pending === 1 ? 'record' : 'records') +
                ' waiting to upload'}
          </small>
        )}
        {!active && stage === 'closed' && (
          <button onClick={() => handle(prepare)}>
            {state ? 'Reconnect Google Drive' : 'Connect Google Drive'}
          </button>
        )}
        {stage === 'loading' && <span>Loading Google sign-in…</span>}
        {stage === 'ready' && (
          <>
            <span>Store your library in your Google Drive.</span>
            <button onClick={() => handle(connect)}>Choose Google account</button>
            <button onClick={() => setStage('closed')}>Cancel</button>
          </>
        )}
        {stage === 'connecting' && <span>Connecting…</span>}
        {active && (
          <button
            disabled={busy}
            onClick={() => {
              paused.current = false;
              retryAt.current = 0;
              handle(sync);
            }}
          >
            Sync now
          </button>
        )}
        {state?.enabled && (
          <button
            aria-label="Disconnect Google Drive on this device"
            onClick={() => handle(disconnect)}
          >
            Disconnect
          </button>
        )}
        {!!state?.conflicts.length && (
          <button aria-expanded={review} onClick={() => setReview(!review)}>
            Review changes ({state.conflicts.length})
          </button>
        )}
      </div>
      {state && !state.enabled && (
        <small>
          Reconnect to resume on this device.{' '}
          <a href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">
            Manage Google account access
          </a>
        </small>
      )}
      {message && <p role="alert">{message}</p>}
      {review &&
        state?.conflicts.map((c) => (
          <fieldset key={c.key + String(!!c.excessTags)}>
            <legend>{c.label}</legend>
            {c.values.map((v, i) => (
              <button disabled={!active} key={i} onClick={() => handle(() => applyChoice(c, v))}>
                {c.excessTags ? 'Remove #' + String(v) : describe(v)}
              </button>
            ))}
            {c.values.length === 2 &&
              pathOf(c.key)[1] &&
              ['name', 'notes', 'timing'].includes(pathOf(c.key)[2]) && (
                <button
                  disabled={!active}
                  onClick={() => handle(() => applyChoice(c, c.values[0], true))}
                >
                  Keep both passages
                </button>
              )}
          </fieldset>
        ))}
    </aside>
  );
}
