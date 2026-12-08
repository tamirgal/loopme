import { useEffect, useRef, useState } from 'react';

const frameCount = 79.5 * 8;
const sheetUrl = (folder: string, n: number) => folder + String(n).padStart(2, '0') + '.jpg?v=6';

type Props = { folder: string; view: 'mobile' | 'desktop' };

/** Each JPEG holds eight successive frames. The audio clock also handles pauses and seeks. */
export function DemoAudioPreview({ folder, view }: Props) {
  const audio = useRef<HTMLAudioElement>(null);
  const [error, setError] = useState(false);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const sync = () => {
    const time = audio.current?.currentTime ?? 0;
    setFrame(Math.min(frameCount - 1, Math.floor(time * 8)));
  };
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(sync, 80);
    return () => window.clearInterval(timer);
  }, [playing]);
  const sheet = Math.floor(frame / 8);
  useEffect(() => {
    if (playing && (sheet + 1) * 8 < frameCount) new Image().src = sheetUrl(folder, sheet + 1);
  }, [folder, sheet, playing]);
  return <div className="demo-preview">
    <div className={'demo-film ' + view}>
      <div className={'demo-preview-frame ' + view} role="img" aria-label="LoopMe practice demonstration"
        style={{ backgroundImage: 'url(' + sheetUrl(folder, sheet) + ')',
          backgroundPosition: ((frame % 4) * 100 / 3) + '% ' + (Math.floor(frame % 8 / 4) * 100) + '%' }} />
      {!playing && <button className="demo-preview-play" type="button" onClick={() => {
        setError(false);
        audio.current?.play().catch(() => setError(true));
      }}>{frame === 0 ? '▶ Play demo' : '▶ Resume demo'}</button>}
    </div>
    {error && <p role="status">Audio couldn’t start. Try the video player or open the MP4 above.</p>}
    <audio ref={audio} controls preload="metadata" aria-label="Play narrated preview" src={folder + 'sound.mp3?v=6'}
      onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onTimeUpdate={sync} onSeeked={sync} />
  </div>;
}
