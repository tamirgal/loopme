import { PracticeTools } from '../PracticeTools';
import { RecoveryReview } from './RecoveryReview';
import { applyRecovery, previewRecovery, type RecoveryPreview } from './engine';
import { type RecoveryChoice } from './recovery';
import { ConflictReview } from './ConflictReview';
import { CloudMark, DriveContext } from './DriveControl';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { driveStore, exportBackup } from '../api';
import { namespace } from '../../../shared/deployment';
import { bind, resolveMany, type Decision, runSync, type SyncState } from './engine';
import { authorize, clientId, DriveError, GoogleDrive, loadGoogle } from './google';
import { makeBatch, pathOf, project } from './model';

const store = driveStore();
const tabKey = namespace + ':drive-event';
const notify = (kind: string) => {
  try {
    localStorage.setItem(tabKey, kind + ':' + crypto.randomUUID());
  } catch {
    /* IDB guards each transfer */
  }
};
interface Session {
  drive: GoogleDrive;
  controller: AbortController;
  id: string;
  expires: number;
}

export function DriveBar({
  children,
  reviewing,
  recovering,
}: {
  children: ReactNode;
  reviewing: boolean;
  recovering: boolean;
}) {
  const [loadedRecovery, setLoadedRecovery] = useState<RecoveryPreview>();
  const [editorLease, setEditorLease] = useState(false);
  const panel = useRef<HTMLDialogElement>(null);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const approval = useRef<((ok: boolean) => void) | null>(null);
  const [preview, setPreview] = useState<{
    email: string;
    lists: number;
    videos: number;
    items: number;
    existing: boolean;
  } | null>(null);
  const [state, setState] = useState<SyncState>();
  const [stage, setStage] = useState<'closed' | 'loading' | 'ready' | 'connecting'>('closed');
  const [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [pending, setPending] = useState(0);
  const [autoReconnectFailed, setAutoReconnectFailed] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const returnTo = useRef('#/library');
  const session = useRef<Session | null>(null),
    signing = useRef<AbortController | null>(null),
    running = useRef(false);
  const retryAt = useRef(0),
    failures = useRef(0),
    paused = useRef(false);
  const binding = useRef<SyncState>();
  const reconnectAfter = useRef(0);
  const gestureReconnectAfter = useRef(0);
  const googleReady = useRef(false);
  const refresh = useCallback(async () => {
    const s = await store.state();
    binding.current = s;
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
  // Keep recovery commits exclusive with practice tabs that may have buffered editors.
  const needsLease = !!clientId;
  useLayoutEffect(() => {
    if (recovering || !needsLease || !navigator.locks) return;
    const controller = new AbortController();
    let release: () => void = () => {};
    const hold = new Promise<void>((done) => {
      release = done;
    });
    void navigator.locks
      .request(tabKey + ':editor', { mode: 'shared', signal: controller.signal }, async () => {
        if (controller.signal.aborted) return;
        setEditorLease(true);
        await hold;
      })
      .catch(() => {});
    return () => {
      controller.abort();
      release();
      setEditorLease(false);
    };
  }, [recovering, needsLease]);
  async function flushEditors() {
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('loopme-drive-flush', { detail: pending }));
    await Promise.all(pending);
  }
  async function recoveryLedger() {
    const current = session.current;
    if (!current) throw new Error('Reconnect Google Drive to review this device.');
    const s = await store.state();
    if (!s?.enabled || !s.recovery) throw new Error('No pending Drive recovery.');
    const ledger = await current.drive.openLedger(await current.drive.list(), s.account.id);
    if (!ledger) throw new Error('Drive generation is unavailable.');
    return { current, ledger };
  }
  async function loadReview() {
    const { current, ledger } = await recoveryLedger();
    setLoadedRecovery(await previewRecovery(store, ledger, current.id));
    await refresh();
    setMessage('');
  }
  async function finishReview(choices: Record<string, RecoveryChoice>) {
    if (!loadedRecovery) return;
    if (!navigator.locks)
      throw new Error('Open LoopMe in a browser supporting exclusive recovery.');
    await navigator.locks.request(tabKey + ':editor', { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error('Close the other LoopMe tabs on this device and retry.');
      await navigator.locks.request(tabKey, async () => {
        const { current, ledger } = await recoveryLedger();
        try {
          await applyRecovery(
            store,
            ledger,
            current.id,
            current.controller.signal,
            loadedRecovery,
            choices,
            flushEditors,
          );
        } finally {
          await refresh();
        }
      });
    });
    setLoadedRecovery(undefined);
    setMessage('');
    paused.current = false;
    notify('applied');
    await refresh();
    location.hash = '/library';
  }
  const stop = () => {
    setAutoReconnectFailed(false);
    approval.current?.(false);
    approval.current = null;
    session.current?.controller.abort();
    session.current = null;
    signing.current?.abort();
    signing.current = null;
    setStage('closed');
  };
  const sync = useCallback(async () => {
    const current = session.current;
    if (!current || running.current) return;
    if (Date.now() >= current.expires) {
      stop();
      setMessage('Reconnect Google Drive.');
      return;
    }
    if ((await store.state())?.recovery) return;
    if (
      session.current !== current || running.current || !navigator.onLine ||
      document.hidden || paused.current || Date.now() < retryAt.current
    ) return;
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
          Math.min(120000, 2000 * 2 ** Math.min(++failures.current, 6)) *
            (0.8 + Math.random() * 0.4);
        setMessage((e as Error).message);
      }
    } finally {
      running.current = false;
      setBusy(false);
      await refresh();
    }
  }, [refresh]);
  async function prepare() {
    if (!clientId) {
      setMessage('Google Drive is unavailable on this deployment. Your library is saved locally.');
      return;
    }
    setMessage('');
    setStage('loading');
    try {
      await loadGoogle();
      googleReady.current = true;
      setStage('ready');
    } catch (e) {
      setMessage((e as Error).message);
      setStage('closed');
    }
  }
  const connect = useCallback(async (email?: string, automaticSession?: string) => {
    if (signing.current || session.current) return;
    setStage('connecting');
    const controller = new AbortController();
    signing.current = controller;
    // A browser may leave a background popup unanswered. Keep manual reconnect available.
    const timeout = automaticSession ? window.setTimeout(() => {
      if (signing.current !== controller || session.current) return;
      controller.abort();
      signing.current = null;
      setAutoReconnectFailed(true);
      setStage('closed');
    }, 20000) : undefined;
    try {
      if (automaticSession) {
        await loadGoogle();
        controller.signal.throwIfAborted();
        googleReady.current = true;
        const saved = await store.state();
        controller.signal.throwIfAborted();
        if (document.hidden || !navigator.onLine || !saved?.enabled ||
            !saved.reconnectOnOpen || saved.session !== automaticSession) return;
      }
      const token = await authorize(email, !!automaticSession);
      controller.signal.throwIfAborted();
      const drive = new GoogleDrive(token.access_token, controller.signal),
        account = await drive.account();
      const old = await store.state();
      if (automaticSession && (!old?.enabled || !old.reconnectOnOpen || old.session !== automaticSession)) return;
      bind(old, account);
      if (!old) {
        const local = await exportBackup(),
          remote = await drive.list();
        controller.signal.throwIfAborted();
        if (!panel.current?.open) return;
        const agreed = await new Promise<boolean>((done) => {
          approval.current = done;
          setPreview({
            email: account.email,
            videos: local.videos.length,
            items: local.items.length,
            lists: local.lists?.length ?? 0,
            existing: !!remote.length,
          });
        });
        if (!agreed) return;
      }
      const id = await store.update((previous) => {
        controller.signal.throwIfAborted();
        if (previous?.session !== old?.session)
          throw new Error('The Drive connection changed in another tab. Try again.');
        if (automaticSession && !previous?.reconnectOnOpen) throw new Error('Automatic reconnect is off.');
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
      setAutoReconnectFailed(false);
      notify('connected');
      await refresh();
      await sync();
    } catch (e) {
      if (!controller.signal.aborted) {
        if (automaticSession) setAutoReconnectFailed(true);
        else setMessage((e as Error).message);
      }
    } finally {
      clearTimeout(timeout);
      if (signing.current === controller) {
        signing.current = null;
        setPreview(null);
        setStage('closed');
      }
    }
  }, [refresh, sync]);
  useEffect(() => {
    let timer = 0;
    let cancelled = false;
    const safeRefresh = () => {
      void refresh().catch((e) => setMessage(e.message));
    };
    const resume = async (userGesture = false) => {
      if (cancelled || document.hidden || !navigator.onLine) return;
      await sync();
      const saved = binding.current;
      if (
        cancelled || session.current || signing.current || running.current || !clientId ||
        document.hidden || !navigator.onLine || !saved?.enabled || !saved.reconnectOnOpen
      ) return;
      // A real click can authorize a popup that a background poll could not open.
      const now = Date.now();
      if (now < (userGesture ? gestureReconnectAfter.current : reconnectAfter.current)) return;
      reconnectAfter.current = now + 60000;
      if (userGesture) gestureReconnectAfter.current = reconnectAfter.current;
      await connect(saved.account.email, saved.session);
    };
    const wake = () => {
      setOnline(navigator.onLine);
      void resume().catch((e) => setMessage(e.message));
    };
    const activity = (event: Event) => {
      if (!event.isTrusted || !binding.current?.reconnectOnOpen || signing.current) return;
      if (session.current && Date.now() < session.current.expires) return;
      void resume(true).catch((e) => setMessage(e.message));
    };
    const edited = () => {
      if (!binding.current) return;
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
    void refresh().then(() => { if (!cancelled) wake(); }).catch((e) => setMessage(e.message));
    const blocked = () => setMessage('Close older LoopMe tabs to finish updating browser storage.');
    window.addEventListener('loopme-storage-blocked', blocked);
    window.addEventListener('loopme-library-write', edited);
    window.addEventListener('storage', other);
    window.addEventListener('click', activity);
    window.addEventListener('keydown', activity);
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    document.addEventListener('visibilitychange', wake);
    const poll = window.setInterval(wake, 15000);
    return () => {
      window.removeEventListener('loopme-storage-blocked', blocked);
      cancelled = true;
      stop();
      clearTimeout(timer);
      clearInterval(poll);
      window.removeEventListener('loopme-library-write', edited);
      window.removeEventListener('storage', other);
      window.removeEventListener('click', activity);
      window.removeEventListener('keydown', activity);
      window.removeEventListener('focus', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [sync, refresh, connect]);
  async function setReconnectOnOpen(enabled: boolean) {
    setState((s) => s && { ...s, reconnectOnOpen: enabled });
    try {
      await store.update((s) => {
        if (!s?.enabled) throw new Error('Reconnect Google Drive to change this setting.');
        return { state: { ...s, reconnectOnOpen: enabled }, result: null };
      });
      notify('settings');
    } finally {
      await refresh();
    }
  }
  async function disconnect() {
    stop();
    await store.update((s) => {
      if (!s) throw new Error('No Drive account linked.');
      return { state: { ...s, enabled: false, reconnectOnOpen: false, session: crypto.randomUUID() }, result: null };
    });
    notify('off');
    setStage('closed');
    setMessage('');
    await refresh();
  }
  async function applyChoice(decisions: Decision[]) {
    if (!state || !session.current) throw new Error('Reconnect Google Drive to apply decisions.');
    await resolveMany(store, state.session, decisions);
    window.dispatchEvent(new Event('loopme-drive-applied'));
    notify('applied');
    await refresh();
    await sync();
  }
  const handle = (fn: () => Promise<unknown>) => void fn().catch((e) => setMessage(e.message));
  const active = !!session.current && state?.enabled;
  const conflicts = state?.conflicts.length ?? 0;
  const label = !state?.enabled
    ? 'Sync off'
    : !online
      ? 'Offline'
      : state?.recovery
        ? 'Review this device'
        : !active || message
          ? stage === 'connecting' ? 'Connecting' : 'Sync paused'
          : conflicts
            ? 'Review edits'
            : pending
              ? 'Saving'
              : state.lastSync
                ? 'Synced'
                : 'Connecting';
  useLayoutEffect(() => {
    const dropdown = panel.current;
    if (!anchor || !dropdown) return;
    function position() {
      if (!dropdown || !anchor) return;
      const rect = anchor.getBoundingClientRect();
      if (!anchor.isConnected || rect.bottom <= 0 || rect.top >= window.innerHeight) {
        dropdown.close();
        return;
      }
      const below = window.innerHeight - rect.bottom - 14;
      const above = rect.top - 14;
      const flip = below < dropdown.scrollHeight + 2 && above > below;
      dropdown.style.maxHeight = Math.max(0, flip ? above : below) + 'px';
      dropdown.style.top = flip ? 'auto' : rect.bottom + 6 + 'px';
      dropdown.style.bottom = flip ? window.innerHeight - rect.top + 6 + 'px' : 'auto';
      dropdown.style.left =
        Math.max(
          8,
          Math.min(
            rect.right - dropdown.offsetWidth,
            document.documentElement.clientWidth - dropdown.offsetWidth - 8,
          ),
        ) + 'px';
    }
    function dismiss(event: Event) {
      const target = event.target;
      if (target instanceof Node && !dropdown?.contains(target) && !anchor?.contains(target))
        dropdown?.close();
    }
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    observer.observe(dropdown);
    position();
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    window.addEventListener('hashchange', closePanel);
    function closePanel() {
      dropdown?.close();
    }
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('hashchange', closePanel);
    };
  }, [anchor]);

  function open(button: HTMLButtonElement) {
    if (panel.current?.open && anchor === button) {
      panel.current.close();
      return;
    }
    setAnchor(button);
    panel.current?.show();
    if (!active && !googleReady.current && stage === 'closed') handle(prepare);
  }
  function close() {
    if (panel.current?.open) return;
    setAnchor(null);
    approval.current?.(false);
    approval.current = null;
    if (signing.current && !session.current) {
      signing.current.abort();
      signing.current = null;
      setStage('closed');
    }
    setPreview(null);
  }
  return (
    <DriveContext.Provider
      value={
        clientId || state || message
          ? {
              label,
              connected: !!active && online,
              attention:
                !!state &&
                (label === 'Sync paused' || label === 'Offline' || !!state.recovery || !!conflicts),
              anchor,
              open,
            }
          : null
      }
    >
      <PracticeTools fallback={reviewing ? returnTo.current : recovering ? '#/library' : undefined} />
      {autoReconnectFailed && state?.enabled && state.reconnectOnOpen && !active && online && (
        <div className="drive-reconnect-notice">
          <span role="status">Drive couldn’t reconnect automatically.</span>
          <button type="button" aria-haspopup="dialog" aria-controls="drive-settings"
            onClick={(event) => open(event.currentTarget)}>Open sync settings</button>
        </div>
      )}
      {recovering ? (
        <RecoveryReview
          key={loadedRecovery?.revision}
          preview={loadedRecovery}
          account={state?.account.email ?? ''}
          error={message}
          journal={!!state?.recoveryImport}
          apply={finishReview}
          reload={loadReview}
        />
      ) : reviewing ? (
        <ConflictReview
          conflicts={state?.conflicts ?? []}
          active={!!active}
          message={message}
          apply={applyChoice}
        />
      ) : !needsLease || editorLease || !navigator.locks ? (
        children
      ) : (
        <p role="status">Opening library…</p>
      )}
      <dialog
        ref={panel}
        id="drive-settings"
        className="drive-panel"
        aria-labelledby="drive-title"
        onClose={close}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') {
            event.preventDefault();
            panel.current?.close();
            anchor?.focus({ preventScroll: true });
          }
        }}
      >
        <header>
          <CloudMark />
          <h2 id="drive-title">Google Drive sync</h2>
          <button
            className="drive-close"
            aria-label="Close sync settings"
            onClick={() => panel.current?.close()}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden="true"
            >
              <path d="m3 3 10 10M13 3 3 13" />
            </svg>
          </button>
        </header>
        {preview ? (
          <>
            <p>
              Connect this library to <strong>{preview.email}</strong>?
            </p>
            <p>
              {preview.videos} {preview.videos === 1 ? 'video' : 'videos'} and {preview.items}{' '}
              {preview.items === 1 ? 'passage' : 'passages'}
              {preview.lists
                ? ' and ' + preview.lists + ' practice ' + (preview.lists === 1 ? 'list' : 'lists')
                : ''}{' '}
              on this device.{' '}
              {preview.existing
                ? 'Your Drive library will be merged. You can review competing edits.'
                : 'New changes will sync to your Drive.'}
            </p>
            <button
              className="drive-primary"
              onClick={() => {
                approval.current?.(true);
                approval.current = null;
                setPreview(null);
              }}
            >
              Connect library
            </button>
          </>
        ) : (
          <>
            {state ? (
              <>
                <strong className="drive-state">
                  {label === 'Synced' ? 'Synced with Google Drive' : label}
                </strong>
                <p className="drive-account">{state.account.email}</p>
                <p>
                  {!state.enabled
                    ? 'Sync is off on this device. Your library is saved here.'
                    : !online
                      ? 'Changes will sync when you’re back online.'
                      : !active
                        ? stage === 'connecting'
                          ? 'Checking your Drive connection…'
                          : 'Reconnect to sync changes from this device.'
                        : state.lastSync
                          ? 'Last synced ' + new Date(state.lastSync).toLocaleString()
                          : 'First sync pending.'}
                  {pending > 0 &&
                    ' ' +
                      pending +
                      ' changed ' +
                      (pending === 1 ? 'record' : 'records') +
                      ' waiting to upload.'}
                </p>
              </>
            ) : (
              <p>
                Keep your saved loops, bookmarks and notes in sync across devices using your own
                Google Drive.
              </p>
            )}
            {!active && (
              <button
                className="drive-primary"
                disabled={stage === 'loading' || stage === 'connecting'}
                onClick={() => handle(googleReady.current ? () => connect(state?.account.email) : prepare)}
              >
                {stage === 'loading'
                  ? 'Loading Google sign-in…'
                  : stage === 'connecting'
                    ? 'Connecting…'
                    : state
                      ? 'Reconnect Google Drive'
                      : 'Connect Google Drive'}
              </button>
            )}
            {active && state?.recovery && (
              <button
                className="drive-primary"
                onClick={() =>
                  handle(async () => {
                    await flushEditors();
                    await loadReview();
                    panel.current?.close();
                    location.hash = '/sync/recover';
                  })
                }
              >
                Review local changes
              </button>
            )}
            {active && !state?.recovery && (
              <button
                disabled={busy}
                onClick={() => {
                  paused.current = false;
                  retryAt.current = 0;
                  handle(sync);
                }}
              >
                {busy ? 'Syncing…' : 'Sync now'}
              </button>
            )}
            {conflicts > 0 && !reviewing && (
              <button
                className="drive-primary"
                onClick={() => {
                  returnTo.current = location.hash;
                  panel.current?.close();
                  location.hash = '/sync/review';
                }}
              >
                Review changes ({conflicts})
              </button>
            )}
          </>
        )}
        {message && <p role="alert">{message}</p>}
        {state?.enabled && !preview && (
          <>
            <label className="drive-reconnect">
              <input
                type="checkbox"
                checked={!!state.reconnectOnOpen}
                onChange={(event) => {
                  const enabled = event.currentTarget.checked;
                  handle(() => setReconnectOnOpen(enabled));
                }}
              />
              <span>Reconnect automatically on this device</span>
            </label>
            <footer>
              <button
                aria-label="Disconnect Google Drive on this device"
                onClick={() => handle(disconnect)}
              >
                Disconnect
              </button>
              <small>Applies to this device</small>
            </footer>
          </>
        )}
        {state && !state.enabled && (
          <footer>
            <a href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">
              Manage Google account access
            </a>
          </footer>
        )}
      </dialog>
    </DriveContext.Provider>
  );
}
