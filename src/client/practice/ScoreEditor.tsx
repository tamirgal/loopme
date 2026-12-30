import { BarEditor } from './BarEditor';
import { closestTimingPoint, readSnapMode, readTimingZoom, rememberTiming } from './scoreTimingPreferences';
import { barMarkers, barNoteLength, barSpanAt, notationSpans, rhythmNames, type BarMarker } from '../../shared/scoreBars';
import { RhythmGlyph } from './BarStaff';
import { StaffKeySignature, TrebleClef } from './StaffKeySignature';
import { accidentalGlyph, findKey, keyAccidental, keySignatures } from '../../shared/keySignature';
import { CueEditor, CueReadout } from './ScoreCues';
import { useScoreAudio } from './useScoreAudio';
import type { useScoreHistory } from './useScoreHistory';
import { TimeField } from './TimeField';
import { ScoreIcon, ScoreIconButton } from './ScoreIconButton';
import { ScoreTimeline } from './ScoreTimeline';
import { guitarPositionsByAttack } from './guitarPositions';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { fmtTime, parseTimeInput, type PracticeLoop } from '../../shared/practice';
import {
  isPitched, isScoreNote, maxGraceNotes, scoreKey, staffPitch, matchesPitch, type InputPitch as Pitch,
  type PitchedNote,
  eventEnd,
  latestNoteStart,
  noteLabel,
  pitchName,
  activeEvents, timedEvents,
  tuning,
  writtenPitch,
  type ScoreNote, type SelectionCommand,
} from '../../shared/score';
import { namespace } from '../../shared/deployment';
import './score.css';

const followKey = namespace + 'score-follow-playback';

export type Instrument = 'Guitar' | 'Piano' | 'Staff';
const stamp = (ms: number) => fmtTime(ms) + '.' + String(ms % 1000).padStart(3, '0');
const keys = Array.from({ length: 24 }, (_, i) => i);
const whiteKeys = keys.filter((i) => ![1, 3, 6, 8, 10].includes(i % 12));
const fretsInView = 6;
const lastFretWindowStart = 24 - fretsInView + 1;

function InstrumentInput({
  instrument,
  active,
  enter,
  setInstrument,
  fretFocusId, lowFret, highFret,
  position, cursor, keySignature, setKeySignature,
}: {
  instrument: Instrument;
  setInstrument: (i: Instrument) => void;
  active: PitchedNote[];
  enter: (pitch: Pitch, at: number) => void;
  fretFocusId?: string;
  lowFret?: number;
  highFret?: number;
  position: () => number;
  cursor: number;
  keySignature: string;
  setKeySignature: (key: string) => void;
}) {
  const contact = useRef<number | null>(null);
  function commit(pitch: Pitch) {
    const at = contact.current ?? position();
    contact.current = null;
    enter(pitch, Math.round(at));
  }
  const [firstFret, setFret] = useState(5);
  const [octave, setOctave] = useState(4);
  const [accidental, setAccidental] = useState('key');
  const fifths = findKey(keySignature)?.count ?? 0;
  const staffAccidental = (step: number) => accidental === 'key' ? keyAccidental(fifths, step) : Number(accidental);
  const [staffStep, setStep] = useState(4);
  const [preview, setPreview] = useState(false);
  const isGuitar = instrument === 'Guitar';
  useLayoutEffect(() => {
    if (!isGuitar || lowFret === undefined || highFret === undefined) return;
    const last = Math.min(highFret, lowFret + fretsInView - 1);
    const centered = Math.floor((lowFret + last - fretsInView + 1) / 2);
    setFret(first => lowFret >= first && last < first + fretsInView ? first
      : Math.max(0, Math.min(lastFretWindowStart, centered)));
  }, [isGuitar, fretFocusId, lowFret, highFret]);
  const firstKey = (octave + 1) * 12;
  const stepOffset = (octave - 4) * 7;
  const latestFirst = [...active].reverse();
  const highlightedNote = (midi: number, string?: number) =>
    latestFirst.find(
      (n) => n.midi === midi && (string === undefined || n.string === undefined || n.string === string),
    );
  const setRange = (d: number) => (isGuitar ? setFret(firstFret + d) : setOctave(octave + d));
  function staffY(step: number) {
    return 104 - (step - stepOffset) * 7;
  }
  function stepUnderPointer(e: MouseEvent<SVGSVGElement>) {
    const matrix = e.currentTarget.getScreenCTM();
    if (!matrix) return staffStep;
    const y = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse()).y;
    return Math.max(-2, Math.min(13, Math.round((104 - y) / 7)));
  }
  function enterStaff(step: number) {
    const alter = staffAccidental(step);
    commit({ midi: writtenPitch(step, alter).midi, step, accidental: alter });
  }
  const keyPicker = <label className="sc-key-picker">Key signature
    <select aria-label="Key signature" value={keySignature} onChange={e => setKeySignature(e.target.value)}>
      <option value="">Unset</option>
      {['major', 'minor'].map(mode => <optgroup key={mode} label={mode === 'major' ? 'Major' : 'Minor'}>
        {keySignatures.filter(key => key.mode === mode).map(key => <option key={key.value}>{key.value}</option>)}
      </optgroup>)}
    </select>
  </label>;
  return (
    <div className="sc-instrument"
      onPointerDownCapture={e => { if (e.isPrimary && e.button === 0) contact.current = position(); }}
      onPointerCancel={() => { contact.current = null; }}
      onKeyDownCapture={e => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) contact.current = position();
      }}>
      <div className="sc-instrument-head">
        <div className="sc-tabs" role="group" aria-label="Note entry method">
          {(['Guitar', 'Piano', 'Staff'] as const).map((i) => (
            <button key={i} aria-pressed={instrument === i} onClick={() => setInstrument(i)}>
              {i}
            </button>
          ))}
        </div>{' '}
        <div className="sc-range">
          <button
            aria-label="Lower instrument range"
            disabled={isGuitar ? firstFret === 0 : octave === 1}
            onClick={() => setRange(-1)}
          >
            −
          </button>
          <span>{isGuitar ? 'Frets ' + firstFret + '–' + (firstFret + fretsInView - 1) : 'Octave ' + octave}</span>
          <button
            aria-label="Higher instrument range"
            disabled={isGuitar ? firstFret === lastFretWindowStart : octave === 7}
            onClick={() => setRange(1)}
          >
            +
          </button>
        </div>
      </div>
      {instrument === 'Staff' && (
        <div className="sc-staff-head">
          {keyPicker}
          <label>
            Accidental{' '}
            <select aria-label="Accidental" value={accidental} onChange={(e) => setAccidental(e.target.value)}>
              <option value="key">From key signature</option>
              <option value={-1}>Flat ♭</option>
              <option value={0}>Natural ♮</option>
              <option value={1}>Sharp ♯</option>
            </select>
          </label>
        </div>
      )}
      {instrument !== 'Staff' && keyPicker}
      {isGuitar && (
        <div className="sc-neck">
          {Array.from({ length: 7 }, (_, row) => (
            <div className="sc-string" key={row}>
              <small>{row > 0 && pitchName(tuning[row - 1])}</small>
              {Array.from({ length: fretsInView }, (_, i) => {
                const fret = firstFret + i;
                if (!row) return <small key={fret}>{fret}</small>;
                const string = row - 1,
                  midi = tuning[string] + fret;
                const highlighted = highlightedNote(midi, string);
                return (
                  <button
                    key={fret}
                    data-lit={highlighted?.at === cursor}
                    data-held={!!highlighted && highlighted.at !== cursor}
                    aria-pressed={highlighted?.at === cursor}
                    aria-label={pitchName(midi) + ', string ' + row + ', fret ' + fret}
                    onClick={() => commit({ midi, string, fret })}
                  >
                    <span>{pitchName(midi).slice(0, -1)}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {instrument === 'Piano' && (
        <div className="sc-piano">
          {keys.map((i) => {
            const midi = firstKey + i,
              black = !whiteKeys.includes(i),
              left = whiteKeys.filter((k) => k < i).length - (black ? 0.31 : 0);
            const highlighted = highlightedNote(midi);
            return (
              <button
                key={i}
                className={black ? 'sc-black' : 'sc-white'}
                aria-label={pitchName(midi)}
                data-lit={highlighted?.at === cursor}
                    data-held={!!highlighted && highlighted.at !== cursor}
                aria-pressed={highlighted?.at === cursor}
                style={{ left: (left * 100) / 14 + '%' }}
                onClick={() => commit({ midi })}
              >
                {!black && pitchName(midi)}
              </button>
            );
          })}
        </div>
      )}
      {instrument === 'Staff' && (
        <svg
          className="sc-staff"
          viewBox="0 0 440 130"
          role="button"
          tabIndex={0}
          aria-label="Treble staff. Click a line or space, or use arrow keys and Enter to add the pitch."
          onFocus={() => setPreview(true)}
          onBlur={() => setPreview(false)}
          onMouseLeave={() => setPreview(false)}
          onKeyDown={(e) => {
            setPreview(true);
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              setStep(Math.max(-2, Math.min(13, staffStep + (e.key === 'ArrowUp' ? 1 : -1))));
            }
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (!e.repeat) enterStaff(staffStep + stepOffset);
            }
          }}
          onMouseMove={(e) => {
            setPreview(true);
            setStep(stepUnderPointer(e));
          }}
          onClick={(e) => {
            const step = stepUnderPointer(e);
            setStep(step);
            enterStaff(step + stepOffset);
          }}
        >
          {[34, 48, 62, 76, 90].map((y) => (
            <path key={y} d={'M12 ' + y + 'H428'} stroke="currentColor" opacity=".5" />
          ))}
          <TrebleClef x={18} y={76} size={48} />
          <StaffKeySignature count={fifths} x={57} gap={12} y={step => 104 - step * 7} name={keySignature} size={44} />
          {active.map((n, i) => {
            const { step, accidental } = staffPitch(n, fifths);
            const y = staffY(step),
              x = active.length === 1 ? 255 : 145 + (i % 6) * 38;
            if (y < 7 || y > 120) return null;
            return (
              <g key={n.id}>
                {accidental !== keyAccidental(fifths, step) &&
                  <text x={x - 8} y={y + 4} textAnchor="end" fontSize="15">{accidentalGlyph(accidental)}</text>}
                <circle cx={x} cy={y} r="6" fill="#c17a15" />
                <text x={x + 12} y={y + 4} fontSize="11">
                  {writtenPitch(step, accidental).name}
                </text>
              </g>
            );
          })}
          {(preview || !active.length) && (
            <g>
              <ellipse
                cx={active.length ? 365 : 255}
                cy={staffY(staffStep + stepOffset)}
                rx="8"
                ry="5"
                fill="#a4610b"
              />
              <text x={active.length ? 378 : 270} y={staffY(staffStep + stepOffset) + 4} fontSize="12">
                {writtenPitch(staffStep + stepOffset, staffAccidental(staffStep + stepOffset)).name}
              </text>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

export function ScoreEditor({
  loop,
  pos,
  position,
  playing,
  seek,
  history,
  instrument,
  setInstrument,
  transport,
  videoToggleRef,
}: {
  videoToggleRef: { current: (() => void) | null };
  transport: { ready: boolean; rate: number; rates: number[]; setRate: (rate: number) => void; play: (at: number) => void; pause: () => void };
  instrument: Instrument;
  setInstrument: (instrument: Instrument) => void;
  loop: PracticeLoop;
  pos: number;
  playing: boolean;
  position: () => number;
  seek: (ms: number) => void;
  history: ReturnType<typeof useScoreHistory>;
}) {
  const [preferredZoom, setZoom] = useState(() => readTimingZoom('time', 1, Number.MAX_SAFE_INTEGER));
  const [snapMode, setSnapMode] = useState(readSnapMode);
  const [anchor, setAnchor] = useState(position);
  const [follow, setFollow] = useState(() => {
    try { return localStorage.getItem(followKey) !== 'off'; } catch { return true; }
  });
  const [chordTime, setChordTime] = useState<number | null>(null);
  const [graceDraft, setGraceDraft] = useState<{ anchor: PitchedNote; pitches: Pitch[] } | null>(null);
  const [savingGrace, setSavingGrace] = useState(false);
  useEffect(() => {
    if (playing) { setChordTime(null); setGraceDraft(null); }
  }, [playing]);
  const audio = useScoreAudio();
  const scoreExcerpt = useRef(false);
  const { audition } = audio;
  const [tryPitches, setTryPitches] = useState(false);
  const [lastStart, setLastStart] = useState<number | null>(null);
  const lastPausedAt = useRef(pos);
  const previousPlaying = useRef(playing);
  const editorStart = useRef<number | null>(null);
  const pendingBreaks = useRef(new Set<number>());
  const breakContact = useRef<number | null>(null);
  const excerpt = useRef<{ from: number; until: number; returnTo: number; previous: number | null } | null>(null);
  useEffect(() => {
    if (!playing) lastPausedAt.current = pos;
    else if (!previousPlaying.current) {
      if (!excerpt.current) setLastStart(editorStart.current ?? lastPausedAt.current);
      editorStart.current = null;
    }
    previousPlaying.current = playing;
  }, [playing, pos]);
  useEffect(() => {
    const clip = excerpt.current;
    if (!clip || !playing) return;
    if (pos >= clip.from && pos < clip.until && (clip.previous === null || pos >= clip.previous)) clip.previous = pos;
    else if (clip.previous !== null) {
      excerpt.current = null;
      seek(clip.returnTo);
    }
  }, [pos, playing, seek]);
  function excerptBounds(at: number) {
    return { from: Math.max(loop.startMs, at - 240), until: Math.min(loop.endMs!, at + 650) };
  }
  function hearOriginal(at: number) {
    const { from, until } = excerptBounds(at);
    audio.stop();
    excerpt.current = { from, until, returnTo: position(), previous: null };
    transport.play(from);
  }
  useEffect(() => { if (playing) audio.stop(); }, [playing, audio.stop]);
  const [chosenIds, setChosenIds] = useState<string[]>([]);
  const [multi, setMulti] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const setSelection = (id: string) => setChosenIds([id]);
  const timingRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const notes = useMemo(() => loop.score?.filter(isScoreNote) ?? [], [loop.score]);
  const cues = useMemo(() => loop.score?.filter(n => n.cue) ?? [], [loop.score]);
  const markers = useMemo(() => barMarkers(loop.score), [loop.score]);
  const [selectedMarker, selectMarker] = useState('');
  const keyRecord = scoreKey(loop.score);
  const keySignature = keyRecord?.keySignature ?? '';
  const end = loop.endMs!;
  const chosen = new Set(chosenIds);
  const group = notes.filter(n => chosen.has(n.id));
  const ids = group.map(n => n.id);
  const selection = ids.length === 1 ? ids[0] : '';
  const selected = notes.find(n => n.id === selection);
  const playbackTime = audio.time ?? pos;
  const sounding = activeEvents(notes, playbackTime, end);
  const active = sounding.filter(isPitched);
  const spans = useMemo(() => notationSpans(markers, loop.startMs, end, timedEvents(notes, end), cues),
    [markers, loop.startMs, end, notes, cues]);
  const pickupSpan = spans[0]?.pickup ? spans[0] : undefined;
  const finalSpan = spans.at(-1);
  const scoreEnd = finalSpan?.final && !markers.some(marker => marker.at === finalSpan.end) ? finalSpan.end : undefined;
  const barredSelection = group.flatMap(note => {
    const span = barSpanAt(spans, note.at);
    return span ? [{ note, span }] : [];
  });
  const restValues = group.every(note => !isPitched(note));
  // A chord tone keeps its place in the navigator when its pitch changes.
  const events = useMemo(() => [...notes].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)), [notes]);
  const selectedStart = events.find(event => chosen.has(event.id))?.at;
  const [replacing, setReplacing] = useState('');
  const replacement = selected && replacing === selected.id;
  const onsets = useMemo(() => {
    const groups: ScoreNote[][] = [];
    for (const note of events) {
      const last = groups[groups.length - 1];
      if (last && last[0].at === note.at) last.push(note);
      else groups.push([note]);
    }
    return groups;
  }, [events]);
  const followingEvents = follow && (playing && !excerpt.current || audio.time !== null && !scoreExcerpt.current);
  const playbackOnset = followingEvents ? Math.max(-1, ...sounding.map(note => note.at)) : -1;
  const playbackEvents = sounding.filter(note => note.at === playbackOnset);
  const playbackIds = playbackEvents.map(note => note.id).join(' ');
  const playbackStep = playbackEvents[0];
  const playbackLabel = playbackEvents.length ? playbackEvents.map(noteLabel).join(' + ') : 'Rest';
  const guitarPositions = useMemo(() => instrument === 'Guitar'
    ? guitarPositionsByAttack(notes.filter(isPitched)) : undefined, [instrument, notes]);
  const fretFocus = followingEvents ? playbackEvents : selected ? [selected] : [];
  const frets = fretFocus.flatMap(note => {
    const fret = guitarPositions?.get(note.id)?.f;
    return fret === undefined ? [] : [fret];
  });
  const lowFret = frets.length ? Math.min(...frets) : undefined;
  const highFret = frets.length ? Math.max(...frets) : undefined;
  const eventButtons = useMemo(() => {
    const playingIds = new Set(playbackIds.split(' '));
    return onsets.map(group => <div className="sc-onset" key={group[0].at} data-chord={group.length > 1 || undefined}
            data-playing={group[0].at === playbackStep?.at || undefined}
            role="group" aria-label={(group.length > 1 ? 'Together at ' : 'At ') + stamp(group[0].at)}>
            {group.map(n => <button key={n.id}
              aria-current={(followingEvents ? n === playbackStep : n.id === replacing && n.id === selection) ? 'step' : undefined}
              data-playing={playingIds.has(n.id) || undefined}
              aria-label={'Select ' + noteLabel(n) + ' at ' + stamp(n.at)} title={noteLabel(n) + ' at ' + stamp(n.at)}
              data-event={n.id}>
              {isPitched(n) ? noteLabel(n) : '𝄽'}
            </button>)}
          </div>);
  }, [onsets, replacing, selection, followingEvents, playbackStep, playbackIds]);
  const eventStrip = useRef<HTMLDivElement>(null);
  const currentIndex = events.findIndex(n => n.id === selection);
  useLayoutEffect(() => {
    const strip = eventStrip.current;
    const button = strip?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!strip || !button) return;
    const bounds = strip.getBoundingClientRect();
    const chord = strip.querySelector<HTMLElement>('.sc-onset[data-playing]')?.getBoundingClientRect();
    const item = chord && chord.width <= bounds.width ? chord : button.getBoundingClientRect();
    if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
    else if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right;
  }, [selection, currentIndex, playbackStep, followingEvents]);
  function adjacent(direction: number) {
    for (let i = direction > 0 ? events.length - 1 : 0; i >= 0 && i < events.length; i -= direction) {
      if (chosen.has(events[i].id)) return events[i + direction];
    }
    for (let i = direction > 0 ? 0 : events.length - 1; i >= 0 && i < events.length; i += direction) {
      if ((events[i].at - cursor) * direction >= 0) return events[i];
    }
  }
  function visitEvent(n?: ScoreNote) {
    if (!n) return;
    choosePitch(n);
    move(n.at, true);
    if (isPitched(n)) audition(n.midi, true);
  }
  const clamp = (ms: number) => Math.max(loop.startMs, Math.min(end, Math.round(ms)));
  const save = async (id: string, change: Partial<ScoreNote> | null) => {
    try {
      await history.save(id, change);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save note.');
    }
  };
  async function changeKeySignature(value: string) {
    if (value === keySignature) return;
    try {
      // Two devices setting a key for the same loop must edit the same Drive record.
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('loopme-key:' + loop.id));
      const hex = Array.from(new Uint8Array(hash).slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
      const id = keyRecord?.id ?? [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16),
        '8' + hex.slice(17, 20), hex.slice(20)].join('-');
      await history.batch([{ id, expected: keyRecord ?? null,
        change: value ? { at: loop.startMs, midi: null, release: null, keySignature: value } : null }]);
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the key signature.'); }
  }
  const consoleRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = consoleRef.current?.closest<HTMLElement>('.sc-panel');
    const header = document.querySelector<HTMLElement>('header.practice-tools');
    if (!panel || !header) return;
    const measure = () => panel.style.setProperty('--sc-header-height', header.offsetHeight + 'px');
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  async function replay(redo: boolean) {
    try {
      await history.replay(redo);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not restore note.');
    }
  }
  function selectEvents(next: string[]) {
    setGraceDraft(null);
    setReplacing('');
    setChosenIds(next);
    setError('');
  }
  async function editGroup(action: SelectionCommand['action'], amount = 0, targets = ids, snappedRelease?: SelectionCommand['snappedRelease']) {
    if (!targets.length) return;
    if (action === 'delete') timingRef.current?.focus({preventScroll:true});
    try {
      await history.batch({ ids: targets, action, amount, snappedRelease });
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not edit the selection.');
    }
  }
  useEffect(() => {
    const section = consoleRef.current?.closest('section');
    function shortcut(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (e.defaultPrevented || target?.closest('input, textarea, select, [contenteditable=true], .sc-transfer-panel, .sc-transfer-trigger')) return;
      const key = e.key.toLowerCase();
      const command = e.ctrlKey || e.metaKey;
      if (key === 'escape' && graceDraft && !savingGrace) setGraceDraft(null);
      else if (!command && (key === 'arrowleft' || key === 'arrowright')) {
        if (target?.closest('.sc-edge-grip')) return;
        const direction = key === 'arrowleft' ? -1 : 1;
        if (e.altKey || e.shiftKey) void editGroup('move', direction * (e.shiftKey ? 1 : 20));
        else visitEvent(adjacent(direction));
      }
      else if (e.altKey) return;
      else if (command && (key === 'z' || key === 'y')) void replay(key === 'y' || e.shiftKey);
      else if (!timingRef.current?.contains(target)) return;
      else if (command && key === 'a') selectEvents(notes.map(n => n.id));
      else if (command) return;
      else if (key === 'escape') { selectEvents([]); setMulti(false); }
      else if (!ids.length) return;
      else if (key === 'delete' || key === 'backspace') void editGroup('delete', 0);
      else if (key === 'arrowup' || key === 'arrowdown') void editGroup('transpose', (key === 'arrowup' ? 1 : -1) * (e.shiftKey ? 12 : 1));
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    function space(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      if (e.key !== ' ' || e.altKey || e.ctrlKey || e.metaKey ||
          el?.closest('textarea,select,[contenteditable=true],input:not([type=range]),.sc-transfer-panel,.sc-transfer-trigger')) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        if (audio.time !== null) audio.stop();
        else toggleVideo();
      }
    }
    section?.addEventListener('keydown', space, true);
    section?.addEventListener('keydown', shortcut);
    return () => {
      section?.removeEventListener('keydown', space, true);
      section?.removeEventListener('keydown', shortcut);
    };
  });
  function enter(pitch: Pitch, pressedAt: number) {
    if (excerpt.current) { excerpt.current = null; transport.pause(); }
    audio.stop();
    if (graceDraft) {
      if (!savingGrace && graceDraft.pitches.length < maxGraceNotes) {
        setGraceDraft(draft => draft && { ...draft, pitches: [...draft.pitches, pitch] });
        audition(pitch.midi, true);
      }
      return;
    }
    if (replacement && chordTime === null) {
      assignPitch(selected, pitch);
      return;
    }
    if (tryPitches) { audition(pitch.midi, true); return; }
    const at = chordTime ?? pressedAt;
    if (at < loop.startMs || at >= end) {
      setError('Move the score playhead inside this loop to add a note.');
      return;
    }
    const old = notes.find((n) => n.at === at && n.midi === pitch.midi);
    const existing = old ?? (selected?.midi === null && selected.at === at ? selected : undefined);
    if (existing) {
      if (!replacement) setSelection(existing.id);
      assignPitch(existing, pitch);
      return;
    }
    const id = crypto.randomUUID();
    if (!playing) audition(pitch.midi);
    if (!replacement) setSelection(id);
    void save(id, { ...pitch, at, release: replacement ? selected.release : null });
  }
  function assignPitch(note: ScoreNote, pitch: Pitch) {
    if (!matchesPitch(note, pitch)) audition(pitch.midi, true);
    void history.batch([{ id: note.id, change: { ...pitchFields, ...pitch }, togglePitch: true }])
      .then(() => setError(''))
      .catch(e => setError(e instanceof Error ? e.message : 'Could not save the pitch.'));
  }
  function addBreak(at: number) {
    at = Math.round(at);
    if (at < loop.startMs || at >= end) {
      setError('Move the playhead inside the loop to add a break.');
      return;
    }
    setChordTime(null);
    setGraceDraft(null);
    if (pendingBreaks.current.has(at)) return;
    const existing = notes.find(n => n.midi === null && n.at === at);
    const id = existing?.id ?? crypto.randomUUID();
    setSelection(id);
    if (!existing) {
      pendingBreaks.current.add(at);
      void save(id, { midi: null, at, release: null }).finally(() => pendingBreaks.current.delete(at));
    }
  }
  function choosePitch(note: ScoreNote) {
    setGraceDraft(null);
    setSelection(note.id);
    setChordTime(null);
    setTryPitches(false);
    setReplacing(note.id);
    setError('');
  }
  function finishPitchEdit() {
    setGraceDraft(null);
    consoleRef.current?.querySelector<HTMLButtonElement>('.sc-tabs [aria-pressed=true]')?.focus({ preventScroll: true });
    if (excerpt.current) move(excerpt.current.returnTo);
    audio.stop();
    setChordTime(null);
    setReplacing('');
    setError('');
  }
  const pitchFields = { string: undefined, fret: undefined, step: undefined, accidental: undefined };
  function hearSelection(note: ScoreNote) {
    const { from, until } = excerptBounds(note.at);
    excerpt.current = null;
    scoreExcerpt.current = true;
    if (playing) transport.pause();
    try {
      audio.play(notes, from, until, transport.rate);
    } catch { setError('Score audio is unavailable in this browser.'); }
  }
  const length = end - loop.startMs;
  const maxZoom = 2 ** Math.max(0, Math.ceil(Math.log2(length / 250)));
  const zoom = Math.min(preferredZoom, maxZoom);
  const span = Math.max(1, Math.round(length / zoom));
  const cursor = clamp(audio.time ?? pos);
  const advancing = playing || audio.time !== null;
  const tracking = follow && advancing;
  const start = tracking ? cursor - span / 2
    : Math.max(loop.startMs, Math.min(end - span, Math.round(anchor - span / 2)));
  const stop = start + span;
  const reveal = useCallback((ms: number) => {
    if (ms >= start && (ms < stop || stop === end && ms === end)) return;
    const page = Math.floor((ms - loop.startMs) / span);
    const next = Math.max(loop.startMs, Math.min(end - span, loop.startMs + page * span));
    setAnchor(next + span / 2);
  }, [start, stop, end, loop.startMs, span]);
  useLayoutEffect(() => {
    if (tracking) setAnchor(cursor);
  }, [tracking, cursor]);
  function changeFollow(enabled: boolean) {
    setFollow(enabled);
    if (enabled) reveal(cursor);
    try { localStorage.setItem(followKey, enabled ? 'on' : 'off'); } catch { /* Session setting still applies. */ }
  }
  function move(ms: number, revealPosition = follow) {
    excerpt.current = null; audio.stop(); setChordTime(null);
    const at = clamp(ms);
    if (revealPosition) reveal(at);
    seek(at);
  }
  const snapPoints = useMemo(() => snapMode === 'note'
    ? [...new Set(notes.filter(isPitched).map(note => note.at))].sort((a, b) => a - b)
    : snapMode === 'bar' ? markers.map(marker => marker.at) : [], [snapMode, notes, markers]);
  function manualMove(ms: number) {
    move(ms === loop.startMs || ms === end ? ms : closestTimingPoint(snapPoints, ms) ?? ms);
  }
  function visitTimingPoint(ms: number, play = false) {
    selectEvents([]);
    excerpt.current = null;
    audio.stop();
    setChordTime(null);
    setAnchor(ms);
    if (play && transport.ready && ms < end) {
      editorStart.current = ms;
      setLastStart(ms);
      transport.play(ms);
    } else seek(ms);
  }
  function visitMarker(marker: BarMarker, play = false) {
    selectMarker(marker.id);
    visitTimingPoint(marker.at, play);
  }
  function snapMarker(marker: BarMarker, ms: number, tolerance: number) {
    const others = markers.filter(other => other.id !== marker.id);
    const lower = Math.max(loop.startMs, (marker.bar.pickup?.at ?? -1) + 1, (others.filter(other => other.at < marker.at).at(-1)?.at ?? loop.startMs - 1) + 1);
    const upper = Math.min(end, (others.find(other => other.at > marker.at)?.at ?? end + 1) - 1);
    const occupied = new Set(others.map(other => other.at));
    const index = markers.findIndex(other => other.id === marker.id);
    const before = markers[index - 1], previous = markers[index - 2];
    const after = markers[index + 1], following = markers[index + 2];
    const inferred = [
      before && previous ? before.at + (before.at - previous.at) : undefined,
      after && following ? after.at - (following.at - after.at) : undefined,
    ].filter((point): point is number => point !== undefined);
    // Bar drag uses adjacent bar lengths to offer empty grid positions, preserving distinct barlines.
    const points = snapMode === 'bar' ? inferred : snapPoints;
    const eligible = points.filter(point => point >= lower && point <= upper && !occupied.has(point));
    const snapped = closestTimingPoint(eligible, ms);
    return snapped !== undefined && Math.abs(snapped - ms) <= tolerance
      ? snapped : Math.max(lower, Math.min(upper, Math.round(ms)));
  }
  async function retimeMarker(marker: BarMarker, at: number) {
    if (marker.at === at) { visitMarker(marker); return; }
    try {
      await history.batch([{ id: marker.id, change: { ...marker, at }, expected: marker }]);
      visitMarker({ ...marker, at });
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not move the barline.'); }
  }
  function toggleVideo() {
    excerpt.current = null;
    audio.stop();
    if (!transport.ready) return;
    if (playing) { transport.pause(); return; }
    const now = position();
    const at = selectedStart ?? (now >= loop.startMs && now < end ? Math.round(now) : loop.startMs);
    editorStart.current = at;
    setLastStart(at);
    transport.play(at);
  }
  useLayoutEffect(() => {
    videoToggleRef.current = toggleVideo;
    return () => { videoToggleRef.current = null; };
  });
  function navigate(ms: number) {
    const at = clamp(ms);
    excerpt.current = null;
    audio.stop();
    setChordTime(null);
    if (follow) reveal(at);
    if (playing) transport.play(at);
    else seek(at);
  }
  function retime(note: ScoreNote, at: number): string | null {
    const last = latestNoteStart(note, loop.startMs, end);
    if (at < loop.startMs || at > last)
      return 'Choose a start from ' + stamp(loop.startMs) + ' to ' + stamp(last) + '.';
    if (isPitched(note) && notes.some((n) => n.id !== note.id && n.at === at && n.midi === note.midi))
      return 'This pitch already starts at that time.';
    setSelection(note.id);
    move(at);
    if (at !== note.at) void save(note.id, { at });
    return null;
  }
  function pageWindow(direction: number) {
    const next = Math.max(loop.startMs, Math.min(end - span, start + direction * span));
    panTo(next);
  }
  function panTo(ms: number) {
    if (advancing && follow) changeFollow(false);
    setAnchor(ms + span / 2);
  }
  function zoomTo(value: number) {
    setAnchor(cursor >= start && cursor <= stop ? cursor : start + span / 2);
    setZoom(value);
    rememberTiming('time', value);
  }
  function toggleChord() {
    setGraceDraft(null);
    if (chordTime !== null) {
      setChordTime(null);
      return;
    }
    setTryPitches(false);
    excerpt.current = null;
    audio.stop();
    if (playing) transport.pause();
    const at = replacement ? selected.at : Math.min(end - 1, clamp(position()));
    if (!replacement) seek(at);
    setChordTime(at);
  }
  const chordButton = <button type="button" className="sc-build-chord"
    aria-label={chordTime === null ? 'Build chord' : 'Finish chord'}
    aria-pressed={chordTime !== null} onClick={toggleChord}>
    <ScoreIcon icon="chord" />{chordTime === null ? 'Chord' : 'Finish'}
  </button>;
  function startGrace(anchor: PitchedNote) {
    setChordTime(null);
    setTryPitches(false);
    excerpt.current = null;
    audio.stop();
    if (playing) transport.pause();
    setError('');
    setGraceDraft({ anchor, pitches: anchor.grace ?? [] });
  }
  async function finishGrace() {
    if (!graceDraft || savingGrace) return;
    const { anchor, pitches } = graceDraft;
    setSavingGrace(true);
    try {
      await history.batch([{ id: anchor.id, expected: anchor,
        change: { ...anchor, grace: pitches.length ? pitches : undefined } }]);
      setGraceDraft(null);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save grace notes.');
    } finally {
      setSavingGrace(false);
    }
  }
  return (
    <>
        <div className="sc-work-transport" role="group" aria-label="Notation playback" onClickCapture={() => { excerpt.current = null; }}>
          <div className="sc-transport-cluster">
            <ScoreIconButton icon={playing ? 'pause' : 'play'} primary label={playing ? 'Pause video' : 'Play video'}
              hint={playing ? 'Pause video (Space)' : 'Play video (Space)'} disabled={!transport.ready} onClick={toggleVideo} />
            <ScoreIconButton icon="loop" label="Go to loop start" onClick={() => navigate(loop.startMs)} />
            <ScoreIconButton icon="section" label="Go to section start" hint="Go to start of visible timing window" onClick={() => navigate(Math.max(loop.startMs, start))} />
            <ScoreIconButton icon="last" label="Return to last playback start" disabled={lastStart === null}
              onClick={() => { if (lastStart !== null) navigate(lastStart); }} />
          </div>
          <div className="sc-transport-cluster">
            <ScoreIconButton icon="back" label="Back one second" onClick={() => navigate(position() - 1000)} />
            <ScoreIconButton icon="forward" label="Forward one second" onClick={() => navigate(position() + 1000)} />
            <ScoreIconButton icon={audio.time !== null ? 'stop' : 'score'} label={audio.time !== null ? 'Stop score' : 'Play score'}
              disabled={!notes.some(isPitched)} onClick={() => {
                if (audio.time !== null) { audio.stop(); return; }
                transport.pause();
                scoreExcerpt.current = false;
                try { audio.play(notes, selectedStart ?? loop.startMs, end, transport.rate); }
                catch { setError('Score audio is unavailable in this browser.'); }
              }} />
            <select aria-label="Notation speed" value={transport.rate} disabled={!transport.ready}
              onChange={e => { audio.stop(); transport.setRate(Number(e.target.value)); }}>
              {transport.rates.map(rate => <option key={rate} value={rate}>{rate}×</option>)}
            </select>
          </div>
          <div className="sc-transport-cluster sc-history" role="group" aria-label="Score edit history">
            <ScoreIconButton icon="undo" label="Undo" disabled={!history.canUndo} onClick={() => void replay(false)} />
            <ScoreIconButton icon="redo" label="Redo" disabled={!history.canRedo} onClick={() => void replay(true)} />
          </div>
        </div>
      <div className="sc-console" ref={consoleRef} tabIndex={-1}>
        <div className="sc-phrase-head">
          <div className="sc-event-status" role="status" aria-live={replacement && !followingEvents ? 'polite' : 'off'}>
            <small>{followingEvents ? 'Playback' : replacement ? 'Event ' + (currentIndex + 1) + ' of ' + events.length : 'Pitch entry'}</small>
            <strong>{followingEvents ? playbackLabel : replacement ? noteLabel(selected) : 'At playhead'}
              <time>{stamp(followingEvents ? playbackStep?.at ?? cursor : replacement ? selected.at : cursor)}</time></strong>
          </div>
          <div className="sc-stepper" role="group" aria-label="Event navigation">
            {([-1, 1] as const).map(direction => {
              const prev = direction < 0, target = adjacent(direction);
              const label = prev ? 'Previous event' : 'Next event';
              return <button type="button" key={direction} aria-label={label} aria-disabled={!target}
                title={label + (prev ? ' (←)' : ' (→)')} onClick={() => visitEvent(target)}>
                <ScoreIcon icon={prev ? 'previous' : 'next'} />
              </button>;
            })}
          </div>
        </div>
        {events.length > 0 && <div className="sc-event-strip" ref={eventStrip} role="group" aria-label="Notes and breaks"
          onClick={e => {
            const id = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-event]')?.dataset.event;
            if (id) visitEvent(events.find(n => n.id === id));
          }}>
          {eventButtons}
        </div>}
        {replacement ? <div className="sc-entry-tools" role="group" aria-label="Selected event">
          <button className="sc-hear" aria-label="Hear it" title="Hear this event in the score" onClick={() => hearSelection(selected)}><ScoreIcon icon="listen" />Score</button>
          <button className="sc-hear" aria-label="Hear original" title="Hear the original video excerpt" disabled={!transport.ready} onClick={() => hearOriginal(selected.at)}><ScoreIcon icon="video" />Video</button>
          <ScoreIconButton icon="check" label="Done" hint="Return to playhead entry" onClick={finishPitchEdit} />
          <div className="sc-note-entry-modes">
          {!graceDraft && chordButton}
          {isPitched(selected) && (graceDraft ? <>
            <button type="button" className="sc-build-chord" aria-label="Finish grace notes" aria-pressed="true"
              disabled={savingGrace} onClick={() => void finishGrace()}><ScoreIcon icon="check" />Finish</button>
            <ScoreIconButton icon="clear" label="Cancel grace notes" disabled={savingGrace} onClick={() => setGraceDraft(null)} />
          </> : <button type="button" className="sc-build-chord" aria-label={selected.grace ? 'Edit grace notes' : 'Add grace notes'}
            onClick={() => startGrace(selected)}><ScoreIcon icon="grace" />Grace</button>)}
          </div>
        </div> : <div className="sc-entry-tools" role="group" aria-label="Playhead entry">
          {chordButton}
          <ScoreIconButton icon="phones" label="Try pitches" pressed={tryPitches} onClick={() => {
            setChordTime(null);
            setTryPitches(!tryPitches);
          }} />
        </div>}
        {graceDraft ? <div className="sc-grace-entry" aria-label="Grace note sequence" role="group">
          {graceDraft.pitches.map((pitch, index) => <button type="button" key={index} disabled={savingGrace}
            aria-label={`Remove grace note ${index + 1}, ${noteLabel(pitch)}`}
            onClick={() => setGraceDraft(draft => draft && { ...draft, pitches: draft.pitches.filter((_, i) => i !== index) })}>
            {noteLabel(pitch)}<ScoreIcon icon="clear" />
          </button>)}
          {graceDraft.pitches.length > 0 && <span aria-hidden="true">→</span>}
          <strong>{noteLabel(graceDraft.anchor)} <small>Main note</small></strong>
        </div> : replacement && selected.grace && <p>Grace notes · {selected.grace.map(noteLabel).join(' → ')}</p>}
        <CueReadout cues={cues} position={cursor} end={end} />
        <InstrumentInput position={position} cursor={followingEvents ? playbackStep?.at ?? Math.round(playbackTime)
          : chordTime ?? (replacement ? selected.at : Math.round(playbackTime))}
          keySignature={keySignature} setKeySignature={value => void changeKeySignature(value)}
          instrument={instrument}
          fretFocusId={fretFocus[0]?.id} lowFret={lowFret} highFret={highFret}
          setInstrument={setInstrument}
          active={followingEvents ? active : chordTime !== null ? notes.filter((note): note is PitchedNote => note.at === chordTime && isPitched(note))
            : replacement ? (isPitched(selected) ? [selected] : []) : active}
          enter={enter}
        />
        {!replacement && !tryPitches && <>
          <p>
            {chordTime === null
              ? (instrument === 'Staff' ? 'Choose a pitch at the playhead.' : 'Tap a pitch to add it. Tap it again to leave a break.')
              : (instrument === 'Staff' ? 'Choose pitches for this chord, then select Finish chord.' : 'Tap pitches to add or remove them, then select Finish chord.')}
          </p>
        </>}
        {tryPitches && <p>Play pitches here to hear them. Turn off Try pitches to enter notes.</p>}
        {graceDraft && <p>{graceDraft.pitches.length === maxGraceNotes
          ? 'Eight grace notes added. Remove one to add another.'
          : 'Tap pitches in playing order, then select Finish.'}</p>}
        {replacement && !graceDraft && <p>{chordTime === null
          ? 'Tap a pitch to assign it. Use ← and → to step through the phrase. Tap the highlighted pitch again for a break.'
          : 'Tap pitches to add or remove them at this note’s start. Select Finish to return to editing the note.'}</p>}
        {replacement && error && <p role="alert">{error}</p>}
      </div>
      <div className="sc-timing" ref={timingRef} tabIndex={-1}>
        <header>
          <div className="sc-timing-heading">
            <h2>Performance timing</h2>
            <button type="button" className="sc-add-break" title="Add break at playhead"
              onPointerDown={e => { if (e.isPrimary && e.button === 0) breakContact.current = position(); }}
              onPointerCancel={() => { breakContact.current = null; }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (!e.repeat) addBreak(position());
                }
              }}
              onClick={e => {
                addBreak((e.detail && breakContact.current !== null) ? breakContact.current : position());
                breakContact.current = null;
              }}>Add break</button>
          </div>
          <div className="sc-zoom" role="group" aria-label="Timeline zoom">
            <span>Time</span>
            <button aria-label="Zoom out" disabled={zoom === 1} onClick={() => zoomTo(zoom / 2)}>
              −
            </button>
            <output aria-label="Visible time span">{+(span / 1000).toFixed(3)} s</output>
            <button aria-label="Zoom in" disabled={zoom >= maxZoom} onClick={() => zoomTo(zoom * 2)}>
              +
            </button>
            {zoom > 1 && (
              <>
                <button
                  aria-label="Previous time window"
                  title="Previous time window"
                  disabled={start <= loop.startMs}
                  onClick={() => pageWindow(-1)}
                >
                  ‹
                </button>
                <button
                  aria-label="Next time window"
                  title="Next time window"
                  disabled={stop >= end}
                  onClick={() => pageWindow(1)}
                >
                  ›
                </button>
                <ScoreIconButton icon="fit" label="Fit lick" onClick={() => zoomTo(1)} />
              </>
            )}
          </div>
        </header>
        <div className="sc-viewport">
          {zoom > 1 && <label>Time window <input type="range" aria-label="Pan time window" min={loop.startMs} max={end - span}
            value={Math.max(loop.startMs, Math.min(end - span, start))} step={1} aria-valuetext={stamp(Math.max(loop.startMs, start)) + ' to ' + stamp(Math.min(end, stop))}
            onChange={e => panTo(Number(e.target.value))}/></label>}
          <label className="sc-follow"><input type="checkbox" checked={follow}
            onChange={e => changeFollow(e.target.checked)} />Follow playback</label>
        </div>
        <div className="sc-playhead">
          <strong>Playhead <output>{stamp(cursor)}</output></strong>
          <button
            aria-label="Back 20 milliseconds"
            disabled={cursor <= loop.startMs}
            onClick={() => move(position() - 20)}
          >
            −20 ms
          </button>
          <input
            aria-label="Score playhead"
            aria-valuetext={stamp(cursor)}
            type="range"
            min={loop.startMs}
            max={end}
            step={1}
            value={cursor}
            onChange={(e) => manualMove(Number(e.target.value))}
            onKeyDown={e => {
              if (!snapPoints.length || !['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(e.key)) return;
              e.preventDefault();
              const backward = e.key === 'ArrowLeft' || e.key === 'ArrowDown';
              const point = backward ? snapPoints.filter(at => at < cursor).at(-1) : snapPoints.find(at => at > cursor);
              if (point !== undefined) manualMove(point);
            }}
          />
          <button
            aria-label="Forward 20 milliseconds"
            disabled={cursor >= end}
            onClick={() => move(position() + 20)}
          >
            +20 ms
          </button>
        </div>
        <div className="sc-snap-row">
          <fieldset className="sc-snap-control">
            <legend>Snap</legend>
            {(['off', 'note', 'bar'] as const).map(mode => <label key={mode}>
              <input type="radio" name="score-snap" value={mode} checked={snapMode === mode}
                onChange={() => { setSnapMode(mode); rememberTiming('snap', mode); }} />
              {mode === 'off' ? 'Off' : mode === 'note' ? 'Note' : 'Bar'}
            </label>)}
          </fieldset>
        <div className="sc-pick-tools" role="group" aria-label="Timeline selection">
          <ScoreIconButton icon="select" label="Multi-select" pressed={multi} onClick={() => setMulti(!multi)} />
          <ScoreIconButton icon="all" label="Select all" disabled={!notes.length} onClick={() => selectEvents(notes.map(n => n.id))} />
          {!!ids.length && <ScoreIconButton icon="clear" label="Clear selection" onClick={() => selectEvents([])} />}
          <button className="sc-icon-button sc-guide-button" aria-label="Editing shortcuts" title="Editing shortcuts"
            aria-expanded={showGuide} onClick={() => setShowGuide(!showGuide)}><ScoreIcon icon="help" /></button>
        </div>
        </div>
        {showGuide && <dl className="sc-shortcuts">
          <dt>Step through events</dt><dd>← / →</dd>
          <dt>Select several</dt><dd>Shift-click, drag a box, or use Multi-select.</dd>
          <dt>Move barline</dt><dd>Drag its numbered handle. The Snap setting applies during the drag.</dd>
          <dt>Change pitch</dt><dd>Drag vertically. Drag a break onto a pitch row to assign it.</dd>
          <dt>Adjust timing</dt><dd>Drag sideways to move an event. Select it and drag either edge handle to change the length. Note snap uses nearby note starts, note ends, and barlines.</dd>
          <dt>Nudge timing</dt><dd>Alt + ← / → moves 20 ms, Shift + ← / → moves 1 ms.</dd>
        </dl>}
        <CueEditor cues={cues} start={loop.startMs} end={end} position={() => clamp(audio.time ?? position())}
          write={history.batch} visit={visitTimingPoint} />
        <BarEditor markers={markers} notes={notes} cues={cues} start={loop.startMs} end={end} position={position} playhead={cursor}
          noteSnapPoints={snapMode === 'note' ? snapPoints : []} selected={selected} selectedMarker={selectedMarker} selectMarker={selectMarker} visit={visitMarker} keySignature={keySignature}
          seek={move} write={history.batch} rollSelection={chosenIds} multi={multi} />
        <ScoreTimeline
          markers={markers} visitMarker={visitMarker} selectedMarker={selectedMarker}
          spans={spans}
          pickupStart={pickupSpan?.marker.at} scoreEnd={scoreEnd}
          snapMarker={snapMarker} moveMarker={retimeMarker} snapMode={snapMode}
          park={() => { excerpt.current = null; audio.stop(); if (playing) transport.pause(); }}
          notes={notes}
          start={start}
          end={stop}
          keySignature={keySignature}
          loopStart={loop.startMs}
          loopEnd={end}
          position={cursor}
          selected={ids} multi={multi} setSelected={selectEvents}
          edit={({ ids, action, amount, snappedRelease }) => void editGroup(action, amount, ids, snappedRelease)}
          audition={midi => audition(midi, true)}
          select={visitEvent}
          seek={manualMove}
        />
        {ids.length > 0 && <div className="sc-group-edit" role="group" aria-label="Edit selected events">
          <strong aria-live="polite">{selected ? noteLabel(selected) : ids.length + ' selected'}
            {selected && <small>{selected.string !== undefined && 'String ' + (selected.string + 1) + ', fret ' + selected.fret + ' · '}
              {selected.release === null ? 'Until next note' : 'Ends at ' + stamp(selected.release)}</small>}
          </strong>
          <div>
            <button title="Move earlier (Alt+Left · Shift+Left for 1 ms)" onClick={() => void editGroup('move', -20)}>−20 ms</button>
            <button title="Move later (Alt+Right · Shift+Right for 1 ms)" onClick={() => void editGroup('move', 20)}>+20 ms</button>
            {ids.length > 1 && <button type="button"
              disabled={new Set(group.map(note => note.at)).size < 3}
              title="Even out the starts and lengths of selected notes and breaks"
              onClick={() => void editGroup('spread')}>Spread evenly</button>}
          </div>
          {group.some(isPitched) && <div>
            <button aria-label="Transpose down one semitone" title="Down arrow · Shift for an octave" onClick={() => void editGroup('transpose', -1)}><ScoreIcon icon="down" /></button>
            <button aria-label="Transpose up one semitone" title="Up arrow · Shift for an octave" onClick={() => void editGroup('transpose', 1)}><ScoreIcon icon="up" /></button>
          </div>}
          {barredSelection.length === group.length && <div className="sc-rhythm-length" role="group" aria-label="Note value">
            <span>Note value</span>
            <div className="sc-rhythm-options">
              {Object.entries(rhythmNames).map(([denominator, name]) => {
                const value = Number(denominator);
                const durations = barredSelection.map(({ note, span }) => ({
                  current: note.release, release: note.at + barNoteLength(span, value),
                }));
                const label = name[0].toUpperCase() + name.slice(1) + (restValues ? ' rest' : ' note');
                return <button type="button" key={value} aria-label={label} title={label}
                  aria-pressed={durations.every(({ current, release }) => current === release)}
                  disabled={durations.some(({ release }) => release > end)}
                  onClick={() => void editGroup('rhythm', value)}>
                  <RhythmGlyph value={value} rest={restValues} />
                </button>;
              })}
            </div>
          </div>}
          {ids.length > 1 && <ScoreIconButton icon="trash" label="Delete selection" onClick={() => void editGroup('delete', 0)} />}
        </div>}
        {selected && (
          <div className="sc-selection">
            <div className="sc-time-fields">
            <TimeField
              key={selected.id}
              label={isPitched(selected) ? "Note start" : "Break start"}
              valueMs={selected.at}
              onCommit={(text) => {
                const at = parseTimeInput(text);
                return at === null ? 'Enter seconds or minutes:seconds.' : retime(selected, at);
              }}
            />
            <TimeField key={selected.id + '-length'} label="Length"
              valueMs={eventEnd(selected, notes, end) - selected.at}
              onCommit={text => {
                const length = parseTimeInput(text);
                if (length === null || length < 1 || selected.at + length > end)
                  return 'Enter a positive length that fits inside the loop.';
                const release = selected.at + length;
                void save(selected.id, { release });
                return null;
              }}
            />
            </div>
            <div className="sc-inspector-actions" role="group" aria-label="Event timing actions">
            <button
              disabled={cursor === selected.at || cursor > latestNoteStart(selected, loop.startMs, end)}
              onClick={() => {
                const message = retime(selected, Math.round(position()));
                if (message) setError(message);
              }}
            >
              Start at playhead
            </button>
            <button
              disabled={selected.release === null}
              onClick={() => void save(selected.id, { release: null })}
            >
              Until next note
            </button>
            <button
              disabled={cursor <= selected.at}
              onClick={() => {
                const release = Math.round(position());
                if (release > selected.at) void save(selected.id, { release });
              }}
            >
              End at playhead
            </button>
            </div>
            <div className="sc-inspector-actions" role="group" aria-label="Event actions">
            {!replacement && <button onClick={() => choosePitch(selected)}>{isPitched(selected) ? 'Change pitch' : 'Assign pitch'}</button>}
            {isPitched(selected) && notes.some(n => n.id !== selected.id && n.midi === selected.midi) &&
              <button onClick={() => selectEvents(notes.filter(n => n.midi === selected.midi).map(n => n.id))}>
                Select same pitch
              </button>}
            {isPitched(selected) && <button onClick={() => {
              finishPitchEdit();
              void save(selected.id, { ...pitchFields, midi: null });
            }}>Make break</button>}
            <ScoreIconButton icon="trash" label={isPitched(selected) ? 'Delete note' : 'Delete break'} onClick={() => void save(selected.id, null)} />
            </div>
          </div>
        )}
        {!replacement && error && <p role="alert">{error}</p>}
      </div>
    </>
  );
}
