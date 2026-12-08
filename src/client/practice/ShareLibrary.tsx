import { useEffect, useMemo, useState } from 'react';
import { assemble, exportBackup, mergeShare, previewShare, type Backup, type SharePreview, type ShareChoice } from './api';
import { libraryLink, readLibraryLink } from './shareLink';
import { Brand } from './Brand';
import { useThemeAttrs } from './theme';
import { fmtTime, type PracticeVideo } from '../../shared/practice';

export function CopyLibraryLink({ videoId }: { videoId?: string }) {
  const [message, setMessage] = useState('');
  const [manual, setManual] = useState('');
  async function copy() {
    setManual('');
    setMessage('');
    try {
      const backup = await exportBackup();
      if (videoId) {
        backup.videos = backup.videos.filter(v => v.videoId === videoId);
        backup.items = backup.items.filter(i => i.videoId === videoId);
      }
      if (!backup.videos.length) { setMessage('Your library is empty.'); return; }
      const link = await libraryLink(backup, videoId ? 'video' : 'library');
      try {
        await navigator.clipboard.writeText(link);
        setMessage(videoId ? 'Link copied. Anyone with the link can practice these passages.' : 'Link copied. Open it on your other device to review the import.');
      } catch {
        setManual(link);
        setMessage('Select and copy the link below.');
      }
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Could not create the link.'); }
  }
  return <>
    <button onClick={() => void copy()}>{videoId ? 'Copy video loops link' : 'Copy library link'}</button>
    <p className="pr-fine">Anyone with the link can read the included loops, bookmarks and notes.</p>
    {message && <p role="status">{message}</p>}
    {manual && <input aria-label="Library share link" readOnly value={manual} onFocus={e => e.target.select()} />}
  </>;
}

export function SharedLibrary({ route, renderVideo }: {
  route: string;
  renderVideo: (video: PracticeVideo, actions: React.ReactNode) => React.ReactNode;
}) {
  const attrs = useThemeAttrs();
  const [backup, setBackup] = useState<Backup>();
  const [review, setReview] = useState<SharePreview>();
  const [choosing, setChoosing] = useState(false);
  const snapshot = useMemo(() => backup?.videos.length === 1 && route[2] === '1'
    ? assemble(backup.videos[0], backup.items) : undefined, [backup, route]);
  const [choices, setChoices] = useState<ShareChoice[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    async function load() {
      const backup = await readLibraryLink(route);
      if (!active) return;
      setBackup(backup);
      try {
        const review = await previewShare(backup);
        if (active) setReview(review);
      } catch {
        if (active) setMessage('Your library is unavailable. Allow browser site storage to save this share.');
      }
    }
    load().catch(() => { if (active) setMessage('Could not read this shared library. Ask for a fresh link or a JSON backup, and check that browser storage is available.'); });
    return () => { active = false; };
  }, [route]);
  async function apply() {
    if (!backup || !review || busy) return;
    setBusy(true);
    try {
      const result = await mergeShare(backup, review, choices);
      if (result.refreshed) {
        setReview(result.refreshed);
        setChoices([]);
        setMessage('Your library changed. Review the updated preview before adding.');
      } else if (location.hash === route) {
        location.replace(snapshot ? '#/video/' + snapshot.videoId : '#/');
      }
    } catch { setMessage('Could not save the import. Check available browser storage and try again.'); }
    finally { setBusy(false); }
  }
  const loops = review?.items.filter(i => i.endMs !== null).length ?? 0;
  const conflictFields = review?.conflicts.map(({ local, shared }, index) =>
          <fieldset key={JSON.stringify([local.videoId, local.id])}>
            <legend>{backup?.videos.find(v => v.videoId === local.videoId)?.title || local.videoId}</legend>
            {[local, shared].map((item, n) => <p key={n}><strong>{n ? 'Shared' : 'Local'} · {item.name}</strong><br />
              {fmtTime(item.startMs, true)}{item.endMs !== null && ' – ' + fmtTime(item.endMs, true)}
              {item.tags?.map(t => ' #' + t).join('')}{item.notes && ' · ' + item.notes}</p>)}
            <label>Version to save <select value={choices[index] ?? 'local'} onChange={e => {
              const next = choices.slice(); next[index] = e.target.value as ShareChoice; setChoices(next);
            }}><option value="local">Keep local version</option><option value="shared">Use shared version</option><option value="both">Keep both</option></select></label>
          </fieldset>);
  if (snapshot) {
    const hasChanges = review && (review.videos.length || review.items.length || review.conflicts.length);
    return renderVideo(snapshot, <section className="pr-shared-video" aria-label="Shared video">
      <strong>Shared video</strong>
      {review && (hasChanges ? <button className="pr-primary" disabled={busy} onClick={() => {
        if (review.conflicts.length && !choosing) setChoosing(true);
        else void apply();
      }}>{choosing ? 'Save selected versions' : review.videos.length ? 'Add to my library' : 'Update my library'}</button>
        : <a href={'#/video/' + snapshot.videoId}>Open my library copy →</a>)}
      {choosing && conflictFields}
      {message && <p role="status">{message}</p>}
    </section>);
  }
  return <main className="pr pr-landing" {...attrs}>
    <header className="pr-top"><Brand /></header>
    <section className="pr-libcard pr-share-review">
      <h1>{backup || message ? 'Shared library' : 'Opening shared link…'}</h1>
      {!review && !message && <p>Reading link…</p>}
      {review && <>
        <p>{loops} new loops · {review.items.length - loops} new bookmarks · {review.saved} already saved</p>
        <p className="pr-fine">{review.videos.length} new videos. Existing videos keep their local settings and video tags.</p>
        {conflictFields}
        {!!(review.videos.length || review.items.length || review.conflicts.length) &&
          <button className="pr-primary" disabled={busy} onClick={() => void apply()}>Add to my library</button>}
      </>}
      {message && <p role="status">{message}</p>}
      <a href="#/">Back to home</a>
    </section>
  </main>;
}
