import { useMemo } from 'react';
import { guitarTechnique } from './GuitarTechnique';
import { tabSpans } from './TabTechnique';
import { layoutStaffCues, StaffCues } from './StaffCues';
import type { GraceNote, ScoreNote } from '../../shared/score';
import { GraceNotes, graceAccidentals, spaceForGraceNotes } from './GraceNotes';
import { StaffKeySignature, TrebleClef } from './StaffKeySignature';
import { accidentalGlyph, findKey, keyAccidental } from '../../shared/keySignature';
import { guitarPositionsByAttack, tabStringLines } from './guitarPositions';
import { isPitched, noteLabel, staffPitch } from '../../shared/score';
import { barFraction, rhythmNames, type BarSpan, quantizeBar } from '../../shared/scoreBars';

type StaffSelection = { ids: string[]; choose: (id: string, extend: boolean) => void };

const staffLines = [33, 42, 51, 60, 69];
const musicNote: Record<number, string> = { 1: '\uE1D2', 2: '\uE1D3', 4: '\uE1D5', 8: '\uE1D7', 16: '\uE1D9', 32: '\uE1DB' };
const musicRest: Record<number, string> = { 1: '\uE4E3', 2: '\uE4E4', 4: '\uE4E5', 8: '\uE4E6', 16: '\uE4E7', 32: '\uE4E8' };
const musicMeter = (digits: string) => [...digits].map(digit => String.fromCharCode(0xe080 + Number(digit))).join('');

export function RhythmGlyph({ value, rest }: { value: number; rest: boolean }) {
  return <svg aria-hidden="true" className="sc-rhythm-glyph" viewBox="0 0 28 30">
    {rest && value <= 2 && <path d="M5 16h18" stroke="currentColor" strokeWidth=".8" />}
    <text x={14} y={rest ? 16 : value === 1 ? 15 : 24} textAnchor="middle">
      {(rest ? musicRest : musicNote)[value]}
    </text>
  </svg>;
}

function RestGlyph({ value, x }: { value: number; x: number }) {
  if (value <= 2) return <rect x={x - 4} y={value === 1 ? 42 : 47} width="8" height="4" />;
  if (value === 4) return <path transform={`translate(${x} 50)`}
    d="m-2-9 5 7-3 4 3 4c-5-2-7 0-3 4-6-2-6-7-2-7l-3-4 3-5z" />;
  return <g transform={`translate(${x} 49)`}>
    <path d={value === 8 ? 'M-3-3q4 4 6 0l-4 13' : 'M-4-6q4 4 7 0l-6 17m-2-10q4 4 6 0'}
      fill="none" stroke="currentColor" strokeWidth="1.5" />
    <circle cx={value === 8 ? -3 : -4} cy={value === 8 ? -3 : -6} r="2" />
    {value === 16 && <circle cx="-5" cy="1" r="2" />}
  </g>;
}

export function BarStaff({ span, rhythm, cues, keySignature, position, active, seek, selection }: {
  span: BarSpan; rhythm: ReturnType<typeof quantizeBar>; cues: ScoreNote[]; keySignature?: string;
  position: number; active: { id: string }[]; seek: (at: number) => void;
  selection?: StaffSelection;
}) {
  const fifths = findKey(keySignature)?.count ?? 0;
  const pitchYs = pitchesIn(rhythm, fifths);
  const staffTop = Math.min(0, ...pitchYs.map(y => y - 36));
  const staffBottom = Math.max(113, ...pitchYs.map(y => y + 34));
  const startX = 80 + Math.abs(fifths) * 10;
  const width = startX + Math.max(250, (rhythm.fractions.length - 1) * 23) + 24;
  const finish = width - 30;
  const positions = rhythm.subdivisions.includes(8) ? spacedSlots(rhythm, startX, finish, fifths, false)
    : rhythm.fractions.map(fraction => startX + fraction * (finish - startX));
  const layout = placeGraceNotes(rhythm, positions, finish - startX);
  const inBar = cues.filter(cue => cue.at >= span.marker.at && cue.at < span.end);
  const xAt = (at: number) => positionInBar(span, rhythm, layout.slotPositions, at);
  const labels = layoutStaffCues(inBar, xAt, 8, width - 8, attackPositions([{ rhythm, ...layout }]));
  const stacked = new Set(labels.map(label => label.kind)).size === 2;
  const cueBottom = staffTop - 4;
  const cueHeight = labels.length ? (stacked ? 54 : 28) : 0;
  const top = staffTop - cueHeight;
  const bottom = rhythm.warning ? staffTop : staffBottom;
  return <>
    {(!rhythm.warning || labels.length > 0) && <svg className="sc-bar-staff" viewBox={`0 ${top} ${width} ${bottom - top}`}
      style={{ height: (rhythm.warning ? 0 : 108) + cueHeight }}>
      {!rhythm.warning && <EngravedBar span={span} rhythm={rhythm} keySignature={keySignature} position={position} active={active} seek={seek} selection={selection}
        left={8} startX={startX} endX={width - 14} header showMeter {...layout} />}
      {labels.length > 0 && <StaffCues layout={labels} bottom={cueBottom} stacked={stacked} seek={seek} />}
    </svg>}
    {rhythm.warning && <p className="sc-bar-warning" role="status">{rhythm.warning}</p>}
  </>;
}

const staffY = (step: number) => 78 - step * 4.5;
type Rhythm = ReturnType<typeof quantizeBar>;
// Snap technique marks to engraved attacks, leaving the playhead and seek times in performance time.
function attackPositions(layouts: { rhythm: Rhythm; slotPositions: number[] }[]) {
  const positions = new Map<number, number>();
  for (const { rhythm, slotPositions } of layouts) {
    for (const part of rhythm.parts) {
      if (part.note && !part.tieIn) positions.set(part.note.at, slotPositions[part.at]);
    }
  }
  return positions;
}

function positionInBar(span: BarSpan, rhythm: Rhythm, positions: number[], at: number) {
  const fraction = Math.min(1, (at - span.marker.at) / (span.end - span.marker.at));
  const { fractions } = rhythm;
  const right = Math.max(1, fractions.findIndex(point => point >= fraction));
  const left = right - 1;
  const progress = (fraction - fractions[left]) / (fractions[right] - fractions[left]);
  return positions[left] + progress * (positions[right] - positions[left]);
}

function pitchesIn(rhythm: Rhythm, fifths: number) {
  return rhythm.parts.flatMap(({ note }) => note && isPitched(note)
    ? [note, ...(note.grace ?? [])].map(pitch => staffY(staffPitch(pitch, fifths).step)) : []);
}

function placeGraceNotes(rhythm: Rhythm, positions: number[], room: number) {
  const graceBySlot: GraceNote[][] = positions.map(() => []);
  for (const { note, at, tieIn } of rhythm.parts) {
    if (note?.grace && !tieIn) graceBySlot[at].push(...note.grace);
  }
  const spacing = spaceForGraceNotes(positions, graceBySlot.map(notes => notes.length), room);
  return { graceBySlot, slotPositions: spacing.positions, graceStep: spacing.step };
}

function spacedSlots(rhythm: Rhythm, start: number, finish: number, fifths: number, spaceForTab: boolean) {
  const alterations = new Map<number, number>();
  const accidentalSlots = new Set<number>();
  const end = rhythm.fractions.length - 1;
  const columns = [...new Set([0, ...rhythm.parts.map(part => part.at), end])];
  for (const part of rhythm.parts) {
    if (!part.note || !isPitched(part.note)) continue;
    const { step, accidental } = staffPitch(part.note, fifths);
    if (!part.tieIn && accidental !== (alterations.get(step) ?? keyAccidental(fifths, step))) accidentalSlots.add(part.at);
    alterations.set(step, accidental);
  }
  const gaps = columns.slice(1).map((slot, i) =>
    Math.max(slot === end ? 10 : accidentalSlots.has(slot) ? 23 : 15,
      (finish - start) * (rhythm.fractions[slot] - rhythm.fractions[columns[i]])));
  const total = gaps.reduce((sum, gap) => sum + gap, 0);
  const room = finish - start;
  // Keep fret numbers apart even when several attacks land on adjacent subdivisions.
  const minimum = spaceForTab ? Math.min(19, room / gaps.length) : 0;
  const space = gaps.map(gap => minimum + gap / total * (room - minimum * gaps.length));
  let x = start;
  let left = 0;
  return rhythm.fractions.map((fraction, slot) => {
    while (columns[left + 1] < slot) x += space[left++];
    const right = columns[left + 1];
    return x + space[left] *
      (fraction - rhythm.fractions[columns[left]]) / (rhythm.fractions[right] - rhythm.fractions[columns[left]]);
  });
}

function EngravedBar({ span, rhythm, keySignature, position, active, seek, tab, left, startX, endX, header, showMeter, beam, slotPositions, graceBySlot, graceStep, fingerings, selection }: {
  span: BarSpan; rhythm: Rhythm; keySignature?: string; position: number; active: { id: string }[];
  seek: (at: number) => void; tab?: boolean; left: number; startX: number; endX: number;
  header?: boolean; showMeter?: boolean; beam?: boolean;
  slotPositions: number[]; graceBySlot: GraceNote[][]; graceStep: number;
  fingerings?: ReturnType<typeof guitarPositionsByAttack>;
  selection?: StaffSelection;
}) {
  const fifths = tab ? 0 : findKey(keySignature)?.count ?? 0;
  const [numerator, denominator] = span.marker.bar.meter.split('/');
  const meterTop = tab ? 59 : 42;
  const accidentals = new Map<number, number>();
  const graceMarks = new Map<number, boolean[]>();
  const notation = rhythm.parts.map(part => {
    if (!tab && graceBySlot[part.at].length && !graceMarks.has(part.at)) {
      graceMarks.set(part.at, graceAccidentals(graceBySlot[part.at], fifths, accidentals));
    }
    const pitch = part.note && isPitched(part.note) ? staffPitch(part.note, fifths) : null;
    const showAccidental = pitch && !part.tieIn &&
      pitch.accidental !== (accidentals.get(pitch.step) ?? keyAccidental(fifths, pitch.step));
    if (pitch) accidentals.set(pitch.step, pitch.accidental);
    return { ...part, pitch, showAccidental };
  });
  const pitchYs = tab ? [] : pitchesIn(rhythm, fifths);
  const x = (slot: number) => slotPositions[slot];
  const lines = tab ? tabStringLines : staffLines;
  const activeIds = new Set(active.map(note => note.id));
  const fraction = (position - span.marker.at) / (span.end - span.marker.at);
  const lastPieces = new Map<string, number>();
  for (const part of notation) if (part.note && activeIds.has(part.note.id)) {
    if (!lastPieces.has(part.note.id) || rhythm.fractions[part.at] <= fraction)
      lastPieces.set(part.note.id, part.at);
  }
  const beamYs = new Map<number, number>();
  const beams: { from: number; to: number; y: number; slope: number; value: number }[] = [];
  if (!tab) {
    let run: typeof notation = [];
    const flush = () => {
      if (run.length > 1) {
        const first = run[0], last = run[run.length - 1];
        const from = x(first.at) + 5, to = x(last.at) + 5;
        const slope = Math.max(-7, Math.min(7, staffY(last.pitch!.step) - staffY(first.pitch!.step)));
        const y = Math.min(...run.map(part => staffY(part.pitch!.step))) - 22 - Math.max(0, slope);
        for (const part of run) beamYs.set(part.at, y + slope * (x(part.at) + 5 - from) / (to - from));
        beams.push({ from, to, y, slope, value: first.denominator });
      }
      run = [];
    };
    const counts = new Map<number, number>();
    notation.forEach(part => counts.set(part.at, (counts.get(part.at) ?? 0) + 1));
    let beat = 0;
    for (const [index, count] of rhythm.subdivisions.entries()) {
      const beamTuplet = (rhythm.tuplets[index] ?? 0) >= 6;
      for (const part of notation.filter(part => part.at >= beat && part.at < beat + count)) {
        if (!part.pitch || part.denominator < (beam || beamTuplet ? 8 : 32) || counts.get(part.at) !== 1) { flush(); continue; }
        const previous = run.at(-1);
        if (previous && (previous.until !== part.at || previous.denominator !== part.denominator)) flush();
        run.push(part);
      }
      flush();
      beat += count;
    }
  }
  let slot = 0;
  return <g role="group" aria-label={`${span.marker.bar.meter} ${tab ? 'bar in guitar tab' : 'bar in staff notation'}`}>
    {lines.map(y => <path key={y} d={`M${left} ${y}H${endX}`} className="sc-staff-rule" stroke="currentColor" opacity=".46" />)}
    <path d={`${header ? `M${left} ${lines[0]}V${lines.at(-1)} ` : ''}M${span.final ? endX - 4 : endX} ${lines[0]}V${lines.at(-1)}`}
      className="sc-measure-rule" stroke="currentColor" />
    {span.final && <path data-final-barline="" d={`M${endX} ${lines[0]}V${lines.at(-1)}`}
      stroke="currentColor" strokeWidth="3" />}
    {header && (tab ? <text className="sc-tab-heading" x={left + 14} y="54" textAnchor="middle">
      <tspan x={left + 14}>T</tspan><tspan x={left + 14} dy="12">A</tspan><tspan x={left + 14} dy="12">B</tspan>
    </text> : <TrebleClef x={left + 8} y={60} />)}
    {header && !tab && <StaffKeySignature count={fifths} x={left + 38} gap={10} y={staffY} name={keySignature} />}
    {showMeter && <g className="sc-staff-meter" textAnchor="middle" aria-hidden="true">
      <text className="sc-music-glyph sc-music-meter-digit" x={startX - 22} y={meterTop}>
        {musicMeter(numerator)}
      </text>
      <text className="sc-music-glyph sc-music-meter-digit" x={startX - 22} y={meterTop + 18}>
        {musicMeter(denominator)}
      </text>
    </g>}
    {rhythm.subdivisions.map((count, beat) => {
      const from = slot;
      slot += count;
      const tuplet = rhythm.tuplets[beat];
      if (!tuplet) return null;
      const left = x(from) - 5, right = x(slot) - 9;
      const y = tab ? 26 : Math.min(16, ...pitchYs.map(pitchY => pitchY - 32));
      const mid = (left + right) / 2;
      return <g key={from} role="group" aria-label={tuplet === 3 ? 'Triplet 3 in the time of 2' : `${tuplet === 5 ? 'Quintuplet' : tuplet === 6 ? 'Sextuplet' : 'Septuplet'} ${tuplet} in the time of 4`}>
        <path d={`M${left} ${y + 5}v-4H${mid - 6} M${mid + 6} ${y + 1}H${right}v4`} fill="none" stroke="currentColor" />
        <text x={mid} y={y + 5} fontSize="11" textAnchor="middle">{tuplet}</text>
      </g>;
    })}
    {beams.map(({ from, to, y, slope, value }) => <g key={from} aria-hidden="true">
      <path d={`M${from} ${y}L${to} ${y + slope}`} stroke="currentColor" strokeWidth="3.6" />
      {value >= 16 && <path d={`M${from} ${y + 6}L${to} ${y + slope + 6}`} stroke="currentColor" strokeWidth="3" />}
      {value === 32 && <path d={`M${from} ${y + 12}L${to} ${y + slope + 12}`} stroke="currentColor" strokeWidth="3" />}
    </g>)}
    {graceBySlot.map((notes, at) => notes.length > 0 &&
      <GraceNotes key={at} notes={notes} x={x(at)} step={graceStep} fifths={fifths} yAt={staffY} marks={graceMarks.get(at)} tab={tab} />)}
    {notation.map(({ note, pitch, showAccidental, at, until, denominator: value, dotted, tieIn, tieOut }, i) => {
      const cx = x(at);
      const name = `${dotted ? 'dotted ' : ''}${rhythmNames[value]}`;
      if (!note || !pitch || !isPitched(note)) return <g key={i} transform={tab ? 'translate(0 54)' : undefined} aria-label={name + ' rest'}>
        {beam || value === 32 ? <text className="sc-music-glyph" x={cx} y={value === 1 ? 42 : 51} fontSize="36" textAnchor="middle">{musicRest[value]}</text>
          : <RestGlyph x={cx} value={value} />}
        {dotted && <circle cx={cx + 9} cy={53} r="1.5" />}
      </g>;
      const { step, accidental } = pitch;
      const cy = staffY(step);
      const ledger: number[] = [];
      for (let y = 78; y <= cy; y += 9) ledger.push(y);
      for (let y = 24; y >= cy; y -= 9) ledger.push(y);
      const lit = lastPieces.get(note.id) === at;
      const finger = fingerings?.get(note.id);
      const tabY = finger ? tabStringLines[finger.s] : 107;
      const tailX = until === rhythm.fractions.length - 1 ? endX : x(until);
      const choose = (extend: boolean) => {
        selection?.choose(note.id, extend);
        if (!selection || !extend) seek(Math.max(span.marker.at, note.at));
      };
      return <g key={note.id + ':' + at} role="button" tabIndex={0}
        className={tab ? 'sc-tab-note' : 'sc-printed-note'} data-lit={lit}
        aria-label={`${noteLabel(note)}, ${name}${tieIn ? ', tied' : ''}`}
        aria-pressed={selection?.ids.includes(note.id)}
        onClick={e => choose(e.shiftKey)}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            choose(e.shiftKey);
          }
        }}>
        {tab ? <>
          <text x={cx} y={tabY} dominantBaseline="central" textAnchor="middle">{finger?.f ?? noteLabel(note)}</text>
          {tieOut && <path d={`M${cx + 2} ${tabY + 5}Q${(cx + tailX) / 2} ${tabY + 14} ${tailX - 4} ${tabY + 5}`}
            fill="none" stroke="currentColor" />}
          {tieIn && at === 0 && note.at < span.marker.at && <path d={`M${cx - 16} ${tabY + 5}q6 7 13 0`} fill="none" stroke="currentColor" />}
        </> : <>
          {ledger.map(y => <path key={y} d={`M${cx - 8} ${y}h16`} stroke="currentColor" />)}
          {showAccidental && <text x={cx - 7} y={cy + 4} textAnchor="end" fontSize="15">
            {accidentalGlyph(accidental)}
          </text>}
          <ellipse cx={cx} cy={cy} rx={beam ? 5.15 : 5.8} ry={beam ? 3.45 : 3.9} transform={`rotate(-18 ${cx} ${cy})`}
            stroke="currentColor" strokeWidth={value < 4 ? 1.25 : 0.65}
            fill={value < 4 ? 'var(--sc-bar-paper, #fffdf5)' : 'currentColor'} />
          {value > 1 && <path d={`M${cx + 5} ${cy - 1}V${beamYs.get(at) ?? cy - 24}`} stroke="currentColor" />}
          {value >= 8 && !beamYs.has(at) && <path d={Array.from({ length: Math.log2(value) - 2 }, (_, i) => `M${cx + 5} ${cy - 24 + i * 4}q8 4 4 10`).join(' ')}
            fill="none" stroke="currentColor" />}
          {dotted && <circle cx={cx + 9} cy={cy + (step % 2 ? 0 : -3)} r="1.5" />}
          {tieOut && <path d={`M${cx + 2} ${cy + 5}Q${(cx + tailX) / 2} ${cy + 14} ${tailX - 4} ${cy + 5}`}
            fill="none" stroke="currentColor" />}
          {tieIn && at === 0 && note.at < span.marker.at && <path d={`M${cx - 16} ${cy + 5}q6 7 13 0`} fill="none" stroke="currentColor" />}
        </>}
      </g>;
    })}
  </g>;
}

export type PlaybackStaffGeometry = { width: number; top: number; bottom: number; measures: number; cueLanes: number; aligned: boolean };
export function playbackViewBox({ width, top, bottom, cueLanes }: PlaybackStaffGeometry, cueBottom: number, yOffset = 0) {
  const musicTop = top + yOffset;
  const viewTop = cueLanes ? Math.min(musicTop, cueBottom - (cueLanes === 2 ? 26 : 0) - 24) : musicTop;
  return `0 ${viewTop} ${width} ${bottom + yOffset - viewTop}`;
}

export function PlaybackBarSystem({ spans, events, current, cues, keySignature, position, active, seek, geometry, tab = false }: {
  spans: BarSpan[]; events: Parameters<typeof quantizeBar>[1]; current: number; cues: ScoreNote[]; keySignature?: string;
  position: number; active: { id: string; at: number }[]; seek: (at: number) => void; geometry: PlaybackStaffGeometry; tab?: boolean;
}) {
  const { width, top, measures: count, aligned } = geometry;
  const first = Math.floor(current / count) * count;
  const fifths = tab && !aligned ? 0 : findKey(keySignature)?.count ?? 0;
  const spaceForTab = tab || aligned;
  const layouts = useMemo(() => {
    let left = 10;
    const clefSpace = 61 + Math.abs(fifths) * 10;
    const bodyWidth = (width - 20 - clefSpace) / count;
    return spans.slice(first, first + count).map((span, index) => {
      const rhythm = quantizeBar(span, events);
      const header = index === 0;
      const showMeter = header || span.marker.bar.meter !== spans[first + index - 1].marker.bar.meter;
      const startX = left + (header ? 76 + Math.abs(fifths) * 10 : showMeter ? 40 : 15);
      const endX = left + bodyWidth * Math.max(.5, barFraction(span)) + (header ? clefSpace : 0);
      const finish = endX - 12;
      const positions = spacedSlots(rhythm, startX, finish, fifths, spaceForTab);
      const layout = { span, rhythm, left, header, showMeter, startX, endX,
        ...placeGraceNotes(rhythm, positions, finish - startX) };
      left = endX;
      return layout;
    });
  }, [spans, events, first, count, fifths, width, spaceForTab]);
  const fingerings = useMemo(
    () => tab ? guitarPositionsByAttack(events.map(event => event.note).filter(isPitched)) : undefined,
    [tab, events],
  );
  const last = layouts[layouts.length - 1];
  const xAt = (at: number) => {
    if (at >= last.span.end) return last.endX;
    const bar = layouts.find(item => at >= item.span.marker.at && at < item.span.end) ?? layouts[0];
    return positionInBar(bar.span, bar.rhythm, bar.slotPositions, at);
  };
  const attacks = useMemo(() => {
    const positions = attackPositions(layouts);
    // An anticipated downbeat can be printed as a tie-in, including at the start of a clip.
    for (const { rhythm, span, slotPositions } of layouts) {
      for (const { note, at, tieIn } of rhythm.parts) {
        if (note && tieIn && at === 0 && span.marker.at - note.at <= 60) positions.set(note.at, slotPositions[at]);
      }
    }
    return positions;
  }, [layouts]);
  const timed = cues.filter(event => {
    const onAttack = event.cue?.kind === 'text' && guitarTechnique(event.cue.text) && attacks.has(event.at);
    return onAttack || (event.at >= layouts[0].span.marker.at && event.at < last.span.end);
  });
  const labels = layoutStaffCues(timed, xAt, 10, width - 8, attacks);
  const gestures = useMemo(() => fingerings && tabSpans(events.flatMap(({ note }) => {
    const x = attacks.get(note.at);
    const fret = fingerings.get(note.id);
    return x === undefined || !fret ? [] : [{ ...fret, at: note.at, x }];
  }), last.endX), [events, fingerings, attacks, last.endX]);
  const activeAt = new Set(active.map(a => a.at));
  // The staff bounds already reserve room for the highest stems, beams and tuplet marks.
  const labelBottom = tab ? 14 : top - 4;
  return <div className="sc-playback-system">
    <svg className={tab ? "sc-playback-staff score-engraving sc-playback-tab" : "sc-playback-staff"} viewBox={playbackViewBox(geometry, labelBottom)}
      preserveAspectRatio={tab && !aligned ? "xMidYMid meet" : "xMinYMid meet"} role="group" aria-label={tab ? "Guitar tab" : "Playback staff"}>
      {layouts.map((layout, index) => <g key={layout.span.marker.id}>
        <text x={layout.header ? layout.startX - 16 : layout.left + 4} y="26" className="sc-measure-number"
          textAnchor={layout.span.pickup ? 'end' : undefined} data-current={first + index === current}>
          {layout.span.pickup ? 'Pickup' : layout.span.number}
        </text>
        {layout.rhythm.warning
          ? <g><path d={(tab ? tabStringLines : staffLines).map(y => `M${layout.left} ${y}H${layout.endX}`).join(' ')} stroke="currentColor" opacity=".4" />
            <text x={layout.startX} y="57" fontSize="12">Unquantized measure</text></g>
          : <EngravedBar {...layout} keySignature={keySignature} position={position} active={active} seek={seek} tab={tab} fingerings={fingerings} beam />}
      </g>)}
      <StaffCues layout={labels} spans={gestures} activeAt={activeAt} bottom={labelBottom} stacked={geometry.cueLanes === 2} seek={seek} />
      <line className="sc-score-playhead" data-playhead-time={position} x1={xAt(position)} x2={xAt(position)}
        y1={tab ? 31 : 27} y2={tab ? 99 : 88} />
    </svg>
  </div>;
}
