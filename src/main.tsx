import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PracticePage } from './client/practice/PracticePage';
import { DriveBar } from './client/practice/drive/DriveBar';
import { DemoLanding } from './DemoLanding';
import './base.css';

function App() {
  const [route, setRoute] = useState(location.hash);
  useEffect(() => {
    const update = () => setRoute(location.hash);
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  const path = route.split('?')[0];
  if (!route || path === '#/demo') return <DemoLanding />;
  const id = path === '#/library' ? 'library' : /^#\/video\/([\w-]{11})$/.exec(path)?.[1] ?? null;
  return <DriveBar recovering={path === '#/sync/recover'} reviewing={path === '#/sync/review'}><PracticePage videoId={id} route={route} navigate={url => { location.hash = url; }} /></DriveBar>;
}
createRoot(document.getElementById('root')!).render(<App />);
