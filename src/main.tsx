import { openPastedVideo } from './client/practice/videoNavigation';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PracticePage } from './client/practice/PracticePage';
import { PrivacyBoundary } from './client/practice/Privacy';
import { DriveBar } from './client/practice/drive/DriveBar';
import { DemoLanding } from './DemoLanding';
import './base.css';

import { markNavigation } from './client/practice/BackLink';

const analyticsToken = import.meta.env.VITE_CLOUDFLARE_WEB_ANALYTICS_TOKEN;
if (import.meta.env.PROD && analyticsToken && location.origin === 'https://tamirgal.github.io'
    && ['/loopme/', '/loopme/index.html'].includes(location.pathname)) {
  const beacon = document.createElement('script');
  beacon.type = 'module';
  beacon.src = 'https://static.cloudflareinsights.com/beacon.min.js';
  beacon.dataset.cfBeacon = JSON.stringify({ token: analyticsToken, spa: false });
  document.head.append(beacon);
}

markNavigation(null);
function App() {
  const [route, setRoute] = useState(location.hash);
  useEffect(() => {
    const update = (event: HashChangeEvent) => {
      markNavigation(new URL(event.oldURL || location.href).hash);
      setRoute(location.hash);
    };
    window.addEventListener('hashchange', update);
    window.addEventListener('paste', openPastedVideo);
    return () => {
      window.removeEventListener('hashchange', update);
      window.removeEventListener('paste', openPastedVideo);
    };
  }, []);
  const path = route.split('?')[0];
  const demo = !route || path === '#/demo';
  const id = path === '#/library' ? 'library' : /^#\/video\/([\w-]{11})$/.exec(path)?.[1] ?? null;
  if (demo) return <DemoLanding />;
  return (
    <PrivacyBoundary>
      <DriveBar recovering={path === '#/sync/recover'} reviewing={path === '#/sync/review'}>
        <PracticePage videoId={id} route={route} navigate={url => { location.hash = url; }} />
      </DriveBar>
    </PrivacyBoundary>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
