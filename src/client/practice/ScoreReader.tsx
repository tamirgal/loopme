import { PlaybackBarSystem, playbackViewBox, type PlaybackStaffGeometry } from './BarStaff';
import { GraceNotes, graceAccidentals, spaceForGraceNotes } from './GraceNotes';
import { guitarTechnique } from './GuitarTechnique';
import { tabSpans } from './TabTechnique';
import { layoutStaffCues, StaffCues } from './StaffCues';
import { useScoreAudio } from './useScoreAudio';
import { barMarkers, notationSpans, quantizeBar } from '../../shared/scoreBars';
import { StaffKeySignature, TrebleClef } from './StaffKeySignature';
import { accidentalGlyph, findKey, keyAccidental } from '../../shared/keySignature';
import { fretboardHeight, PlaybackFretboard } from './PlaybackFretboard';
import { guitarPositions, guitarStringNames, tabStringLines } from './guitarPositions';
import { PlaybackPiano } from './PlaybackPiano';
import { useMemo, useRef, useLayoutEffect, useState } from 'react';
import { activeEvents, isPitched, isScoreNote, scoreKey, staffPitch, noteLabel, noteOrder, soundingNotes, timedEvents, type ScoreNote } from '../../shared/score';

import type { ScoreView } from './ScoreDisplay';

function PhraseStaff({
  notes,
  keySignature,
  cues,
  start,
  tab,
  position,
  cursor = position,
  geometry,
  parked = false,
  end,
  seek,
}: {
  notes: ScoreNote[];
  cues: ScoreNote[];
  start: number;
  keySignature?: string;
  tab: boolean;
  position: number;
  cursor?: number;
  geometry: PlaybackStaffGeometry;
  parked?: boolean;
  end: number;
  seek: (ms: number) => void;
}) {
  const groups = useMemo(() => {
    const result: ScoreNote[][] = [];
    for (const n of notes.slice().sort(noteOrder)) {
      const last = result.at(-1);
      if (last && last[0].at === n.at) last.push(n);
      else result.push([n]);
    }
    return result;
  }, [notes]);
  const active = activeEvents(notes, position, end);
  const next = groups.findIndex(group => group[0].at > cursor);
  const current = (next < 0 ? groups.length : next) - 1;
  const pageSize = geometry.measures === 1 ? 6 : 12;
  const page = Math.floor(Math.max(0, current) / pageSize);
  const visible = groups.slice(page * pageSize, (page + 1) * pageSize);
  const from = page ? visible[0][0].at : start;
  const to = groups[(page + 1) * pageSize]?.[0].at ?? end;
  return <StaffLine visible={visible} active={parked ? [] : active} keySignature={keySignature} tab={tab} seek={seek}
    cues={cues.filter(cue => cue.at >= from && cue.at < to)} from={from} to={to}
    position={cursor} geometry={geometry} parked={parked} />;
}

function StaffLine({
  visible,
  active,
  cues, from, to, position, parked, geometry,
  keySignature,
  tab,
  seek,
}: {
  visible: ScoreNote[][];
  cues: ScoreNote[];
  from: number; to: number; position: number; parked: boolean; geometry: PlaybackStaffGeometry;
  active: ScoreNote[];
  keySignature?: string;
  tab: boolean;
  seek: (ms: number) => void;
}) {
  const fifths = tab && !geometry.aligned ? 0 : findKey(keySignature)?.count ?? 0;
  const firstNote = 56 + Math.abs(fifths) * 10;
  const yOffset = tab ? 0 : -13;
  const { width } = geometry;
  const top = geometry.top + yOffset;
  const cueBottom = tab ? 14 : Math.min(4, top - 4);
  const bottom = geometry.bottom + yOffset;
  const height = bottom - top;
  const firstX = firstNote + (visible[0]?.[0].at > from ? 12 : 0);
  const room = width - firstX - 22;
  const grace = visible.map(group => group.flatMap(note => note.grace ?? []));
  const spacing = spaceForGraceNotes(visible.map((_, i) => firstX + i * (room / Math.max(1, visible.length - 1))),
    grace.map(notes => notes.length), room);
  const noteX = (i: number) => spacing.positions[i];
  const anchors = visible.map((group, i) => ({ at: group[0].at, x: noteX(i) }));
  if (anchors[0]?.at !== from) anchors.unshift({ at: from, x: firstNote });
  anchors.push({ at: to, x: width - 9 });
  function xAt(at: number) {
    const right = Math.max(1, anchors.findIndex(point => point.at >= at));
    const before = anchors[right - 1], after = anchors[right];
    return before.x + (after.x - before.x) * (at - before.at) / Math.max(1, after.at - before.at);
  }
  const layout = layoutStaffCues(cues, xAt, 8, width - 8);
  const gestures = tab ? tabSpans(visible.flatMap((group, i) =>
    [...guitarPositions(group.filter(isPitched)).values()].map(fret => ({ ...fret, x: noteX(i), at: group[0].at }))
  ), width - 8) : undefined;
  const alterations = new Map<number, number>();
  return (
    <svg
      className={tab ? "score-engraving sc-playback-tab" : "score-engraving"}
      viewBox={playbackViewBox(geometry, cueBottom, yOffset)}
      preserveAspectRatio={tab && !geometry.aligned ? "xMidYMid meet" : "xMinYMid meet"}
      aria-label={tab ? 'Guitar tab' : 'Free-time notation'}
    >
      {(tab ? tabStringLines : [20, 29, 38, 47, 56]).map((y) => (
        <path key={y} d={`M${tab ? 18 : 8} ${y}H${width - 8}`} stroke="currentColor" opacity=".43" />
      ))}
      {tab ? (
        guitarStringNames.map((name, i) => (
          <text key={name} className="sc-tab-string-label" x="5" y={tabStringLines[i] + 4}>
            {name}
          </text>
        ))
      ) : <TrebleClef x={16} y={47} />}
      {!tab && <path className="sc-measure-rule" d="M8 20V56" stroke="currentColor" />}
      {!tab && <StaffKeySignature count={fifths} x={46} gap={10} y={step => 65 - step * 4.5} name={keySignature} />}
      {visible.map((group, i) => {
        const x = noteX(i);
        const graceMarks = tab ? undefined : graceAccidentals(grace[i], fifths, alterations);
        const spellings = group.map(n => isPitched(n) ? staffPitch(n, fifths) : null);
        const fingers = tab ? guitarPositions(group.filter(isPitched)) : null;
        return (
          <g
            key={group[0].id}
            role="button"
            tabIndex={0}
            aria-label={group.map(noteLabel).join(' + ') + ' at ' + group[0].at + ' milliseconds'}
            onClick={() => seek(group[0].at)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                seek(group[0].at);
              }
            }}
          >
            {grace[i].length > 0 && <GraceNotes notes={grace[i]} x={x} step={spacing.step} fifths={fifths}
              yAt={step => 65 - step * 4.5} marks={graceMarks} tab={tab} />}
            <rect
              x={x - 14}
              y={tab ? 5 : top}
              width="30"
              height={tab ? 86 : height}
              rx="4"
              fill="transparent"
            />
            {group.map((n, j) => {
              if (!isPitched(n)) return (
                <text key={n.id} className="sc-printed-rest" x={group.some(isPitched) ? x - 10 : x} y={tab ? 108 : 46} textAnchor="middle"
                  fill="currentColor" fontSize="23">𝄽</text>
              );
              const { step: d, accidental } = spellings[j]!;
              const cx = x + (j && spellings[j - 1]?.step === d - 1 ? 7 : 0);
              if (fingers) {
                const finger = fingers.get(n.id);
                const y = finger ? tabStringLines[finger.s] : 108;
                return (
                  <g key={n.id} className="sc-tab-note" data-lit={active.some((a) => a.id === n.id)}>
                    <text x={geometry.aligned ? cx : x} y={y} dominantBaseline="central" textAnchor="middle">
                      {finger?.f ?? noteLabel(n)}
                    </text>
                  </g>
                );
              }
              const y = 65 - d * 4.5;
              const defaultAccidental = keyAccidental(fifths, d);
              const showAccidental = accidental !== defaultAccidental
                || (alterations.get(d) ?? defaultAccidental) !== accidental;
              alterations.set(d, accidental);
              const ledger: number[] = [];
              for (let line = 65; line <= y; line += 9) ledger.push(line);
              for (let line = 11; line >= y; line -= 9) ledger.push(line);
              return (
                <g key={n.id} className="sc-printed-note" data-lit={active.some((a) => a.id === n.id)}>
                  {ledger.map((l) => (
                    <path key={l} d={'M' + (cx - 9) + ' ' + l + 'h18'} stroke="currentColor" />
                  ))}
                  <text x={cx - 8} y={y + 4} textAnchor="end" fontSize="15">
                    {showAccidental && accidentalGlyph(accidental)}
                  </text>
                  <ellipse cx={cx} cy={y} rx="5.8" ry="3.9" transform={'rotate(-18 ' + cx + ' ' + y + ')'} />
                </g>
              );
            })}
          </g>
        );
      })}
      <StaffCues layout={layout} spans={gestures} activeAt={new Set(active.map(a => a.at))} bottom={cueBottom} stacked={geometry.cueLanes === 2} seek={seek} />
      {position >= from && (position < to || parked && position === to) && <line className="sc-score-playhead" data-playhead-time={position}
        x1={xAt(position)} x2={xAt(position)} y1={tab ? 31 : 12} y2={tab ? 99 : 76} />}
    </svg>
  );
}

export function ScoreReader({
  notes: events,
  position,
  start,
  end,
  seek,
  view,
  label = "Playback score",
  alignNotation = false,
  beside,
}: {
  notes: ScoreNote[];
  position: number;
  start: number;
  end: number;
  seek: (ms: number) => void;
  view: ScoreView;
  label?: string;
  alignNotation?: boolean;
  beside: boolean;
}) {
  const { audition } = useScoreAudio();
  const playNote = (midi: number) => audition(midi, true);
  const notes = useMemo(() => events.filter(isScoreNote), [events]);
  const cues = useMemo(() => events.filter(n => n.cue), [events]);
  // Pair one harmony line above the staff with fret-anchored techniques on TAB.
  // Keep every cue for the timing model, including hidden uncertainty metadata.
  const printed = useMemo(() => cues.filter(event => {
    const mark = event.cue?.kind === 'text' && guitarTechnique(event.cue.text);
    if (mark && mark.shape === 'uncertain') return false;
    return !alignNotation || (view === 'Guitar tab') === !!mark;
  }), [cues, alignNotation, view]);
  const cueLanes = useMemo(() => new Set(printed.map(event => event.cue?.kind)).size, [printed]);
  const timed = useMemo(() => timedEvents(notes, end), [notes, end]);
  const spans = useMemo(() => notationSpans(barMarkers(events), start, end, timed, cues), [events, start, end, timed, cues]);
  const opening = useMemo(() => {
    const firstEvent = events.find(event => (isScoreNote(event) || event.cue) && event.at >= start && event.at < end);
    return Math.min(firstEvent?.at ?? end, spans[0]?.marker.at ?? end);
  }, [events, spans, start, end]);
  const lastBar = spans.at(-1);
  const closing = useMemo(() => {
    if (!lastBar || timed.some(event => event.end > lastBar.end)
      || cues.some(cue => cue.at >= lastBar.end && cue.at < end)) return null;
    return lastBar.end;
  }, [timed, cues, lastBar, end]);
  // Hold the visual cursor through empty lead-in and tail. Playback uses the video clock.
  const tab = view === 'Guitar tab';
  const fretboard = view === 'Fretboard';
  const guitarView = tab || fretboard;
  const piano = view === 'Piano';
  const staff = view === 'Staff';
  const parked = closing !== null && position >= closing;
  const cursor = parked ? closing : Math.max(position, opening);
  const currentBar = parked ? spans.length - 1 : spans.findIndex(span => cursor >= span.marker.at && cursor < span.end);
  const activeBar = spans[currentBar];
  const rhythm = useMemo(() => activeBar && quantizeBar(activeBar, timed), [activeBar, timed]);
  const writtenKey = scoreKey(events)?.keySignature;
  const sheet = useRef<HTMLElement>(null);
  const [measureCount, setMeasureCount] = useState(beside ? 1 : 2);
  const [guitarWidth, setGuitarWidth] = useState(350);
  const [staffWidth, setStaffWidth] = useState(350);
  useLayoutEffect(() => {
    if (!sheet.current) return;
    const panel = sheet.current;
    const observer = new ResizeObserver(([{ contentRect: { width } }]) => {
      setMeasureCount(width >= 790 ? 3 : width >= 480 ? 2 : 1);
      if (alignNotation) {
        setStaffWidth(Math.max(350, Math.floor(width)));
        return;
      }
      if (staff) {
        const drawing = panel.querySelector<SVGSVGElement>('.sc-playback-staff, .score-engraving');
        const bounds = drawing?.getBoundingClientRect();
        if (drawing && bounds?.height) {
          const minWidth = width >= 790 ? 760 : width >= 480 ? 545 : 305;
          setStaffWidth(Math.max(minWidth, Math.floor(bounds.width * drawing.viewBox.baseVal.height / bounds.height)));
        }
      }
      if (guitarView) {
        const drawing = panel.querySelector<SVGSVGElement>('.sc-playback-tab, .sc-playback-fretboard');
        const bounds = drawing?.getBoundingClientRect();
        if (drawing && bounds?.height) {
          const drawingHeight = fretboard ? fretboardHeight : drawing.viewBox.baseVal.height;
          const viewportWidth = fretboard ? width : bounds.width;
          setGuitarWidth(Math.max(fretboard ? 180 : 350, Math.floor(viewportWidth * drawingHeight / bounds.height)));
        }
      }
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [alignNotation, fretboard, guitarView, staff]);
  const width = guitarView && !alignNotation ? guitarWidth : staffWidth;
  const geometry = useMemo(() => {
    if (tab) return { width, measures: measureCount, top: 16, bottom: 119, cueLanes, aligned: alignNotation };
    const fifths = findKey(writtenKey)?.count ?? 0;
    const pitches = notes.filter(isPitched).flatMap(note => [note, ...(note.grace ?? [])]
      .map(pitch => 78 - staffPitch(pitch, fifths).step * 4.5));
    // Reserve the whole score's pitch range so a new measure cannot change the scale.
    return { width, measures: measureCount, cueLanes, aligned: alignNotation,
      top: Math.min(10, ...pitches.map(y => y - 38)), bottom: Math.max(98, ...pitches.map(y => y + 23)) };
  }, [notes, width, measureCount, writtenKey, tab, cueLanes, alignNotation]);
  const firstBar = spans[0];
  const freeStart = activeBar?.marker.at ?? (lastBar && cursor >= lastBar.end ? lastBar.end : start);
  const freeEnd = activeBar?.end ?? (firstBar && cursor < firstBar.marker.at ? firstBar.marker.at : end);
  const freeNotes = useMemo(() => timed.filter(({ note, end: release }) => note.at < freeEnd && release > freeStart)
    .map(({ note, end: release }) => note.at < freeStart ? { ...note, at: freeStart, release } : note),
  [timed, freeStart, freeEnd]);
  const boardPageStart = Math.floor(currentBar / measureCount) * measureCount;
  const boardBars = (fretboard || piano) && activeBar ? spans.slice(boardPageStart, boardPageStart + measureCount) : [];
  const timing = {
    untimed: events.length === 0,
    cues, cursor, position, end, seek,
    from: Math.max(boardBars[0]?.marker.at ?? freeStart, opening),
    to: boardBars.at(-1)?.end ?? freeEnd,
    barStarts: boardBars.map(bar => bar.marker.at),
    firstBarNumber: boardBars[0]?.number ?? 1,
    currentBar: activeBar?.marker.at,
  };
  const active = (fretboard || piano) && !parked ? soundingNotes(notes, position, end) : [];
  return (
    <section ref={sheet} data-cue-lanes={cueLanes} data-aligned-notation={alignNotation || undefined}
      className={`score-reader sc-sheet-reader${staff || tab ? ' sc-reader-notation' : ''}${beside ? ' sc-reader-beside' : ''}`} aria-label={label}>
      {fretboard ? <PlaybackFretboard notes={timed} active={active} width={width} timing={timing}
        scopeStart={freeStart} scopeEnd={freeEnd} fifths={findKey(writtenKey)?.count ?? 0} playNote={playNote} />
        : piano ? <PlaybackPiano notes={notes} active={active} timing={timing} playNote={playNote} />
        :
        activeBar && rhythm && !rhythm.warning ? (
          <PlaybackBarSystem spans={spans} events={timed} current={currentBar} cues={printed} keySignature={writtenKey}
            position={cursor} active={parked ? [] : activeEvents(notes, position, end)} seek={seek} geometry={geometry} tab={tab} />
        ) : (
          <PhraseStaff notes={freeNotes} cues={printed} start={freeStart} position={position} cursor={cursor}
            geometry={geometry} parked={parked} end={freeEnd} seek={seek} keySignature={writtenKey} tab={tab} />
        )
      }
    </section>
  );
}
