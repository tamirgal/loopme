import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fmtTime, recallOrder, type PracticeVideo } from '../../shared/practice';
import { practiceApi, type Backup } from './api';
import { libraryLink } from './shareLink';

export function ShareIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 15V3m-4 4 4-4 4 4M7 10H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2" />
  </svg>;
}

function videoPayload({ loops, ...video }: PracticeVideo, selected: string[]): Backup {
  const ids = new Set(selected);
  const included = recallOrder(loops).filter(loop => ids.has(loop.id));
  const first = included[0];
  return { format: 'LoopMe', version: 1, videos: [{ ...video, lastLoopId: first?.id ?? null,
    lastPositionMs: first?.startMs ?? 0, range: { startMs: first?.startMs ?? null,
      endMs: first?.endMs ?? null, enabled: first?.endMs != null } }],
    items: included.map(loop => ({ ...loop, videoId: video.videoId })) };
}

type Props = { videoId: string; video?: PracticeVideo; passage?: { id: string; name: string } };

export function ShareButton(props: Props) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const label = props.passage ? 'Share ' + props.passage.name : 'Share video';
  return <>
    <button type="button" className={'pr-share-button' + (props.passage ? ' icon' : '')} aria-label={label} title={label}
      aria-haspopup="dialog" onClick={e => setHost(e.currentTarget.closest<HTMLElement>('.pr') ?? document.body)}><ShareIcon />{!props.passage && 'Share video'}</button>
    {host && createPortal(<ShareDialog {...props} close={() => setHost(null)} />, host)}
  </>;
}

function ShareDialog({ videoId, video, passage, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [source, setSource] = useState<PracticeVideo>();
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<{ link?: string; message?: string }>({});
  const [feedback, setFeedback] = useState('');
  const [manual, setManual] = useState(false);
  // Freeze the practice session at the moment the share sheet opens.
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let active = true;
    (video ? Promise.resolve(video) : practiceApi.video(videoId)).then(record => {
      if (!active) return;
      if (passage && !record.loops.some(loop => loop.id === passage.id)) throw new Error('This passage was removed.');
      setSelected(passage ? [passage.id] : record.loops.map(loop => loop.id));
      setSource(record);
    }).catch(error => { if (active) setResult({ message: error.message }); });
    return () => { active = false; el.close(); };
  }, []);
  useEffect(() => {
    if (!source) return;
    let active = true;
    libraryLink(videoPayload(source, selected), 'video').then(link => {
      if (active) setResult({ link });
    }, error => { if (active) setResult({ message: error.message }); });
    return () => { active = false; };
  }, [source, selected]);
  function choose(ids: string[]) {
    setResult({}); setFeedback(''); setManual(false); setSelected(ids);
  }
  async function copy() {
    if (!result.link) return;
    try { await navigator.clipboard.writeText(result.link); setFeedback('Link copied'); }
    catch { setManual(true); setFeedback('Select and copy your link.'); }
  }
  async function share() {
    try { await navigator.share({ title: source?.title || 'LoopMe', url: result.link }); }
    catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) setFeedback('Use Copy link to share this video.'); }
  }
  return <dialog ref={dialog} className="pr-share-dialog" aria-labelledby={heading} onCancel={close} onKeyDown={e => e.stopPropagation()}>
    <header><h2 id={heading}>Share video</h2><button type="button" className="pr-share-close" onClick={close} aria-label="Close sharing">×</button></header>
    <p className="pr-share-source">{source?.title || videoId}</p>
    {!!source?.loops.length && <>
      <div className="pr-share-count"><strong>Include passages ({selected.length})</strong>
        <button type="button" className="pr-linkbtn" onClick={() => choose(selected.length === source.loops.length ? [] : source.loops.map(l => l.id))}>
          {selected.length === source.loops.length ? 'Clear all' : 'Select all'}</button></div>
      <div className="pr-share-options">{recallOrder(source.loops).map(loop =>
        <label key={loop.id}><input type="checkbox" checked={selected.includes(loop.id)} onChange={e => choose(e.target.checked ? [...selected, loop.id] : selected.filter(id => id !== loop.id))} />
          <span><strong>{loop.name}</strong><small>{fmtTime(loop.startMs, true)}{loop.endMs === null ? ' · Bookmark' : ' – ' + fmtTime(loop.endMs, true)}</small></span></label>)}</div>
    </>}
    <p className="pr-fine">{selected.length ? 'Anyone with the link can read the selected passages, notes and tags.' : 'The link includes the video and its tags.'}</p>
    <footer><button className="pr-primary" disabled={!result.link} onClick={copy}>Copy link</button>
      {typeof navigator.share === 'function' && <button disabled={!result.link} onClick={share}><ShareIcon /> Share…</button>}</footer>
    <div role="status">{result.message || feedback}</div>
    {manual && <input autoFocus aria-label="Video share link" readOnly value={result.link} onFocus={e => e.target.select()} />}
  </dialog>;
}
