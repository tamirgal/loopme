import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isPitched, noteLabel, pitchName, type PitchedNote, type ScoreNote } from '../../shared/score';
import { InstrumentPlayback, type InstrumentTiming } from './InstrumentPlayback';

const blackKeys = new Set([1, 3, 6, 8, 10]);

export function PlaybackPiano({ notes, active, timing, playNote }: {
  notes: ScoreNote[];
  active: PitchedNote[];
  timing: InstrumentTiming;
  playNote: (midi: number) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(350);
  const [focusedMidi, setFocusedMidi] = useState<number>();
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    if (viewport.current) observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);
  const { keys, whites } = useMemo(() => {
    const pitches = notes.filter(isPitched).map(note => note.midi);
    const low = pitches.length ? Math.min(...pitches) : 60;
    const high = pitches.length ? Math.max(...pitches) : 72;
    const first = Math.min(Math.floor(low / 12) * 12, 108);
    const last = Math.min(127, Math.max(first + 23, Math.floor(high / 12) * 12 + 11));
    let whites = 0;
    const keys = Array.from({ length: last - first + 1 }, (_, index) => {
      const midi = first + index;
      const black = blackKeys.has(midi % 12);
      return { midi, black, whiteIndex: black ? whites - .32 : whites++ };
    });
    return { keys, whites };
  }, [notes]);
  const activePitches = new Map(active.map(note => [note.midi, noteLabel(note)]));
  const names = [...activePitches.values()].join(' · ');
  const keyWidth = Math.max(18, width / whites);
  const activeKeys = keys.filter(key => activePitches.has(key.midi));
  const tabStop = keys.some(key => key.midi === focusedMidi) ? focusedMidi : (activeKeys[0] ?? keys[0]).midi;
  const firstActive = activeKeys[0]?.whiteIndex;
  const lastActive = activeKeys.at(-1)?.whiteIndex;
  useLayoutEffect(() => {
    const scroller = viewport.current;
    if (!scroller || firstActive === undefined || lastActive === undefined) return;
    const left = firstActive * keyWidth;
    const right = (lastActive + 1) * keyWidth;
    if (left >= scroller.scrollLeft && right <= scroller.scrollLeft + scroller.clientWidth) return;
    const center = right - left <= scroller.clientWidth ? (left + right) / 2 : left + keyWidth / 2;
    scroller.scrollLeft = Math.max(0, Math.round((center - scroller.clientWidth / 2) / keyWidth) * keyWidth);
  }, [firstActive, lastActive, keyWidth]);
  return <InstrumentPlayback instrument="Piano" width={width} timing={timing} readout={names || 'Rest'}>
    <div ref={viewport} className="score-diagram sc-piano-viewport" role="group"
      aria-label={timing.untimed ? 'Piano keyboard' : `Piano keyboard · ${names || 'Rest'}`}>
      <div className="sc-piano-keys" style={{ width: whites * keyWidth }}>
        {keys.map(({ midi, black, whiteIndex }) => <button key={midi} type="button" tabIndex={midi === tabStop ? 0 : -1}
          aria-label={`Play ${activePitches.get(midi) ?? pitchName(midi)}`} onClick={() => playNote(midi)}
          onFocus={() => setFocusedMidi(midi)}
          onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            event.stopPropagation();
            const next = midi + (event.key === 'ArrowRight' ? 1 : -1);
            viewport.current?.querySelector<HTMLButtonElement>(`[data-midi="${next}"]`)?.focus();
          }}
          className={black ? 'sc-piano-black' : 'sc-piano-white'}
          data-midi={midi} data-lit={activePitches.has(midi)}
          style={{ left: whiteIndex * keyWidth, width: keyWidth * (black ? .64 : 1) }}>
          {(activePitches.has(midi) && keyWidth >= (black ? 30 : 23) || midi % 12 === 0) &&
            <span>{activePitches.get(midi) ?? pitchName(midi)}</span>}
        </button>)}
      </div>
    </div>
  </InstrumentPlayback>;
}
