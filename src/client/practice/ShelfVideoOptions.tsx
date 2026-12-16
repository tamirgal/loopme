import { useRef, useState, type FormEvent } from 'react';
import { watchUrl, type ShelfItem } from '../../shared/practice';
import { practiceApi } from './api';
import { useAnchoredDialog } from './useAnchoredDialog';

const localDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const calendarDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

function DateValue({ value, calendar = false }: { value?: string; calendar?: boolean }) {
  if (!value) return <>Unknown</>;
  return <time dateTime={value}>{(calendar ? calendarDate : localDate).format(new Date(value))}</time>;
}

export function ShelfVideoOptions({ video, onDateSaved, onRemove }: {
  video: ShelfItem;
  onDateSaved: (video: Pick<ShelfItem, 'videoId' | 'youtubeDate' | 'updatedAt'>) => void;
  onRemove: () => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useAnchoredDialog(panel, anchor);
  const label = `Video dates and options for ${video.title}`;

  function finishEditing() {
    setEditing(false);
    requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
  }
  async function saveDate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const date = new FormData(event.currentTarget).get('youtubeDate');
    setSaving(true);
    setError('');
    try {
      onDateSaved(await practiceApi.setYouTubeDate(video.videoId, typeof date === 'string' && date ? date : undefined));
      finishEditing();
    } catch {
      setError('Could not save the YouTube date. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return <>
    <button type="button" className="pr-card-menu" aria-haspopup="dialog" aria-expanded={!!anchor}
      aria-label={label} title="Video dates and options" onClick={event => {
        if (panel.current?.open) panel.current.close();
        else {
          setAnchor(event.currentTarget);
          panel.current?.show();
        }
      }}>⋯</button>
    <dialog ref={panel} className="pr-share-dialog pr-passage-dialog" aria-label={label}
      onClose={() => {
        if (panel.current?.open) return;
        setAnchor(null);
        setEditing(false);
        setError('');
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        panel.current?.close();
        anchor?.focus({ preventScroll: true });
      }}>
      <dl className="pr-video-dates" tabIndex={-1} autoFocus>
        <dt>Added</dt><dd><DateValue value={video.createdAt} /></dd>
        <dt>Updated</dt><dd><DateValue value={video.updatedAt} /></dd>
        <dt>YouTube date</dt><dd><DateValue value={video.youtubeDate} calendar /></dd>
      </dl>
      {editing ? <form onSubmit={saveDate} className="pr-video-date-form">
        <a href={watchUrl(video.videoId)} target="_blank" rel="noreferrer">Check date on YouTube ↗</a>
        <label>YouTube publish date
          <input type="date" name="youtubeDate" defaultValue={video.youtubeDate} autoFocus />
        </label>
        {error && <p className="pr-error" role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={saving} onClick={finishEditing}>Cancel</button>
          <button type="submit" disabled={saving}>Save date</button>
        </footer>
      </form> : <>
        <button ref={editButton} type="button" disabled={saving} onClick={() => { setError(''); setEditing(true); }}>
          {video.youtubeDate ? 'Edit YouTube date' : 'Add YouTube date'}
        </button>
        <button type="button" aria-label={`Remove ${video.title} from the shelf`} onClick={() => {
          panel.current?.close();
          onRemove();
        }}>Remove video</button>
      </>}
    </dialog>
  </>;
}
