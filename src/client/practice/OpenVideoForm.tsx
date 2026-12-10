import { useId, useState } from 'react';
import { videoLinkRoute } from './videoNavigation';

const LinkIcon = () => (<svg className="pr-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>);

export function OpenVideoForm({ navigate, cancel }: { navigate: (route: string) => void; cancel?: () => void }) {
  const inputId = useId();
  const [link, setLink] = useState('');
  const [error, setError] = useState('');

  const go = (e: React.FormEvent) => {
    e.preventDefault();
    const route = videoLinkRoute(link);
    if (!route) { setError('That does not look like a YouTube link. Paste a watch, youtu.be, shorts or embed URL.'); return; }
    navigate(route);
  };

  return (
    <form className="pr-open" onSubmit={go} data-testid="open-form">
      <label htmlFor={inputId} className="pr-open-label">Open a YouTube video</label>
      <div className="pr-open-row">
        <span className="pr-field">
          <LinkIcon />
          <input id={inputId} type="text" inputMode="url" autoComplete="off" placeholder="Paste a YouTube URL"
            value={link} onChange={(e) => { setLink(e.target.value); setError(''); }} aria-invalid={!!error} aria-describedby={error ? inputId + '-error' : undefined} />
        </span>
        {cancel && <button type="button" onClick={cancel}>Cancel</button>}
        <button type="submit" className="pr-primary">Start practicing</button>
      </div>
      {error && <p id={inputId + '-error'} className="pr-error" role="alert">{error}</p>}
    </form>
  );
}
