import { useEffect, useId, useRef, useState } from 'react';
import { prepareScoreUpdate, scoreContext, scoreUpdateSchema, type ScoreTarget, type ScoreUpdate } from '../../shared/scoreTransfer';
import { fmtTime } from '../../shared/practice';
import { practiceApi } from './api';
import { useThemeAttrs } from './theme';
import { decodeShareBytes, encodeShareBytes } from './shareLink';

export async function scoreUpdateLink(update: ScoreUpdate) {
  const { payload, deflated } = await encodeShareBytes(new TextEncoder().encode(JSON.stringify(update)), 'This update is too large for a link. Use JSON import.');
  const url = new URL('.', document.baseURI).href + '#/score-import/' + (deflated ? 'z' : 's') + payload;
  if (url.length > 8000) throw new Error('This update is too large for a link. Use JSON import.');
  return url;
}
export async function readScoreUpdateLink(route: string) {
  const match = /^#\/score-import\/([zs])([A-Za-z0-9_-]+)$/.exec(route);
  if (!match) throw new Error('Invalid score import link.');
  return scoreUpdateSchema.parse(JSON.parse(new TextDecoder().decode(await decodeShareBytes(match[2], match[1] === 'z'))));
}

function Preview({ videoId, loop, update, apply, cancel }: {
  videoId: string; loop: ScoreTarget; update: ScoreUpdate;
  apply: (update: ScoreUpdate) => Promise<unknown>; cancel: () => void;
}) {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  let prepared;
  try { prepared = prepareScoreUpdate(videoId, loop, update); }
  catch (e) { return <div role="alert">{String(e)} <button onClick={cancel}>Cancel</button></div>; }
  const { score, changes } = prepared;
  const added = changes.filter(c => c.expected === null).length;
  const removed = changes.filter(c => c.change === null).length;
  const count = (label: string, total: number) => total + ' ' + label + (total === 1 ? '' : 's');
  return <div className="sc-transfer-preview">
    <h3>Review score update</h3>
    <p><strong>{loop.name}</strong> · {videoId}<br/>{fmtTime(loop.startMs, true)} – {fmtTime(loop.endMs!, true)}</p>
    <p>{count('note', score.filter(n => n.midi !== null).length)} · {count('bar', score.filter(n => n.bar).length)} · {count('chord', score.filter(n => n.cue?.kind === 'chord').length)} · {count('fingering', score.filter(n => n.string !== undefined).length)}</p>
    <p>{added} added · {changes.length - added - removed} edited · {removed} deleted</p>
    {update.operation === 'replace' && <p>Replace the complete existing score{!score.length ? ' with an empty score' : ''}.</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <div className="sc-transfer-actions">
      <button disabled={busy} onClick={cancel}>Cancel</button>
      <button disabled={busy} onClick={async () => {
        try { await navigator.clipboard.writeText(await scoreUpdateLink(update)); setNotice('Import link copied.'); } catch (e) { setError(String(e)); }
      }}>Copy import link</button>
      <button className="sc-transfer-apply" disabled={busy} onClick={async () => {
        setBusy(true); setError('');
        try { await apply(update); } catch (e) { setError(String(e)); } finally { setBusy(false); }
      }}>{busy ? 'Applying…' : changes.length ? 'Apply update' : 'Done'}</button>
    </div>
  </div>;
}

export function ScoreTransfer({ videoId, loop, apply }: {
  videoId: string; loop: ScoreTarget; apply: (update: ScoreUpdate) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [text, setText] = useState('');
  const [update, setUpdate] = useState<ScoreUpdate>();
  const [status, setStatus] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const context = () => JSON.stringify(scoreContext(videoId, loop), null, 2);
  function parse(value: string) {
    setStatus('');
    try { setUpdate(scoreUpdateSchema.parse(JSON.parse(value))); } catch (e) { setStatus(String(e)); }
  }
  function close() { setOpen(false); setImporting(false); setUpdate(undefined); setText(''); setStatus(''); trigger.current?.focus(); }
  return <>
    <button ref={trigger} type="button" className="sc-transfer-trigger" aria-controls={open ? panelId : undefined} aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>Score JSON</button>
    {open && <div id={panelId} className="sc-transfer-panel" onKeyDown={e => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    }}>
      {!importing && <div className="sc-transfer-actions">
        <button onClick={async () => {
          try { await navigator.clipboard.writeText(context()); setStatus('Score context copied.'); } catch (e) { setStatus(String(e)); }
        }}>Copy score context</button>
        <button onClick={() => {
          const url = URL.createObjectURL(new Blob([context()], { type: 'application/json' }));
          const a = document.createElement('a'); a.href = url; a.download = 'loopme-score-context.json'; a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}>Export score JSON</button>
        <button onClick={() => { setImporting(true); setStatus(''); }}>Import score JSON</button>
      </div>}
      {importing && !update && <>
        <label htmlFor="score-update-json">Paste score update JSON</label>
        <textarea id="score-update-json" value={text} onChange={e => setText(e.target.value)} rows={5}/>
        <div className="sc-transfer-actions">
          <button onClick={() => { setImporting(false); setStatus(''); }}>Back</button>
          <button onClick={() => file.current?.click()}>Choose JSON file</button>
          <button disabled={!text.trim()} onClick={() => parse(text)}>Review update</button>
        </div>
        <input ref={file} hidden type="file" accept=".json,application/json" onChange={async e => {
          const f = e.target.files?.[0]; e.target.value = ''; if (f) try { parse(await f.text()); } catch (err) { setStatus(String(err)); }
        }}/>
      </>}
      {update && <Preview videoId={videoId} loop={loop} update={update} cancel={() => setUpdate(undefined)}
        apply={async value => { await apply(value); setUpdate(undefined); setImporting(false); setStatus('Score update applied.'); }}/>}
      {status && <p role="status">{status}</p>}
    </div>}
  </>;
}

export function ScoreImportPage({ route }: { route: string }) {
  const theme = useThemeAttrs();
  const [data, setData] = useState<{ update: ScoreUpdate; loop: ScoreTarget }>();
  const [status, setStatus] = useState('Loading score update…');
  const [appliedVideo, setAppliedVideo] = useState<string>();
  useEffect(() => {
    let active = true;
    (async () => {
      const update = await readScoreUpdateLink(route);
      const video = await practiceApi.video(update.videoId).catch(() => { throw new Error('The target saved loop is missing from your library.'); });
      const loop = video.loops.find(l => l.id === update.loopId);
      if (!loop || loop.endMs === null) throw new Error('The target saved loop is missing from your library.');
      if (active) { setData({ update, loop }); setStatus(''); }
    })().catch(e => { if (active) setStatus(String(e)); });
    return () => { active = false; };
  }, [route]);
  return <main className="pr sc-transfer-page" {...theme}>
    <h1>Import score</h1>
    {status && <p role="status">{status}</p>}
    {data && <Preview videoId={data.update.videoId} loop={data.loop} update={data.update}
      cancel={() => { location.hash = '#/library'; }}
      apply={async update => { await practiceApi.writeScoreChanges(update.videoId, update.loopId, update); setAppliedVideo(update.videoId); setStatus('Score update applied.'); setData(undefined); }}/>}
    <a href={appliedVideo ? '#/video/' + appliedVideo : '#/library'}>{appliedVideo ? 'Open video' : 'Back to library'}</a>
  </main>;
}
