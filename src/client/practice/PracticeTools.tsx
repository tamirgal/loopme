import { Brand } from './Brand';
import { useEffect } from 'react';
import { DriveControl } from './drive/DriveControl';
import { MetronomeControl } from './Metronome';
import { metronome } from './metronomeEngine';
import { ThemePicker, useThemeAttrs, useThemeRoot } from './theme';

export function PracticeTools({ fallback }: { fallback?: string }) {
  const path = location.hash.split('?')[0];
  const parent = path.startsWith('#/practice-video/') ? '#/video/' + path.split('/')[2]
    : path.startsWith('#/lists/') || path.startsWith('#/assignment/') ? '#/lists' : '#/';
  const theme = useThemeAttrs();
  useThemeRoot();
  useEffect(() => {
    const dispose = () => metronome.dispose();
    window.addEventListener('pagehide', dispose);
    return () => { window.removeEventListener('pagehide', dispose); dispose(); };
  }, []);
  return <header className="pr practice-tools" {...theme}>
    <Brand home={path === '#/'} root={!path || path === '#/'} fallback={fallback ?? parent} />
    <div className="practice-controls" role="group" aria-label="Practice tools">
    <DriveControl />
    <MetronomeControl />
    <ThemePicker />
    </div>
  </header>;
}
