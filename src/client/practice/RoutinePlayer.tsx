import { VideoCredits } from './CreditLink';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { type LibraryEngine, type PlayerAdapter } from './players';
import { nearestRate } from '../../shared/practice';
import { metronome } from './metronomeEngine';
import { ruleLabel, type Rule } from './routines';
import type { LibraryEntry } from '../../shared/practiceLibrary';

export interface Step {
  loop: LibraryEntry;
  rule: Rule;
}
export function RoutinePlayer({
  engine,
  steps,
  initial,
  removed,
  videoSizeControl,
  speedFor,
  speedControls,
  onPlayback,
  onPosition,
  onEnd,
}: {
  engine: LibraryEngine;
  steps: Step[];
  initial: number;
  removed?: ReadonlySet<string>;
  videoSizeControl?: ReactNode;
  speedFor?: (key: string) => number;
  speedControls?: (key: string) => ReactNode;
  onPlayback?: (videoId: string) => void;
  onPosition: (key: string) => void;
  onEnd: (complete: boolean) => void;
}) {
  const adapter = useRef<PlayerAdapter | null>(null);
  const excluded = useRef(removed);
  excluded.current = removed;
  const current = useRef(initial);
  const [index, setIndex] = useState(initial);
  const [status, setStatus] = useState('Loading player…');
  const [playing, setPlaying] = useState(false);
  const [pass, setPass] = useState(1);
  const [seconds, setSeconds] = useState(0);
  const clock = useRef({ elapsed: 0, since: null as number | null, pass: 1, landed: false, generation: 0 });
  const callbacks = useRef({ onPosition, onEnd, onPlayback });
  callbacks.current = { onPosition, onEnd, onPlayback };
  const getSpeed = useRef(speedFor);
  getSpeed.current = speedFor;
  const [fallbackSpeed, setFallbackSpeed] = useState<number | null>(null);
  function applySpeed() {
    const player = adapter.current;
    if (!player) return;
    const requested = getSpeed.current?.(steps[current.current].loop.key) ?? 1;
    const rate = nearestRate(player.getRates(), requested);
    if (player.getRate() !== rate) player.setRate(rate);
    setFallbackSpeed(rate === requested ? null : rate);
  }
  function stopClock() {
    const c = clock.current;
    if (c.since !== null) c.elapsed += performance.now() - c.since;
    c.since = null;
  }
  function enter(i: number, alreadyRequested = false) {
    adapter.current?.destroy();
    clock.current = {
      elapsed: 0,
      since: null,
      pass: 1,
      landed: false,
      generation: clock.current.generation + 1,
    };
    while (i < steps.length && excluded.current?.has(steps[i].loop.key)) i++;
    if (i >= steps.length) {
      engine.halt();
      callbacks.current.onEnd(true);
      return;
    }
    current.current = i;
    const { loop } = steps[i],
      generation = clock.current.generation;
    setIndex(i);
    setPass(1);
    setSeconds(0);
    setPlaying(false);
    setStatus('Loading passage…');
    callbacks.current.onPosition(loop.key);
    if (!alreadyRequested) engine.audition(loop.videoId, loop.startMs, true);
    let recordedPlayback = false;
    adapter.current = engine.attach(loop.videoId, {
      onReady: applySpeed,
      onError(_kind, msg) {
        stopClock();
        setPlaying(false);
        setStatus(msg);
      },
      onPlaying(active) {
        if (clock.current.generation !== generation) return;
        stopClock();
        setPlaying(active);
        if (!active && adapter.current?.getState() === 2) recordedPlayback = false;
        if (active) {
          applySpeed();
          if (!recordedPlayback) {
            recordedPlayback = true;
            callbacks.current.onPlayback?.(loop.videoId);
          }
          clock.current.since = performance.now();
          setStatus('');
          metronome.videoStarted();
        }
      },
      onAutoplayBlocked() {
        stopClock();
        setPlaying(false);
        setStatus('Tap Play inside the YouTube video to continue.');
      },
      onEnded() {
        if (clock.current.landed && clock.current.generation === generation) boundary();
      },
    });
    applySpeed();
  }
  function boundary() {
    const c = clock.current,
      { loop, rule } = steps[current.current];
    c.landed = false;
    if (rule.mode === 'once' || (rule.mode === 'passes' && c.pass >= rule.count)) {
      enter(current.current + 1);
      return;
    }
    c.pass++;
    setPass(c.pass);
    adapter.current?.playFrom?.(loop.startMs);
  }
  useEffect(() => {
    enter(initial, true);
    const unregister = metronome.registerVideo({ pause: () => engine.halt() });
    const timer = window.setInterval(() => {
      const a = adapter.current,
        c = clock.current,
        { loop, rule } = steps[current.current];
      if (!a || a.getLoadedVideoId?.() !== loop.videoId || a.getState() !== 1) return;
      const t = a.getTimeMs(),
        end = loop.endMs!;
      if (t >= loop.startMs - 250 && t < end) c.landed = true;
      const elapsed = c.elapsed + (c.since !== null ? performance.now() - c.since : 0);
      setSeconds(Math.floor(elapsed / 1000));
      if (rule.mode === 'minutes' && elapsed >= rule.count * 60000) enter(current.current + 1);
      else if (c.landed && t >= end) boundary();
    }, 60);
    return () => {
      clearInterval(timer);
      unregister();
      adapter.current?.destroy();
      engine.halt();
    };
  }, [engine, initial, steps]);
  const { loop, rule } = steps[index];
  useEffect(() => {
    if (removed?.has(steps[current.current].loop.key)) enter(current.current + 1);
  }, [removed]);
  const visibleSteps = steps.filter(step => !removed?.has(step.loop.key));
  const visibleIndex = visibleSteps.findIndex(step => step.loop.key === loop.key);
  const requestedSpeed = speedFor?.(loop.key) ?? 1;
  useEffect(applySpeed, [requestedSpeed, index]);
  return (
    <section className="routine-session">
      <small>
        Loop {visibleIndex + 1} of {visibleSteps.length} · {ruleLabel(rule)}
      </small>
      <h2>{loop.name}</h2>
      <p>{(loop.channel || loop.artist) && <><VideoCredits {...loop} /> · </>}{loop.videoTitle || loop.videoId}</p>
      {status && <p role="status">{status}</p>}
      <p>
        {rule.mode === 'minutes'
          ? Math.floor(seconds / 60) +
            ':' +
            String(seconds % 60).padStart(2, '0') +
            ' / ' +
            rule.count +
            ':00'
          : 'Pass ' + pass + (rule.mode === 'passes' ? ' of ' + rule.count : '')}
      </p>
      <div className="routine-actions">
        <button
          className="pr-primary"
          onClick={() => {
            if (playing) engine.halt();
            else {
              metronome.videoStarted();
              adapter.current?.play();
            }
          }}
        >
          {playing ? 'Pause' : 'Play'}
        </button>
        <button onClick={() => enter(index + 1)}>Skip</button>
        <button onClick={() => callbacks.current.onEnd(false)}>End practice</button>
        {videoSizeControl}
      </div>
      {speedControls?.(loop.key)}
      {fallbackSpeed !== null && <small role="status">This video supports {fallbackSpeed}× as the closest speed.</small>}
      <small>Up next · {visibleSteps[visibleIndex + 1]?.loop.name ?? 'End of routine'}</small>
    </section>
  );
}
