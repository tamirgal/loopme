import { PracticeNav } from './client/practice/PracticeNav';
import { metronome } from './client/practice/metronomeEngine';
import { useThemeAttrs } from './client/practice/theme';
import { useEffect, useRef, useState } from 'react';
import './demo-landing.css';
import { DemoAudioPreview } from './DemoAudioPreview';

const assets = import.meta.env.BASE_URL;

function DemoFilm({ view }: { view: 'desktop' | 'mobile' }) {
  const folder = assets + 'demos/';
  const mp4 = folder + view + '.mp4?v=6';
  const [preview, setPreview] = useState(() => /iPhone|iPod/.test(navigator.userAgent));
  const supportsStream = Boolean(document.createElement('video').canPlayType('application/vnd.apple.mpegurl'));
  const desktopChromium = /Chrom(?:e|ium)\//.test(navigator.userAgent) && !/Android|Mobile/.test(navigator.userAgent);
  const [stream, setStream] = useState(supportsStream && !desktopChromium);
  const [triedFallback, setTriedFallback] = useState(false);
  return <>
    <div className="demo-formats">
      <button type="button" onClick={() => setPreview(!preview)}>
        {preview ? 'Switch to video' : 'Switch to slideshow'}
      </button>
      <a href={mp4}>Open MP4 ↗</a>
    </div>
    {preview ? <DemoAudioPreview folder={folder + view + '-frames/'} view={view} /> :
      <video className={'demo-film ' + view} controls playsInline preload="metadata"
        aria-label={view + ' practice demo'} poster={folder + view + '.jpg?v=6'}
        src={stream ? folder + view + '-stream/library.m3u8?v=6' : mp4}
        onError={() => {
          if (!triedFallback && supportsStream) {
            setTriedFallback(true);
            setStream(!stream);
          } else setPreview(true);
        }}>
        <track kind="captions" srcLang="en" label="English" src={folder + 'narration.vtt?v=6'} />
      </video>}
  </>;
}

export function DemoLanding() {
  const page = useRef<HTMLElement>(null);
  const theme = useThemeAttrs();
  const [view, setView] = useState<'desktop' | 'mobile'>(() =>
    window.matchMedia('(max-width: 650px)').matches ? 'mobile' : 'desktop'
  );
  useEffect(() => {
    document.title = 'LoopMe — One more time, at your tempo';
    return metronome.registerVideo({ pause: () => {
      page.current?.querySelector<HTMLMediaElement>('audio, video')?.pause();
    } });
  }, []);
  useEffect(() => {
    const tint = document.createElement('meta');
    tint.name = 'theme-color';
    tint.content = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim();
    document.head.append(tint);
    return () => tint.remove();
  }, [theme['data-theme']]);

  return <main className="demo-page" ref={page} onPlayCapture={() => metronome.videoStarted()}>
    <div className="demo-shell">
      <PracticeNav />
      <div className="demo-grid">
        <section className="demo-intro" aria-labelledby="demo-name">
          <h1 id="demo-name"><img src={assets + 'practice-favicon.svg'} alt="" />LoopMe</h1>
          <h2>One more time, <br />at your tempo.</h2>
          <p>Loop the tricky bars of a YouTube lesson. Slow them down, play along, and save your place for tomorrow.</p>
          <a className="demo-open" href="#/">Open LoopMe <span aria-hidden="true">→</span></a>
          <a className="demo-source" href="https://github.com/tamirgal/loopme">Open source on GitHub ↗</a>
        </section>
        <section className="demo-screen" aria-label="LoopMe demo reels">
          <div className="demo-toolbar">
            <h2>Watch the demo</h2>
            <div className="demo-switch" role="group" aria-label="Demo format">
              {(['desktop', 'mobile'] as const).map(format => <button type="button" key={format}
                aria-pressed={view === format} onClick={() => setView(format)}>{format === 'desktop' ? 'Desktop' : 'Mobile'}</button>)}
            </div>
          </div>
          <DemoFilm key={view} view={view} />
          <div className="demo-credit"><span>Lessons by Troy Grady and Nathaniel Coke</span><span>01:20</span></div>
        </section>
      </div>
    </div>
  </main>;
}
