import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { isPitched, noteLabel, pitchName, staffPitch, tuning, writtenPitch, type PitchedNote, type ScoreNote } from '../../shared/score';
import { guitarPositionsByAttack, guitarStringNames } from './guitarPositions';
import { fretboardBend } from './fretboardBend';
import { InstrumentPlayback, type InstrumentTiming } from './InstrumentPlayback';

const inlays = new Set([3, 5, 7, 9, 12, 15, 17, 19, 21, 24]);
const nutDistance = (fret: number) => 1 - 2 ** (-fret / 12);
const positionKey = (string: number, fret: number) => string * 25 + fret;
export const fretboardHeight = 114;
const neckTop = 6;
const neckBottom = 96;
const stringY = (string: number) => 13 + string * 15;

export function PlaybackFretboard({ notes, active, width, timing, scopeStart, scopeEnd, fifths, playNote }: {
  notes: { note: ScoreNote; end: number }[];
  active: PitchedNote[];
  width: number;
  timing: InstrumentTiming;
  scopeStart: number;
  scopeEnd: number;
  fifths: number;
  playNote: (midi: number) => void;
}) {
  const gradientId = useId();
  const hintsId = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<number>();
  const positions = useMemo(() => guitarPositionsByAttack(notes.map(event => event.note).filter(isPitched)), [notes]);
  const hints = useMemo(() => {
    const byPosition = new Map<number, { note: PitchedNote; s: number; f: number }>();
    for (const { note, end } of notes) {
      if (!isPitched(note) || note.at >= scopeEnd || end <= scopeStart) continue;
      const finger = positions.get(note.id);
      if (!finger) continue;
      const key = positionKey(finger.s, finger.f);
      if (!byPosition.has(key)) byPosition.set(key, { note, ...finger });
    }
    return byPosition;
  }, [notes, positions, scopeStart, scopeEnd]);
  const soundingPositions = active.flatMap(note => {
    const finger = positions.get(note.id);
    return finger ? [{ note, ...finger }] : [];
  });
  const bends = soundingPositions.flatMap(finger => {
    const cue = timing.cues.find(event => event.at === finger.note.at && event.cue?.kind === 'text');
    if (!cue?.cue || !finger.f) return [];
    // A simultaneous upper note in a bent double stop remains on its own string.
    if (soundingPositions.some(other => other.note.at === finger.note.at && other.s > finger.s)) return [];
    const bend = fretboardBend(cue.cue.text, finger.note.midi);
    return bend ? [{ ...finger, ...bend, instruction: cue.cue.text }] : [];
  });
  const bentPositions = new Set(bends.map(bend => positionKey(bend.s, bend.f)));
  const fingerings = new Map(hints);
  const sounding = new Set<number>();
  for (const finger of soundingPositions) {
    const key = positionKey(finger.s, finger.f);
    sounding.add(key);
    fingerings.set(key, finger);
  }
  const frets = [...fingerings.values()].map(finger => finger.f);
  const fretted = frets.filter(fret => fret > 0);
  const lowest = fretted.length ? Math.min(...fretted) : 1;
  const highest = fretted.length ? Math.max(...fretted) : 1;
  const lastFret = timing.untimed ? 24 : Math.min(24, Math.max(5, highest + 2));
  const firstFret = Math.max(1, Math.min(lowest - 2, lastFret - 4));
  const fretCount = lastFret - firstFret + 1;
  const playableFrets = [0, ...Array.from({ length: fretCount }, (_, index) => firstFret + index)];
  const neckLeft = 24;
  const nutX = neckLeft + (timing.untimed || frets.includes(0) ? 29 : 0);
  const firstWire = nutDistance(firstFret - 1);
  const lastWire = nutDistance(lastFret);
  const narrowestShare = (lastWire - nutDistance(lastFret - 1)) / (lastWire - firstWire);
  const diagramWidth = Math.max(width, nutX + 14 + 26 / narrowestShare);
  const neckRight = diagramWidth - 14;
  const fretX = (index: number) => nutX
    + (neckRight - nutX) * (nutDistance(firstFret + index - 1) - firstWire) / (lastWire - firstWire);
  const fretCenter = (index: number) => (fretX(index) + fretX(index + 1)) / 2;
  const positionX = (fret: number) => fret ? fretCenter(fret - firstFret) : (neckLeft + nutX) / 2;
  const writtenName = (note: PitchedNote) => {
    const { step, accidental } = staffPitch(note, fifths);
    return writtenPitch(step, accidental).name;
  };
  const describe = ({ note, s, f }: { note: PitchedNote; s: number; f: number }) =>
    `${writtenName(note)}, ${guitarStringNames[s]} string, ${f === 0 ? 'open' : 'fret ' + f}`;
  const initial = soundingPositions[0] ?? hints.values().next().value;
  const tabStop = focused !== undefined && playableFrets.includes(focused % 25) ? focused
    : initial ? positionKey(initial.s, initial.f) : positionKey(0, firstFret);
  function usePosition(event: KeyboardEvent, string: number, index: number, midi: number) {
    const { key } = event;
    if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) playNote(midi);
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    const nextString = string + (key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0);
    const nextFret = playableFrets[index + (key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0)];
    if (nextString < 0 || nextString >= tuning.length || nextFret === undefined) return;
    viewport.current?.querySelector<SVGGElement>(`[data-position="${positionKey(nextString, nextFret)}"]`)?.focus();
  }
  const scrolls = diagramWidth > width;
  const center = (positionX(lowest) + positionX(highest)) / (2 * diagramWidth);
  const soundingXs = soundingPositions.map(({ f }) => positionX(f));
  const soundingLeft = soundingXs.length ? (Math.min(...soundingXs) - 13) / diagramWidth : null;
  const soundingRight = soundingXs.length ? (Math.max(...soundingXs) + 13) / diagramWidth : null;
  useLayoutEffect(() => {
    const scroller = viewport.current;
    if (scroller) scroller.scrollLeft = Math.max(0, scroller.scrollWidth * center - scroller.clientWidth / 2);
  }, [center, scopeStart, width]);
  useLayoutEffect(() => {
    const scroller = viewport.current;
    if (!scrolls || !scroller || soundingLeft === null || soundingRight === null) return;
    const left = scroller.scrollWidth * soundingLeft;
    const right = scroller.scrollWidth * soundingRight;
    if (left < scroller.scrollLeft || right > scroller.scrollLeft + scroller.clientWidth) {
      scroller.scrollLeft = right - left <= scroller.clientWidth ? (left + right - scroller.clientWidth) / 2 : left;
    }
  }, [scrolls, soundingLeft, soundingRight, scopeStart, width]);
  const readout = scrolls ? active.map(writtenName).join(' · ') || 'Rest' : undefined;
  const bendReadout = bends.map(bend => {
    const base = writtenName(bend.note).replace(/-?\d+$/, '');
    return bend.target ? base + ' → ' + bend.target + ' · target' : bend.instruction.replaceAll('?', '');
  }).join(' · ');
  return <InstrumentPlayback instrument="Fretboard" width={width} timing={timing} readout={readout}
    instructionOverride={bendReadout || undefined}>
    <div ref={viewport} className="sc-fretboard-viewport" tabIndex={scrolls ? 0 : undefined}
      role={scrolls ? 'region' : undefined} aria-label={scrolls ? 'Scrollable fretboard' : undefined}>
      <svg className="score-diagram sc-playback-fretboard" viewBox={`0 0 ${diagramWidth} ${fretboardHeight}`}
        style={{ width: `${100 * diagramWidth / width}%` }}
        preserveAspectRatio="xMidYMid meet" role="group"
        aria-describedby={hints.size ? hintsId : undefined}
        aria-label={timing.untimed ? 'Guitar fretboard' : `Guitar fretboard · ${soundingPositions.length ? soundingPositions.map(describe).join(' · ')
          : active.length ? 'No guitar fingering for ' + active.map(noteLabel).join(', ') : 'Rest'}`}>
        {hints.size > 0 && <desc id={hintsId}>{timing.currentBar === undefined ? 'Phrase notes' : 'Bar notes'} · {[...hints.values()].map(describe).join(' · ')}</desc>}
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop stopColor="var(--sc-neck-top)" />
            <stop offset="1" stopColor="var(--sc-neck-bottom)" />
          </linearGradient>
        </defs>
          <path className="sc-fretboard-neck" fill={`url(#${gradientId})`}
            d={`M${nutX} ${neckTop + 3}L${neckRight} ${neckTop}V${neckBottom}L${nutX} ${neckBottom - 3}Z`} />
          {Array.from({ length: fretCount + 1 }, (_, index) => {
            const fret = firstFret + index;
            const center = fretCenter(index);
            const taper = 3 * (neckRight - fretX(index)) / (neckRight - nutX);
            return <g key={fret} aria-hidden="true">
              <line className="sc-fretboard-wire" x1={fretX(index)} x2={fretX(index)} y1={neckTop + taper} y2={neckBottom - taper}
                strokeWidth={firstFret === 1 && index === 0 ? 3 : 1.25} />
              {index < fretCount && inlays.has(fret) && <>
                <circle className="sc-fretboard-inlay" cx={center} cy={fret % 12 ? 50.5 : 35.5} r="2.5" />
                {fret % 12 === 0 && <circle className="sc-fretboard-inlay" cx={center} cy="65.5" r="2.5" />}
              </>}
              {index < fretCount && (fretCount <= 12 || index === 0 || inlays.has(fret)) &&
                <text className="sc-fretboard-label" x={center} y="110" textAnchor="middle">{fret}</text>}
            </g>;
          })}
          {tuning.map((midi, string) => <g key={midi} aria-hidden="true">
            <path className="sc-fretboard-string" d={`M${nutX} ${stringY(string)}H${neckRight}`} strokeWidth={1 + string * 0.12} />
          </g>)}
          {tuning.flatMap((open, s) => playableFrets.map((f, index) => {
            const key = positionKey(s, f);
            const finger = fingerings.get(key);
            const midi = open + f;
            const x = positionX(f);
            const y = stringY(s);
            const isSounding = sounding.has(key);
            const name = finger ? writtenName(finger.note) : pitchName(midi);
            const description = finger ? describe(finger)
              : `${name}, ${guitarStringNames[s]} string, ${f === 0 ? 'open' : 'fret ' + f}`;
            const left = f === 0 ? 0 : fretX(index - 1);
            const right = f === 0 ? nutX : fretX(index);
            return <g key={key} className={finger ? 'sc-fretboard-position sc-fretboard-note' : 'sc-fretboard-position'}
              data-position={key} data-bent={bentPositions.has(key) || undefined} data-sounding={isSounding} role="button" tabIndex={key === tabStop ? 0 : -1}
              aria-label={`Play ${description}`} onClick={() => playNote(midi)} onFocus={() => setFocused(key)}
              onKeyDown={event => usePosition(event, s, index, midi)}>
              <title>{description}</title>
              <rect x={left} y={y - 7.5} width={right - left} height="15" fill="transparent" />
              {f === 0 && <text className="sc-fretboard-label" x={neckLeft - 9} y={y + 4}
                textAnchor="end" aria-hidden="true">{guitarStringNames[s]}</text>}
              {(f > 0 || nutX > neckLeft) && <g className="sc-fretboard-pitch" aria-hidden="true">
                <ellipse cx={x} cy={y} rx={isSounding ? 12 : 10.5} ry={isSounding ? 6.7 : 6} />
                <text x={x} y={y} dominantBaseline="central" textAnchor="middle">{name.replace(/-?\d+$/, '')}</text>
              </g>}
            </g>;
          }))}
          {bends.map(bend => {
            const x = positionX(bend.f);
            const y = stringY(bend.s);
            const direction = bend.s < 3 ? 1 : -1;
            const offset = direction * Math.min(10, 5 + (bend.targetCents ?? 150) / 30);
            const peak = y + offset;
            const left = Math.max(nutX, x - 38);
            const right = Math.min(neckRight, x + 38);
            const label = bend.target ?? bend.amount;
            const release = bend.shape === 'release';
            return <g key={bend.note.id} className="sc-fretboard-bend" pointerEvents="none"
              role="img" aria-label={writtenName(bend.note) + ', ' + bend.instruction + (label ? ', target ' + label : '')}>
              <title>{bend.instruction} · target pitch (schematic string deflection)</title>
              <path className="sc-bend-string" d={`M${left} ${y} Q${x - 20} ${y} ${x} ${peak} Q${x + 20} ${y} ${right} ${y}`} />
              <path d={`M${x - 15} ${release ? peak : y} V${release ? y : peak}
                m-2 ${release ? direction * 3 : -direction * 3} l2 ${release ? -direction * 3 : direction * 3} l2 ${release ? direction * 3 : -direction * 3}`}
                className="sc-bend-direction" />

              <circle className="sc-bend-peak" cx={x} cy={peak} r="4.5" />
            </g>;
          })}
      </svg>
    </div>
  </InstrumentPlayback>;
}
