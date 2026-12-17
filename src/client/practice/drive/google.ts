import { checksumOf, type PackStorage } from './packs';
import { emptyHead, parseHead, type Head, type Ledger, type BlobRef } from './generation';
import { digestText } from './checkpoint';
import { MAX_CHECKPOINT_BYTES, type CheckpointStorage } from './checkpoint';
import { namespace } from '../../../shared/deployment';
import { MAX_BYTES, editFileKind, validateBatch, type Batch } from './model';
import {
  replayOrder,
  type Account,
  type RemoteFile,
  type Transport,
  type SyncState,
} from './engine';

const ROOT = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const editKinds = new Set(['edits', 'list-edits', 'activity-edits', 'speed-edits', 'skip-edits', 'star-edits', 'score-edits']);
const inventoryKinds = [...editKinds, 'checkpoint', 'edit-pack'];
const scope = 'https://www.googleapis.com/auth/drive.file';
export const clientId: string = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '';
interface Token {
  access_token: string;
  expires_in: number;
  scope: string;
  error?: string;
}
interface GoogleAuth {
  initTokenClient(options: {
    client_id: string;
    scope: string;
    include_granted_scopes: false;
    login_hint?: string;
    callback: (token: Token) => void;
    error_callback: () => void;
  }): { requestAccessToken(options: { prompt: string }): void };
}
function oauth() {
  return (window as Window & { google?: { accounts: { oauth2: GoogleAuth } } }).google?.accounts
    .oauth2;
}
let loading: Promise<void> | undefined;
export function loadGoogle() {
  if (oauth()) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const failed = () => {
      window.clearTimeout(timeout);
      script.remove();
      loading = undefined;
      reject(new Error('Google sign-in could not load. Check your connection and retry.'));
    };
    const timeout = window.setTimeout(failed, 20000);
    script.src = 'https://accounts.google.com/gsi/client';
    script.onload = () => {
      window.clearTimeout(timeout);
      if (oauth()) resolve();
      else failed();
    };
    script.onerror = failed;
    document.head.appendChild(script);
  });
  return loading;
}
export function authorize(linkedEmail?: string, quiet = false) {
  let timeout: number;
  return new Promise<Token>((resolve, reject) => {
    const api = oauth();
    if (!api) {
      reject(new Error('Google sign-in is unavailable.'));
      return;
    }
    timeout = window.setTimeout(() => reject(new Error('Google sign-in timed out. Tap reconnect to try again.')), 120000);
    api
      .initTokenClient({
        client_id: clientId,
        login_hint: linkedEmail,
        scope,
        include_granted_scopes: false,
        callback: (t) =>
          t.access_token && t.scope.split(' ').includes(scope)
            ? resolve(t)
            : reject(new Error('Drive access was not granted.')),
        error_callback: () => reject(new Error('Google sign-in was closed or blocked.')),
      })
      .requestAccessToken({ prompt: quiet ? 'none' : linkedEmail ? '' : 'select_account' });
  }).finally(() => window.clearTimeout(timeout));
}

export class DriveError extends Error {
  constructor(
    public status: number,
    public retryable: boolean,
    message: string,
  ) {
    super(message);
  }
}
class MissingRevision extends Error {}
interface Entry {
  id: string;
  md5Checksum?: string;
  size?: string;
  trashed?: boolean;
  mimeType: string;
  appProperties?: {
    loopme?: string;
    kind?: string;
    digest?: string;
    count?: string;
    protocol?: string;
    compactHead?: string;
    rolling?: string;
  };
  ownedByMe?: boolean;
}
export class GoogleDrive implements Transport {
  readonly packs: PackStorage = {
    list: async () => (await this.accelerators('edit-pack')).map((file) => ({
      id: file.id, size: Number(file.size), count: Number(file.appProperties?.count), digest: file.appProperties?.digest ?? '',
    })),
    read: (id) => this.readText(id, MAX_BYTES),
    write: (id, text, digest, count) => this.upload(id, 'Library changes.json', 'edit-pack', text, { digest, count: String(count) }),
  };
  readonly checkpoints: CheckpointStorage = {
    listCheckpoints: async () =>
      (await this.accelerators('checkpoint'))
        .map((f) => ({
          id: f.id,
          digest: f.appProperties?.digest ?? '',
          count: Number(f.appProperties?.count),
          rolling: f.appProperties?.rolling === 'v1',
          size: Number(f.size),
        }))
        .filter((f) => Number.isSafeInteger(f.count) && f.count > 0),
    readCheckpoint: (id) => this.readText(id, MAX_CHECKPOINT_BYTES),
    writeCheckpoint: (id, text, digest, count) =>
      this.upload(id, 'Library checkpoint.json', 'checkpoint', text, {
        digest,
        count: String(count),
        rolling: 'v1',
      }),
    replaceCheckpoint: async (slot, text, digest, count) => {
      let metadata;
      try {
        metadata = await this.metadata(slot.id);
      } catch (error) {
        if (!(error instanceof MissingRevision)) throw error;
        // With no revision token, publish a new immutable copy. Never overwrite blindly.
        const id = await this.reserve();
        await this.upload(id, 'Library checkpoint.json', 'checkpoint', text, { digest, count: String(count) });
        return id;
      }
      const { file, revision } = metadata;
      const props = file.appProperties;
      if (!file.ownedByMe || file.trashed || props?.loopme !== await this.marker ||
          props?.kind !== 'checkpoint' || props.rolling !== 'v1' || props.digest !== slot.digest ||
          Number(props.count) >= count) throw new Error('Checkpoint changed. Retry maintenance.');
      await this.upload(slot.id, 'Library checkpoint.json', 'checkpoint', text,
        { digest, count: String(count), rolling: 'v1' }, revision);
    },
  };

  private probePassed = false;
  async openLedger(
    files: RemoteFile[],
    account: string,
    known: SyncState['known'] = {},
  ): Promise<Ledger | undefined> {
    const roots = [...this.cache.values()].filter(
      (f) => f.appProperties?.protocol === 'compact-v1',
    );
    if (roots.length > 1) throw new Error('Multiple Drive generation files found. Sync is paused.');
    const trial =
      import.meta.env.VITE_DRIVE_COMPACTION_TRIAL === 'true' &&
      namespace.endsWith('/drive-compact-trial/');
    if (!roots.length && !trial) return undefined;
    let target: string | undefined = roots[0]?.id;
    if (!target) {
      const folders = await this.entries('folder');
      if (!folders.length) return undefined;
      if (folders.length !== 1)
        throw new Error('Compact trial needs one LoopMe folder. Existing edits are retained.');
      const folder = await this.metadata(folders[0].id);
      target = folder.file.appProperties?.compactHead;
      if (!target) {
        const listed = new Map(files.map((f) => [f.id, f.checksum]));
        if (Object.entries(known).some(([id, k]) => listed.get(id) !== k.checksum))
          throw new Error('Restore missing or changed Drive history before migrating.');
        await this.verifyConditions();
        if (files.reduce((size, file) => size + file.size, 0) > 128 * 1024 * 1024)
          throw new Error('Library exceeds the migration limit.');
        const head = emptyHead(account);
        const entries = [];
        const refs = new Map<string, BlobRef>();
        for (const file of files) {
          const text = await this.readText(file.id, MAX_BYTES),
            batch = validateBatch(JSON.parse(text));
          entries.push({ file, batch });
          refs.set(file.id, { id: file.id, digest: await digestText(text) });
        }
        const seen = new Map<string, string>();
        for (const { file, batch } of replayOrder(entries, new Set())) {
          const ref = refs.get(file.id)!;
          if (seen.has(batch.id) && seen.get(batch.id) !== ref.digest)
            throw new Error('Conflicting legacy edits.');
          if (!seen.has(batch.id)) head.tail.push({ batch: batch.id, ref });
          seen.set(batch.id, ref.digest);
        }
        head.legacy = files.map(({ id, checksum }) => ({ id, checksum }));
        target = await this.reserve();
        await this.upload(
          target,
          'LoopMe library index (upgrade required).json',
          'compact-candidate',
          JSON.stringify(parseHead(head)),
          { protocol: 'compact-v1' },
        );
        const prepared = parseHead(JSON.parse((await this.versioned(target)).text));
        if (prepared.library !== head.library)
          throw new Error('Drive migration verification failed.');
        // Publish a single durable choice. A lost response is recovered by reading the folder.
        await this.patchProperties(folder.file.id, folder.revision, { compactHead: target });
      }
      const meta = await this.metadata(target);
      if (
        meta.file.trashed ||
        !meta.file.ownedByMe ||
        meta.file.appProperties?.loopme !== (await this.marker) ||
        meta.file.appProperties.protocol !== 'compact-v1'
      )
        throw new Error('Restore the missing LoopMe library index.');
      if (meta.file.appProperties.kind === 'compact-candidate')
        await this.patchProperties(target, meta.revision, { kind: 'edits' });
      await this.list();
    }
    const selected = target;
    const legacy = files.filter((file) => file.id !== selected);
    const verifyInventory = (head: Head) => {
      const frozen = new Map(head.legacy?.map((file) => [file.id, file.checksum]));
      if (
        frozen.size !== legacy.length ||
        legacy.some((file) => frozen.get(file.id) !== file.checksum)
      )
        throw new Error(
          'Legacy Drive edits changed after migration. Sync is paused and all source files are retained.',
        );
    };
    const trialInterval = Number(import.meta.env.VITE_DRIVE_COMPACTION_INTERVAL);
    const ledger: Ledger = {
      rolloverInterval:
        trial && Number.isInteger(trialInterval) && trialInterval >= 3 && trialInterval <= 256
          ? trialInterval
          : undefined,
      reserve: () => this.reserve(),
      load: async () => {
        const { text, revision } = await this.versioned(target);
        const head = parseHead(JSON.parse(text));
        verifyInventory(head);
        if (head.account !== account) throw new Error('Incorrect Drive account for this library.');
        return { head, revision };
      },
      swap: (revision, head) => this.replaceText(target, revision, JSON.stringify(parseHead(head))),
      put: async (text, fileId) => {
        if (new Blob([text]).size > MAX_CHECKPOINT_BYTES)
          throw new Error('Compact Drive file exceeds the supported size.');
        const digest = await digestText(text),
          id = fileId ?? (await this.reserve());
        await this.upload(id, 'LoopMe sync data.json', 'compact-data', text, { digest });
        return { id, digest };
      },
      get: (ref) => this.readText(ref.id, MAX_CHECKPOINT_BYTES),
      canRetire: trial && import.meta.env.VITE_DRIVE_COMPACTION_CLEANUP === 'true',
      trash: async (ref) => {
        await this.verifyConditions();
        await this.retireBlob(ref);
      },
    };
    return ledger;
  }
  private async patchProperties(
    id: string,
    revision: string,
    appProperties: Record<string, string>,
  ) {
    await this.request(ROOT + '/files/' + encodeURIComponent(id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'If-Match': revision },
      body: JSON.stringify({ appProperties }),
    });
  }
  private async versioned(id: string) {
    const r = await this.request(ROOT + '/files/' + encodeURIComponent(id) + '?alt=media', {
      cache: 'no-store',
    });
    const revision = r.headers.get('etag');
    if (!revision || revision.startsWith('W/'))
      throw new Error('Drive did not expose a strong file revision. Compact sync is unavailable.');
    return { text: await this.boundedText(r, MAX_CHECKPOINT_BYTES), revision };
  }
  private async replaceText(id: string, revision: string, text: string) {
    if (new Blob([text]).size > MAX_CHECKPOINT_BYTES)
      throw new Error('Drive index exceeds the supported size.');
    await this.request(UPLOAD + '/' + encodeURIComponent(id) + '?uploadType=media', {
      method: 'PATCH',
      headers: { 'If-Match': revision, 'Content-Type': 'application/json' },
      body: text,
    });
  }
  private async verifyConditions() {
    if (this.probePassed) return;
    const id = await this.reserve();
    await this.upload(id, 'LoopMe revision check.json', 'probe', '{}', {});
    try {
      const first = await this.versioned(id);
      const outcomes = await Promise.allSettled(
        ['one', 'two'].map((value) => this.replaceText(id, first.revision, JSON.stringify(value))),
      );
      const stale = (reason: unknown) => reason instanceof DriveError && reason.status === 412;
      if (
        outcomes.filter((r) => r.status === 'fulfilled').length !== 1 ||
        !outcomes.some((r) => r.status === 'rejected' && stale(r.reason))
      )
        throw new Error(
          'Drive could not guarantee exclusive updates. Compact sync is unavailable.',
        );
      const current = await this.metadata(id);
      await this.request(ROOT + '/files/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'If-Match': current.revision },
        body: JSON.stringify({ name: 'Completed LoopMe revision check.json' }),
      });
      const result = await Promise.allSettled([
        this.request(ROOT + '/files/' + encodeURIComponent(id), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'If-Match': current.revision },
          body: JSON.stringify({ trashed: true }),
        }),
      ]);
      if (result[0].status !== 'rejected' || !stale(result[0].reason))
        throw new Error('Drive could not guarantee safe file retirement.');
      this.probePassed = true;
    } finally {
      // This ID was reserved exclusively for this disposable capability test.
      await this.request(ROOT + '/files/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      });
    }
  }
  private async metadata(id: string) {
    const r = await this.request(
      ROOT + '/files/' + encodeURIComponent(id) + '?fields=id,trashed,ownedByMe,appProperties',
      { cache: 'no-store' },
    );
    const revision = r.headers.get('etag');
    if (!revision || revision.startsWith('W/'))
      throw new MissingRevision('Drive did not expose a strong metadata revision.');
    return { revision, file: (await r.json()) as Entry };
  }
  private async retireBlob(ref: BlobRef) {
    const meta = await this.metadata(ref.id).catch((error) => {
      if (error instanceof DriveError && error.status === 404) return undefined;
      throw error;
    });
    if (!meta) return;
    const { revision, file } = meta;
    if (
      !file.ownedByMe ||
      file.appProperties?.loopme !== (await this.marker) ||
      file.appProperties?.kind !== 'compact-data' ||
      file.appProperties.digest !== ref.digest
    )
      throw new Error('Drive cleanup identity check failed.');
    if (file.trashed) return;
    if ((await digestText(await this.readText(ref.id, MAX_CHECKPOINT_BYTES))) !== ref.digest)
      throw new Error('Drive cleanup content check failed.');
    await this.request(ROOT + '/files/' + encodeURIComponent(ref.id), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'If-Match': revision },
      body: JSON.stringify({ trashed: true }),
    });
  }
  private folder?: string;
  private cursor?: string;
  private cache = new Map<string, Entry>();
  private marker: Promise<string>;
  constructor(
    private token: string,
    private signal: AbortSignal,
  ) {
    this.marker = crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(location.origin + namespace))
      .then((hash) =>
        Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join(''),
      );
  }
  maintenanceTransport() {
    return new GoogleDrive(this.token, this.signal);
  }
  private async request(url: string, init: RequestInit = {}) {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(60000)]),
      headers: { ...init.headers, Authorization: 'Bearer ' + this.token },
    });
    if (response.ok) return response;
    const error = await response.json().catch(() => ({}));
    const detail = error?.error?.details?.find?.((d: { reason?: string } | null) => d?.reason);
    const reason = error?.error?.errors?.[0]?.reason ?? detail?.reason;
    const disabled =
      reason === 'accessNotConfigured' ||
      reason === 'SERVICE_DISABLED' ||
      detail?.reason === 'SERVICE_DISABLED';
    const retryable =
      response.status === 412 ||
      response.status === 429 ||
      response.status >= 500 ||
      ['rateLimitExceeded', 'userRateLimitExceeded'].includes(reason);
    const message =
      response.status === 401
        ? 'Reconnect Google Drive.'
        : reason === 'storageQuotaExceeded'
          ? 'Google Drive is full. Free space, then retry.'
          : retryable
            ? 'Google Drive is busy. Retrying automatically.'
            : disabled
              ? 'Enable the Google Drive API in the Google Cloud project that owns the LoopMe OAuth client, then retry.'
              : 'Google Drive returned ' +
                response.status +
                (reason ? ' (' + reason + ')' : '') +
                '. ' +
                (error?.error?.message || 'Check access and retry.');
    throw new DriveError(response.status, retryable, message);
  }
  async account(): Promise<Account> {
    const { user } = await (
      await this.request(ROOT + '/about?fields=user(permissionId,emailAddress)')
    ).json();
    if (!user?.permissionId) throw new Error('Could not identify this Google Drive account.');
    return { id: user.permissionId, email: user.emailAddress || 'Google Drive account' };
  }
  private async accelerators(kind: string) {
    if (!this.cursor) return this.entries(kind);
    return [...this.cache.values()].filter((entry) => entry.appProperties?.kind === kind && !entry.trashed);
  }
  private async entries(kind: string | string[]): Promise<Entry[]> {
    const kinds = Array.isArray(kind) ? kind : [kind];
    const filters = kinds.map((name) => "appProperties has { key='kind' and value='" + name + "' }");
    const q = "'me' in owners and appProperties has { key='loopme' and value='" +
      (await this.marker) + "' } and (" + filters.join(' or ') + ")" +
      (kind === 'checkpoint' || kind === 'edit-pack' ? ' and trashed = false' : '');
    const files: Entry[] = [];
    let page = '';
    do {
      const params = new URLSearchParams({
        q,
        spaces: 'drive',
        corpora: 'user',
        pageSize: '1000',
        fields:
          'nextPageToken,incompleteSearch,files(id,md5Checksum,size,trashed,mimeType,appProperties)',
      });
      if (page) params.set('pageToken', page);
      const result = await (await this.request(ROOT + '/files?' + params)).json();
      if (result.incompleteSearch) throw new Error('Incomplete Google Drive listing. Retry.');
      files.push(...result.files);
      page = result.nextPageToken;
      if (files.length > (Array.isArray(kind) ? 40000 : 20000)) throw new Error('Drive history exceeds the supported limit.');
    } while (page);
    if (files.some((f) => f.trashed && (kind === 'folder' || editKinds.has(f.appProperties?.kind ?? ''))))
      throw new Error('LoopMe history is in Drive trash. Restore it, then retry.');
    return files;
  }
  async list(): Promise<RemoteFile[]> {
    // Obtain the cursor before the initial scan so an edit made during pagination is replayed.
    if (!this.cursor) {
      const { startPageToken } = await (
        await this.request(ROOT + '/changes/startPageToken')
      ).json();
      if (!startPageToken) throw new Error('Google Drive did not return a changes cursor.');
      const files = await this.entries(inventoryKinds);
      this.cache = new Map(files.map((f) => [f.id, f]));
      this.cursor = startPageToken;
    }
    let cursor = this.cursor,
      marker = await this.marker;
    const cache = new Map(this.cache);
    for (;;) {
      const params = new URLSearchParams({
        pageToken: cursor!,
        spaces: 'drive',
        pageSize: '1000',
        fields:
          'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,md5Checksum,size,trashed,mimeType,appProperties,ownedByMe))',
      });
      let response;
      try {
        response = await this.request(ROOT + '/changes?' + params);
      } catch (e) {
        if (e instanceof DriveError && e.status === 410) this.cursor = undefined;
        throw e;
      }
      const page = await response.json();
      for (const change of page.changes) {
        const f: Entry | undefined = change.file;
        if (!f || change.removed || f.appProperties?.loopme !== marker || !f.ownedByMe)
          cache.delete(change.fileId);
        else if (inventoryKinds.includes(f.appProperties.kind ?? '')) cache.set(change.fileId, f);
        else {
          cache.delete(change.fileId);
          if (f.appProperties.kind === 'folder' && f.trashed)
            throw new Error('Restore the LoopMe folder from Drive trash.');
        }
      }
      if (cache.size > 40000) throw new Error('Drive history exceeds the supported limit.');
      if (page.newStartPageToken) {
        this.cache = cache;
        this.cursor = page.newStartPageToken;
        break;
      }
      if (!page.nextPageToken || page.nextPageToken === cursor)
        throw new Error('Incomplete Google Drive change listing.');
      cursor = page.nextPageToken;
    }
    const edits = [...cache.values()].filter((entry) => editKinds.has(entry.appProperties?.kind ?? ''));
    if (edits.length > 20000) throw new Error('Drive history exceeds the supported limit.');
    return edits.map((f) => {
      if (f.trashed) throw new Error('LoopMe history is in Drive trash. Restore it, then retry.');
      if (!f.md5Checksum || !f.size || f.mimeType !== 'application/json')
        throw new Error('Invalid Drive history file.');
      return { id: f.id, checksum: f.md5Checksum, size: Number(f.size) };
    });
  }
  async lookupEdit(id: string, kind: string): Promise<RemoteFile> {
    const fields = 'id,ownedByMe,trashed,mimeType,appProperties,size,md5Checksum';
    const response = await this.request(ROOT + '/files/' + encodeURIComponent(id) + '?fields=' + fields,
      { cache: 'no-store' });
    const file: Entry = await response.json();
    const size = Number(file.size);
    if (file.id !== id || !file.ownedByMe || file.trashed || file.mimeType !== 'application/json' ||
        file.appProperties?.loopme !== await this.marker || file.appProperties?.kind !== kind ||
        !editKinds.has(kind) || !Number.isSafeInteger(size) || size <= 0 || !file.md5Checksum)
      throw new Error('Drive could not verify the saved history file. Check Drive and retry.');
    return { id, checksum: file.md5Checksum, size };
  }
  async reserve(): Promise<string> {
    const { ids } = await (
      await this.request(ROOT + '/files/generateIds?count=1&space=drive')
    ).json();
    if (!ids?.[0]) throw new Error('Could not reserve a Drive file.');
    return ids[0];
  }
  private async folderId() {
    if (this.folder) return this.folder;
    const folders = await this.entries('folder');
    // Concurrent first connections may create sibling folders. Discovery includes edits in both.
    if (folders.length) return (this.folder = folders.map((f) => f.id).sort()[0]);
    const data = {
      name: 'LoopMe Library',
      mimeType: 'application/vnd.google-apps.folder',
      appProperties: { loopme: await this.marker, kind: 'folder' },
    };
    const result = await (
      await this.request(ROOT + '/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
    ).json();
    return (this.folder = String(result.id));
  }
  private async readText(id: string, limit: number) {
    const res = await this.request(ROOT + '/files/' + encodeURIComponent(id) + '?alt=media');
    return this.boundedText(res, limit);
  }
  private async boundedText(res: Response, limit: number) {
    if (Number(res.headers.get('Content-Length')) > limit)
      throw new Error('Drive change file too large.');
    const stream = res.body?.getReader();
    if (!stream) throw new Error('Empty Drive response.');
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let bytes = 0;
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await stream.cancel();
        throw new Error('Drive change file too large.');
      }
      chunks.push(new Uint8Array(value));
    }
    return new Blob(chunks).text();
  }
  async readVerified(file: RemoteFile) {
    const text = await this.readText(file.id, MAX_BYTES);
    const bytes = new TextEncoder().encode(text);
    if (bytes.length !== file.size || checksumOf(bytes) !== file.checksum)
      throw new Error('Drive file changed during download. Retry sync.');
    return validateBatch(JSON.parse(text));
  }
  async read(id: string) {
    return validateBatch(JSON.parse(await this.readText(id, MAX_BYTES)));
  }
  async create(id: string, batch: Batch) {
    return this.upload(
      id,
      'Changes ' + batch.id + '.json',
      editFileKind(batch.writes[0].key),
      JSON.stringify(batch),
      {},
    );
  }
  private async upload(
    id: string,
    name: string,
    kind: string,
    text: string,
    props: Record<string, string>,
    revision?: string,
  ) {
    const boundary = 'loopme_' + crypto.randomUUID();
    const metadata = {
      ...(revision ? {} : { id, parents: [await this.folderId()] }),
      name,
      mimeType: 'application/json',
      appProperties: { loopme: await this.marker, kind, ...props },
    };
    const body =
      '--' +
      boundary +
      '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) +
      '\r\n--' +
      boundary +
      '\r\nContent-Type: application/json\r\n\r\n' +
      text +
      '\r\n--' +
      boundary +
      '--';
    try {
      await this.request(UPLOAD + (revision ? '/' + encodeURIComponent(id) : '') + '?uploadType=multipart', {
        method: revision ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'multipart/related; boundary=' + boundary, ...(revision && { 'If-Match': revision }) },
        body,
      });
    } catch (e) {
      if (revision || !(e instanceof DriveError && e.status === 409)) throw e;
    } // engine verifies the bytes on retry
  }
}
