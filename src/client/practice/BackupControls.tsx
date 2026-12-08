import { useRef, useState } from 'react';
import { exportBackup, importBackupFile } from './api';

import { CopyLibraryLink } from './ShareLibrary';

export function BackupControls({ onRestore }: { onRestore: () => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('');
  const fail = (e: Error) => setMessage('Backup failed. Check the file and browser storage permissions. ' + e.message);
  async function download() {
    const data = await exportBackup();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)], { type: 'application/json' }));
    a.download = 'loopme-backup.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  async function restore(f: File) {
    const result = await importBackupFile(f, conflicts =>
      window.confirm('Replace these differing local records?\n\n' + conflicts.join('\n')));
    setMessage(result ? `Restored ${result.videos} videos and ${result.items} items.` : 'Import cancelled.');
    if (result) onRestore();
  }
  return <section className="pr-backup" aria-labelledby="pr-backup-h"><h2 id="pr-backup-h">Share &amp; backup</h2>
    {import.meta.env.VITE_GOOGLE_CLIENT_ID && <button onClick={() => document.getElementById('drive-sync')?.focus()}>Google Drive sync settings</button>}
    <div className="pr-share-link"><CopyLibraryLink /></div>
    <div className="pr-backup-files">
    <button onClick={() => void download().catch(fail)}>Export file</button>{' '}
    <button onClick={() => file.current?.click()}>Import file</button>
    </div>
    <input ref={file} type="file" accept=".json,application/json" hidden onChange={e => {
      const selected = e.target.files?.[0]; e.target.value = ''; if (selected) void restore(selected).catch(fail);
    }} />{message && <p role="status">{message}</p>}</section>;
}
