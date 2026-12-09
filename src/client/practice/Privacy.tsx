import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { namespace } from '../../shared/deployment';
import { Brand } from './Brand';
import { useThemeAttrs } from './theme';

const key = namespace + 'privacy-v2';
const privacy = import.meta.env.BASE_URL + 'privacy.html';
const lifetime = 180 * 24 * 60 * 60 * 1000;
type Decision = { allow: boolean; at: number };

function readDecision(): Decision | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    const now = Date.now();
    return typeof value?.allow === 'boolean' && Number.isSafeInteger(value.at)
      && value.at <= now && value.at + lifetime > now ? value : null;
  } catch { return null; }
}

function ConsentForm({ accept, decline }: { accept: (event: FormEvent) => void; decline: () => void }) {
  const [agreed, setAgreed] = useState(false);
  return <form onSubmit={accept}>
    <h2>Before you practice</h2>
    <p>The player and thumbnails connect to Google, which receives your IP address and video activity. YouTube may use cookies and browser storage for playback, security, measurement and non-personalized ads.</p>
    <p>Your loops and notes stay in this browser unless you share, export or sync them. You can withdraw in Privacy settings.</p>
    <label className="pr-policy-check"><input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} required /> <span>I agree to the <a href={privacy} target="_blank" rel="noreferrer">LoopMe privacy policy</a> and <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">YouTube terms</a>.</span></label>
    <div className="pr-privacy-actions">
      <button type="submit" disabled={!agreed}>Agree and continue</button>
      <button type="button" onClick={decline}>Back to demo</button>
    </div>
  </form>;
}

export function PrivacyBoundary({ children }: { children: ReactNode }) {
  const theme = useThemeAttrs();
  const [decision, setDecision] = useState(readDecision);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === key || event.key === null)) {
        setDecision(readDecision());
        setEditing(false);
      }
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setDecision(readDecision());
    };
    window.addEventListener('storage', sync);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('pageshow', restore);
    };
  }, []);
  useEffect(() => {
    if (!decision) return;
    // Browser timeout delays are signed 32-bit integers. Recheck longer grants in chunks.
    const expiresAt = decision.at + lifetime;
    let timer: number;
    function check() {
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) { setDecision(null); setEditing(false); }
      else timer = window.setTimeout(check, Math.min(remaining, 2_000_000_000));
    }
    check();
    return () => window.clearTimeout(timer);
  }, [decision]);

  function remember(allow: boolean) {
    const next = { allow, at: Date.now() };
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Use this visit's choice. */ }
    setDecision(next);
    setEditing(false);
  }
  function accept(event: FormEvent) {
    event.preventDefault();
    remember(true);
  }
  function decline() {
    remember(false);
    location.hash = '/demo';
    if (decision?.allow) location.reload();
  }
  if (!decision?.allow || editing) return <main className="pr pr-privacy" {...theme}>
    <div className="pr-privacy-inner">
      <Brand home />
      {decision?.allow ? <>
        <h2>Playback privacy</h2>
        <p>YouTube is enabled on this browser. Withdrawing stops playback and returns you to the demo. Your saved library stays here.</p>
        <p><a href={privacy} target="_blank" rel="noreferrer">Privacy policy and terms</a></p>
        <div className="pr-privacy-actions">
          <button onClick={() => setEditing(false)}>Back to practice</button>
          <button onClick={decline}>Withdraw and leave LoopMe</button>
        </div>
      </> : decision && !editing ? <>
        <h2>YouTube is off</h2>
        <p>You chose to keep YouTube off. You can watch the demo or change your choice to practice.</p>
        <div className="pr-privacy-actions">
          <a href="#/demo">Back to demo</a>
          <button onClick={() => setEditing(true)}>Review choice</button>
        </div>
      </> : <ConsentForm accept={accept} decline={decline} />}
    </div>
  </main>;
  return <>
    {children}
    <footer className="pr pr-privacy-footer" {...theme}>
      <button onClick={() => { setEditing(true); window.scrollTo(0, 0); }}>Privacy settings</button>
      <a href={privacy} target="_blank" rel="noreferrer">Privacy and terms</a>
    </footer>
  </>;
}
