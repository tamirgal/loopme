import { namespace } from '../../../shared/deployment';
import { MAX_BYTES, validateBatch, type Batch } from './model';
import type { Account, RemoteFile, Transport } from './engine';

const ROOT = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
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
  return (window as Window & { google?: { accounts: { oauth2: GoogleAuth } } }).google?.accounts.oauth2;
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
export function authorize(linkedEmail?: string) {
  return new Promise<Token>((resolve, reject) => {
    const api = oauth();
    if (!api) {
      reject(new Error('Google sign-in is unavailable.'));
      return;
    }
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
      .requestAccessToken({ prompt: linkedEmail ? '' : 'select_account' });
  });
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
interface Entry {
  id: string;
  md5Checksum?: string;
  size?: string;
  trashed?: boolean;
  mimeType: string;
  appProperties?: { loopme?: string; kind?: string };
  ownedByMe?: boolean;
}
export class GoogleDrive implements Transport {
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
  private async request(url: string, init: RequestInit = {}) {
    const response = await fetch(url, {
      ...init,
      signal: this.signal,
      headers: { ...init.headers, Authorization: 'Bearer ' + this.token },
    });
    if (response.ok) return response;
    const error = await response.json().catch(() => ({}));
    const detail = error?.error?.details?.find?.((d: { reason?: string } | null) => d?.reason);
    const reason = error?.error?.errors?.[0]?.reason ?? detail?.reason;
    const disabled = reason === 'accessNotConfigured' || reason === 'SERVICE_DISABLED' || detail?.reason === 'SERVICE_DISABLED';
    const retryable =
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
              : 'Google Drive returned ' + response.status + (reason ? ' (' + reason + ')' : '') +
                '. ' + (error?.error?.message || 'Check access and retry.');
    throw new DriveError(response.status, retryable, message);
  }
  async account(): Promise<Account> {
    const { user } = await (
      await this.request(ROOT + '/about?fields=user(permissionId,emailAddress)')
    ).json();
    if (!user?.permissionId) throw new Error('Could not identify this Google Drive account.');
    return { id: user.permissionId, email: user.emailAddress || 'Google Drive account' };
  }
  private async entries(kind: string): Promise<Entry[]> {
    const q =
      "'me' in owners and appProperties has { key='loopme' and value='" +
      (await this.marker) +
      "' } and appProperties has { key='kind' and value='" +
      kind +
      "' }";
    const files: Entry[] = [];
    let page = '';
    do {
      const params = new URLSearchParams({
        q,
        spaces: 'drive',
        corpora: 'user',
        pageSize: '1000',
        fields: 'nextPageToken,incompleteSearch,files(id,md5Checksum,size,trashed,mimeType)',
      });
      if (page) params.set('pageToken', page);
      const result = await (await this.request(ROOT + '/files?' + params)).json();
      if (result.incompleteSearch) throw new Error('Incomplete Google Drive listing. Retry.');
      files.push(...result.files);
      page = result.nextPageToken;
      if (files.length > 20000) throw new Error('Drive history exceeds the supported limit.');
    } while (page);
    if (files.some((f) => f.trashed))
      throw new Error('LoopMe history is in Drive trash. Restore it, then retry.');
    return files;
  }
  async list(): Promise<RemoteFile[]> {
    // Obtain the cursor before the initial scan so an edit made during pagination is replayed.
    if (!this.cursor) {
      const { startPageToken } = await (await this.request(ROOT + '/changes/startPageToken')).json();
      if (!startPageToken) throw new Error('Google Drive did not return a changes cursor.');
      const files = await this.entries('edits');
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
        else if (f.appProperties.kind === 'edits') cache.set(change.fileId, f);
        else if (f.appProperties.kind === 'folder' && f.trashed)
          throw new Error('Restore the LoopMe folder from Drive trash.');
      }
      if (cache.size > 20000) throw new Error('Drive history exceeds the supported limit.');
      if (page.newStartPageToken) {
        this.cache = cache;
        this.cursor = page.newStartPageToken;
        break;
      }
      if (!page.nextPageToken || page.nextPageToken === cursor)
        throw new Error('Incomplete Google Drive change listing.');
      cursor = page.nextPageToken;
    }
    return [...cache.values()].map((f) => {
      if (f.trashed) throw new Error('LoopMe history is in Drive trash. Restore it, then retry.');
      if (!f.md5Checksum || !f.size || f.mimeType !== 'application/json')
        throw new Error('Invalid Drive history file.');
      return { id: f.id, checksum: f.md5Checksum, size: Number(f.size) };
    });
  }
  async reserve(): Promise<string> {
    const { ids } = await (await this.request(ROOT + '/files/generateIds?count=1&space=drive')).json();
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
  async read(id: string) {
    const res = await this.request(ROOT + '/files/' + encodeURIComponent(id) + '?alt=media');
    if (Number(res.headers.get('Content-Length')) > MAX_BYTES)
      throw new Error('Drive change file too large.');
    const stream = res.body?.getReader();
    if (!stream) throw new Error('Empty Drive response.');
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let bytes = 0;
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) {
        await stream.cancel();
        throw new Error('Drive change file too large.');
      }
      chunks.push(new Uint8Array(value));
    }
    return validateBatch(JSON.parse(await new Blob(chunks).text()));
  }
  async create(id: string, batch: Batch) {
    const boundary = 'loopme_' + crypto.randomUUID();
    const metadata = {
      id,
      name: 'Changes ' + batch.id + '.json',
      parents: [await this.folderId()],
      mimeType: 'application/json',
      appProperties: { loopme: await this.marker, kind: 'edits' },
    };
    const body =
      '--' +
      boundary +
      '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) +
      '\r\n--' +
      boundary +
      '\r\nContent-Type: application/json\r\n\r\n' +
      JSON.stringify(batch) +
      '\r\n--' +
      boundary +
      '--';
    try {
      await this.request(UPLOAD + '?uploadType=multipart', {
        method: 'POST',
        headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
        body,
      });
    } catch (e) {
      if (!(e instanceof DriveError && e.status === 409)) throw e;
    } // engine verifies the bytes on retry
  }
}
