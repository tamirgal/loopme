import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fmtTime, recallOrder, type PracticeVideo } from '../../shared/practice';
import { libraryBackup, practiceApi } from './api';
import { libraryLink } from './shareLink';

export function ShareIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 15V3m-4 4 4-4 4 4M7 10H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2" />
  </svg>;
}

function videoPayload({ loops, ...video }: PracticeVideo, selected: string[], includeScore = true) {
  const ids = new Set(selected);
  const included = recallOrder(loops).filter(loop => ids.has(loop.id));
  const first = included[0];
  return libraryBackup([{ ...video, lastLoopId: first?.id ?? null,
    lastPositionMs: first?.startMs ?? 0, range: { startMs: first?.startMs ?? null,
      endMs: first?.endMs ?? null, enabled: first?.endMs != null } }],
    included.map(({ starred: _, score, ...loop }) => ({ ...loop, score: includeScore ? score : undefined, videoId: video.videoId })), []);
}

type Props = { videoId: string; compact?: boolean; passageActions?: boolean; actionLabel?: string; video?: PracticeVideo; passage?: { id: string; name: string } };

export function ShareButton(props: Props) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const { passage } = props;
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function quickCopy(button: HTMLButtonElement) {
    if (!passage || busy) return;
    setBusy(true);
    setCopied(false);
    const surface = button.closest<HTMLElement>('.pr') ?? document.body;
    async function makeLink(id: string) {
      const record = props.video ?? await practiceApi.video(props.videoId);
      if (!record.loops.some(loop => loop.id === id)) throw new Error('This passage was removed.');
      return libraryLink(videoPayload(record, [id]), 'video');
    }
    try {
      const link = makeLink(passage.id);
      // Start the clipboard write during the click, while the link is being compressed.
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': link.then(url => new Blob([url], { type: 'text/plain' })),
        })]);
      } else {
        const url = await link;
        await navigator.clipboard.writeText(url);
      }
      setCopied(true);
    } catch {
      setHost(surface);
    } finally {
      setBusy(false);
    }
  }
  const moreLabel = 'Select more passages' + (passage ? ' with ' + passage.name : '');
  const quickLabel = 'Copy link to ' + (props.actionLabel ?? passage?.name ?? 'video');
  return <>
    {passage ? <span className="pr-quick-share" role="group" aria-label={'Sharing options for ' + passage.name}>
      <button type="button" className={'pr-share-button ' + ((props.passageActions || props.actionLabel) && !props.compact ? 'pr-quick-labeled' : 'icon')} aria-label={quickLabel} title={quickLabel}
        aria-busy={busy} disabled={busy} onClick={e => void quickCopy(e.currentTarget)}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {copied ? <path d="m4 12 5 5L20 6" /> : <><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v10a1 1 0 0 0 1 1h1" /></>}
        </svg>{(props.passageActions || props.actionLabel) && !props.compact && 'Copy link'}
      </button>
      {!props.passageActions && <button type="button" className="pr-share-more" aria-label={moreLabel} title={moreLabel} aria-haspopup="dialog"
        onClick={e => setHost(e.currentTarget.closest<HTMLElement>('.pr') ?? document.body)}>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 6 5 5 5-5" /></svg>
      </button>}
      <span className="pr-share-feedback" role="status">{copied && 'Link copied'}</span>
    </span> : <button type="button" className={props.compact ? 'pr-share-button icon' : 'pr-share-button'} aria-label="Share video" title="Share video" aria-haspopup="dialog"
      onClick={e => setHost(e.currentTarget.closest<HTMLElement>('.pr') ?? document.body)}><ShareIcon />{!props.compact && 'Share video'}</button>}
    {host && createPortal(<ShareDialog {...props} close={() => setHost(null)} />, host)}
  </>;
}

function ShareDialog({ videoId, video, passage, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [source, setSource] = useState<PracticeVideo>();
  const [includeScore, setIncludeScore] = useState(true);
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
    libraryLink(videoPayload(source, selected, includeScore), 'video').then(link => {
      if (active) setResult({ link });
    }, error => { if (active) setResult({ message: error.message }); });
    return () => { active = false; };
  }, [source, selected, includeScore]);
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
    {source?.loops.some(l => selected.includes(l.id) && l.score?.length) && <label><input type="checkbox" checked={includeScore}
      onChange={e => { setResult({}); setIncludeScore(e.target.checked); }}/> Include score</label>}
    <p className="pr-fine">{selected.length ? 'Anyone with the link can read the selected passages, notes and tags' + (includeScore && source?.loops.some(l => selected.includes(l.id) && l.score?.length) ? ', including their scores.' : '.') : 'The link includes the video and its tags.'}</p>
    <footer><button className="pr-primary" disabled={!result.link} onClick={copy}>Copy link</button>
      {typeof navigator.share === 'function' && <button disabled={!result.link} onClick={share}><ShareIcon /> Share…</button>}</footer>
    <div role="status">{result.message || feedback}</div>
    {manual && <input autoFocus aria-label="Video share link" readOnly value={result.link} onFocus={e => e.target.select()} />}
  </dialog>;
}
