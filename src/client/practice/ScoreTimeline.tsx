import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';
import { closestTimingPoint, readTimingZoom, rememberTiming, type SnapMode } from './scoreTimingPreferences';
import { barGridPoints, type BarMarker, type BarSpan } from '../../shared/scoreBars';
import { fmtPrecise } from '../../shared/practice';
import { boundedShift, selectionChanges, type SelectionCommand, noteLabel, timedEvents, pitchName, writtenPitch, staffPitch, type ScoreNote } from '../../shared/score';

import { ScoreIconButton } from './ScoreIconButton';
import { findKey, keyAccidental } from '../../shared/keySignature';
import './scoreTimeline.css';

const rows = Array.from({ length: 128 }, (_, index) => 127 - index);
const pitchZoomSteps = [1, 2, 3, 4, 6, 8, 12, 16, 20, 24, 32, 44];
type Edge = 'start' | 'end';
type Drag = {
  id: string; pointer: number; x: number; y: number; axis?: 'time' | 'pitch' | 'resize';
  ids: string[]; toggle: boolean; msPerPixel: number; edge?: { side: Edge; at: number };
};

/** A free-time phrase: horizontal distance is elapsed recording time, including silence. */
export function ScoreTimeline({
  notes,
  markers, spans, visitMarker, selectedMarker, snapMarker, moveMarker, park, snapMode, pickupStart, scoreEnd,
  start,
  end,
  keySignature,
  loopStart,
  loopEnd,
  position,
  selected, setSelected, multi,
  select,
  edit, audition,
  seek,
}: {
  notes: ScoreNote[];
  markers: BarMarker[];
  spans: BarSpan[];
  pickupStart?: number;
  scoreEnd?: number;
  visitMarker: (marker: BarMarker, play?: boolean) => void;
  snapMarker: (marker: BarMarker, ms: number, tolerance: number) => number;
  moveMarker: (marker: BarMarker, ms: number) => void;
  park: () => void;
  snapMode: SnapMode;
  selectedMarker: string;
  start: number;
  end: number;
  keySignature: string;
  loopStart: number;
  loopEnd: number;
  position: number;
  selected: string[];
  setSelected: (ids: string[]) => void;
  multi: boolean;
  select: (note: ScoreNote) => void;
  edit: (command: SelectionCommand) => void;
  audition: (midi: number) => void;
  seek: (time: number) => void;
}) {
  const scoreBoundaries = [
    { at: pickupStart, label: 'Pickup start', text: 'P' },
    { at: scoreEnd, label: 'Automatic score end', text: 'End' },
  ].flatMap(({ at, label, text }) => at !== undefined && at >= start && at <= end ? [{ at, label, text }] : []);
  const selection = new Set(selected);
  const timing = useMemo(() => timedEvents(notes, loopEnd), [notes, loopEnd]);
  const drag = useRef<Drag | null>(null);
  const consumed = useRef(false);
  const [preview, setPreview] = useState<SelectionCommand | null>(null);
  const [snapAt, setSnapAt] = useState<number | undefined>();
  const lastHeard = useRef<number | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  type Box = { pointer: number; x: number; y: number; endX: number; endY: number; additive: boolean };
  const [box, setBox] = useState<Box | null>(null);
  function beginBox(e: PointerEvent<HTMLDivElement>) {
    if (e.target instanceof Element && e.target.closest('button')) return;
    if (!e.isPrimary || e.button !== 0 || (e.pointerType === 'touch' && !multi)) return;
    grid.current?.focus({preventScroll:true});
    e.currentTarget.setPointerCapture(e.pointerId);
    setBox({pointer:e.pointerId, x:e.clientX, y:e.clientY, endX:e.clientX, endY:e.clientY, additive:e.shiftKey || multi});
  }
  function finishBox(e: PointerEvent<HTMLDivElement>, b: Box) {
    setBox(null);
    if (Math.hypot(e.clientX - b.x, e.clientY - b.y) < 4) return;
    consumed.current = true;
    const ids = new Set(b.additive ? selected : []);
    const pitchRect = pitchScroll.current!.getBoundingClientRect();
    for (const el of grid.current!.querySelectorAll<HTMLElement>('[data-event-id]')) {
      const r = el.getBoundingClientRect();
      const low = el.hasAttribute('data-rest') ? r.top : Math.max(r.top, pitchRect.top);
      const high = el.hasAttribute('data-rest') ? r.bottom : Math.min(r.bottom, pitchRect.bottom);
      if (low < high && r.right > Math.min(b.x, e.clientX) && r.left < Math.max(b.x, e.clientX)
          && high > Math.min(b.y, e.clientY) && low < Math.max(b.y, e.clientY)) ids.add(el.dataset.eventId!);
    }
    setSelected([...ids]);
  }

  const pitchScroll = useRef<HTMLDivElement>(null);
  const [rowHeight, setRowHeight] = useState(() => readTimingZoom('pitch', 24, 44));
  const markerDrag = useRef<{ pointer: number; x: number; perPixel: number; active: boolean } | null>(null);
  const suppressMarkerClick = useRef(false);
  const [draggedMarker, setDraggedMarker] = useState<{ id: string; at: number } | null>(null);
  function changeRowHeight(height: number) {
    setRowHeight(height);
    rememberTiming('pitch', height);
  }
  const range = useMemo(() => {
    const pitches = notes.flatMap(note => note.midi === null ? [] : [note.midi]);
    return pitches.length ? [Math.min(...pitches), Math.max(...pitches)] : [60, 67];
  }, [notes]);
  const middle = useRef((range[0] + range[1]) / 2);
  function centerAt(pitch: number, height: number) {
    const view = pitchScroll.current;
    if (view) view.scrollTop = (127.5 - pitch) * height - view.clientHeight / 2;
  }
  useLayoutEffect(() => { centerAt(middle.current, rowHeight); }, [rowHeight]);
  const selectedMidi = selected.length === 1 ? notes.find(note => note.id === selected[0])?.midi : null;
  useLayoutEffect(() => {
    const view = pitchScroll.current;
    if (!view || selectedMidi == null) return;
    const top = (127 - selectedMidi) * rowHeight;
    if (top < view.scrollTop) view.scrollTop = top;
    else if (top + rowHeight > view.scrollTop + view.clientHeight)
      view.scrollTop = top + rowHeight - view.clientHeight;
  }, [selectedMidi]); // Zoom preserves the user's pitch viewport.
  function zoomPitch(next: number) {
    const view = pitchScroll.current;
    if (view) middle.current = 127.5 - (view.scrollTop + view.clientHeight / 2) / rowHeight;
    changeRowHeight(next);
  }
  const smaller = pitchZoomSteps.filter(height => height < rowHeight).pop();
  const larger = pitchZoomSteps.find(height => height > rowHeight);
  function fitPitches() {
    const view = pitchScroll.current;
    if (!view) return;
    const visible = shape.flatMap(({ note, end: release }) =>
      note.midi !== null && note.at < end && release > start ? [note.midi] : []);
    const [low, high] = visible.length ? [Math.min(...visible), Math.max(...visible)] : range;
    const next = Math.max(1, Math.min(44, Math.floor(view.clientHeight / (high - low + 3))));
    middle.current = (low + high) / 2;
    if (next === rowHeight) centerAt(middle.current, next);
    else changeRowHeight(next);
  }
  const pitchRows = useMemo(() => {
    const key = findKey(keySignature);
    const inKey = new Set(Array.from({ length: 7 }, (_, step) =>
      (writtenPitch(step, keyAccidental(key?.count ?? 0, step)).midi + 12) % 12));
    const root = key ? writtenPitch('CDEFGAB'.indexOf(key.name[0]),
      key.name.endsWith('♭') ? -1 : key.name.endsWith('♯') ? 1 : 0).midi % 12 : -1;
    return rows.map(midi => {
      const spelling = key && staffPitch({ midi }, key.count);
      return <div key={midi} className="sc-pitch-row" data-octave={midi % 12 === 0 || undefined}
        data-in-key={!!key && inKey.has(midi % 12) || undefined}
        data-root={midi % 12 === root || undefined}>
        <span>{spelling ? writtenPitch(spelling.step, spelling.accidental).name : pitchName(midi)}</span>
      </div>;
    });
  }, [keySignature]);

  function target(e: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== e.pointerId) return null;
    const event = timing.find(({ note }) => note.id === gesture.id);
    if (!event) return null;
    const { note, end: release } = event;
    const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
    if (!gesture.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 4)
      gesture.axis = gesture.edge ? 'resize' : Math.abs(dx) > Math.abs(dy) ? 'time' : 'pitch';
    const chosen = new Set(gesture.ids);
    const group = notes.filter(n => chosen.has(n.id));
    const tolerance = 12 * gesture.msPerPixel;
    let command: SelectionCommand | null = null;
    let pitch: number | null = null;
    let snapped: number | undefined;
    function snap(at: number, eligible: (time: number) => boolean) {
      if (snapMode === 'off') return;
      const points = markers.map(marker => marker.at);
      if (snapMode === 'note') {
        for (const { note: n, end } of timing)
          if (!chosen.has(n.id)) points.push(n.at, end);
      }
      const nearby = (time: number) => Math.abs(time - at) <= tolerance && eligible(time);
      return closestTimingPoint(points.filter(nearby), at)
        ?? closestTimingPoint(visibleBeatPoints.map(point => Math.round(point.at)).filter(nearby), at);
    }
    function canMove(shift: number) {
      return boundedShift(group, shift, loopStart, loopEnd) === shift &&
        !group.some(n => n.midi !== null && notes.some(other =>
          !chosen.has(other.id) && other.midi === n.midi && other.at === n.at + shift));
    }
    if (gesture.axis === 'time') {
      const shift = boundedShift(group, Math.round(dx * gesture.msPerPixel), loopStart, loopEnd);
      const attack = note.at + shift;
      const attackSnap = snap(attack, time => canMove(time - note.at));
      let amount = shift;
      let snappedRelease: SelectionCommand['snappedRelease'];
      if (attackSnap !== undefined) {
        snapped = attackSnap;
        amount = attackSnap - note.at;
      }
      if (release > note.at) {
        const releaseSnap = snap(release + shift, time => time <= loopEnd && canMove(time - release));
        if (releaseSnap !== undefined &&
            (attackSnap === undefined || releaseSnap - release === amount ||
              Math.abs(releaseSnap - release - shift) < Math.abs(attackSnap - attack))) {
          snapped = releaseSnap;
          amount = releaseSnap - release;
          if (note.release === null) snappedRelease = { id: note.id, at: releaseSnap };
        }
      }
      if (amount) command = { action: 'move', ids: gesture.ids, amount, snappedRelease };
    } else if (gesture.axis === 'resize' && gesture.edge) {
      const startEdge = gesture.edge.side === 'start';
      const min = startEdge ? loopStart : note.at + 1;
      const max = startEdge ? release - 1 : loopEnd;
      const at = Math.max(min, Math.min(max, gesture.edge.at + Math.round(dx * gesture.msPerPixel)));
      snapped = snap(at, time => time >= min && time <= max && (!startEdge || note.midi === null ||
        !notes.some(n => n.id !== note.id && n.midi === note.midi && n.at === time)));
      const amount = snapped ?? at;
      if (amount !== gesture.edge.at) command = { action: startEdge ? 'resizeStart' : 'resize', ids: gesture.ids, amount };
    } else if (gesture.axis === 'pitch') {
      const view = pitchScroll.current!;
      const top = view.getBoundingClientRect().top + view.clientTop;
      if (e.clientY >= top && e.clientY < top + view.clientHeight) {
        const row = Math.floor((e.clientY - top + view.scrollTop) / rowHeight);
        pitch = Math.max(0, Math.min(127, 127 - row));
        if (note.midi === null) command = { action: 'pitchBreaks', ids: gesture.ids, amount: pitch };
        else {
          const pitches = group.flatMap(n => n.midi === null ? [] : [n.midi]);
          const amount = Math.max(-Math.min(...pitches), Math.min(127 - Math.max(...pitches), pitch - note.midi));
          pitch = note.midi + amount;
          if (amount) command = { action: 'transpose', ids: gesture.ids, amount };
        }
      }
    }
    return { note, moved: !!gesture.axis, command, pitch, snapped };
  }

  function cancel() {
    drag.current = null;
    lastHeard.current = null;
    setPreview(null);
    setSnapAt(undefined);
  }

  const shape = useMemo(() => {
    if (!preview) return timing;
    try {
      const changes = selectionChanges(preview, notes, loopStart, loopEnd);
      const patches = new Map(changes.map(c => [c.id, c.change]));
      return timedEvents(notes.map(n => patches.has(n.id) ? { ...n, ...patches.get(n.id) } : n), loopEnd);
    } catch {
      // A sync update can supersede the notes used to calculate the pointer preview.
      return timing;
    }
  }, [notes, timing, loopStart, loopEnd, preview]);
  const breakTracks: (typeof shape)[] = [];
  for (const event of preview?.action === 'pitchBreaks' ? timing : shape) {
    if (event.note.midi !== null) continue;
    const available = breakTracks.find(track => track[track.length - 1].end <= event.note.at);
    if (available) available.push(event);
    else breakTracks.push([event]);
  }
  const x = (ms: number) => 3 + 94 * Math.max(0, Math.min(1, (ms - start) / (end - start)));
  const desired = (end - start) / 4;
  const unit = Math.pow(10, Math.floor(Math.log10(desired)));
  const tick = Math.max(1, ([1, 2, 5, 10].find((n) => n * unit >= desired) ?? 10) * unit);
  const first = Math.max(0, Math.ceil((start - loopStart) / tick)) * tick;
  const ticks: number[] = [];
  for (let t = first; t <= Math.min(end, loopEnd) - loopStart; t += tick) ticks.push(t);
  function beginDrag(e: PointerEvent<HTMLButtonElement>, note: ScoreNote, edge?: Drag['edge']) {
    if (!e.isPrimary || e.button !== 0) return;
    const width = e.currentTarget.parentElement!.getBoundingClientRect().width * 0.94;
    if (!width) return;
    e.currentTarget.focus({preventScroll:true});
    consumed.current = true;
    drag.current = {
      id: note.id, pointer: e.pointerId, x: e.clientX, y: e.clientY,
      ids: edge || !selection.has(note.id) ? [note.id] : selected,
      toggle: !edge && (e.shiftKey || e.ctrlKey || e.metaKey || multi),
      msPerPixel: (end - start) / width, edge,
    };
    grid.current!.setPointerCapture(e.pointerId);
  }
  function renderNote({ note: n, end: stop }: (typeof shape)[number]) {
    if (n.at >= end || stop <= start) return null;
    const top = n.midi === null ? 0 : (127 - n.midi) * rowHeight;
    const left = x(n.at);
    const right = Math.max(left + 0.7, x(stop));
    return [
      <button
        key={n.id}
        className="sc-tone"
        data-rest={n.midi === null || undefined}
        data-lit={position >= n.at && position < stop && position < end}
        data-event-id={n.id}
        aria-pressed={selection.has(n.id)}
        aria-label={noteLabel(n) + ' at ' + n.at + ' milliseconds'}
        style={{
          left: left + '%',
          width: right - left + '%',
          top,
        }}
        onPointerDown={e => beginDrag(e, n)}
        onClick={(e) => {
          e.stopPropagation();
          if (multi || e.shiftKey || e.metaKey || e.ctrlKey) toggle(n.id);
          else select(n);
        }}
      >
        {n.midi === null && <b className="sc-break-glyph" aria-hidden="true">𝄽</b>}
        <span>
          {n.midi !== null && noteLabel(n)}
          {preview?.action === 'move' && preview.ids.includes(n.id) && ' · ' + fmtPrecise(n.at)}
        </span>
      </button>,
      selected.length === 1 && selection.has(n.id) && n.at >= start && renderGrip(n, stop, 'start', left, top),
      selected.length === 1 && selection.has(n.id) && stop <= end && renderGrip(n, stop, 'end', right, top),
    ];
  }
  function renderGrip(note: ScoreNote, stop: number, side: Edge, place: number, top: number) {
    const startEdge = side === 'start';
    const at = startEdge ? note.at : stop;
    const facesLeft = startEdge ? place >= 15 : place > 85;
    return <button key={note.id + '-' + side} type="button" className="sc-edge-grip" data-side={side} data-faces-left={facesLeft || undefined}
      aria-label={'Resize ' + side + ' of ' + noteLabel(note)} title="Drag to change length · Left and right arrows nudge"
      style={{ left: place + '%', top }}
      onPointerDown={e => beginDrag(e, note, { side, at })}
      onClick={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        e.stopPropagation();
        const change = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 20);
        const min = startEdge ? loopStart : note.at + 1;
        const max = startEdge ? stop - 1 : loopEnd;
        const amount = Math.max(min, Math.min(max, at + change));
        if (amount !== at) edit({ action: startEdge ? 'resizeStart' : 'resize', ids: [note.id], amount });
      }} />;
  }
  function toggle(id: string) {
    setSelected(selection.has(id) ? selected.filter(value => value !== id) : [...selected, id]);
  }
  function seekTrack(e: MouseEvent<HTMLElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const fraction = (((e.clientX - r.left) / r.width) * 100 - 3) / 94;
    if (!multi && !e.shiftKey && !e.currentTarget.matches('.sc-grid-ruler,.sc-beat-ruler')) setSelected([]);
    seek(Math.round(start + Math.max(0, Math.min(1, fraction)) * (end - start)));
  }
  const cursor = position >= start && position <= end &&
    <i aria-hidden="true" className="sc-cursor" style={{ left: x(position) + '%' }} />;
  const snapGuide = snapAt !== undefined && snapAt >= start && snapAt <= end &&
    <i aria-hidden="true" className="sc-note-snap" style={{ left: x(snapAt) + '%' }} />;
  const visibleBeatPoints = spans.filter(bar => bar.end >= start && bar.marker.at <= end)
    .flatMap(barGridPoints).filter(point => point.at >= start && point.at <= end);
  return (
    <div ref={grid} tabIndex={-1} className="sc-grid" data-multi={multi || undefined} data-compact-rows={rowHeight < 14 || undefined} style={{ '--sc-row': rowHeight + 'px' } as CSSProperties}
      onPointerDownCapture={e => {
        if (e.isPrimary) consumed.current = false;
      }}
      onPointerMove={(e) => {
        if (box?.pointer === e.pointerId) setBox({...box, endX:e.clientX, endY:e.clientY});
        const hit = target(e);
        if (hit) {
          if (hit.moved && grid.current !== document.activeElement) grid.current?.focus({preventScroll:true});
          setPreview(hit.command);
          setSnapAt(hit.snapped);
          if (hit.pitch !== null && hit.pitch !== lastHeard.current && hit.command) audition(hit.pitch);
          lastHeard.current = hit.pitch;
        }
      }}
      onPointerUp={(e) => {
        if (box?.pointer === e.pointerId) { finishBox(e, box); return; }
        if (drag.current?.pointer !== e.pointerId) return;
        const gesture = drag.current;
        const hit = target(e);
        cancel();
        if (hit?.moved) {
          if (hit.command) { setSelected(gesture.ids); edit(hit.command); }
        }
        else if (gesture.edge) return;
        else if (hit && gesture.toggle) toggle(hit.note.id);
        else if (hit) select(hit.note);
      }}
      onPointerCancel={e => { if (box?.pointer === e.pointerId) setBox(null);
        if (drag.current?.pointer === e.pointerId) cancel(); }}
      onLostPointerCapture={e => {
        if (box?.pointer === e.pointerId) setBox(null);
        if (drag.current?.pointer === e.pointerId) cancel();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (drag.current || box)) {
          e.stopPropagation();
          setBox(null); cancel();
        }
      }}
      onClickCapture={(e) => {
        if (consumed.current && e.detail > 0) {
          e.stopPropagation();
          consumed.current = false;
        }
      }}
    >
      {box && grid.current && <div className="sc-marquee" style={{
        left: Math.min(box.x, box.endX) - grid.current.getBoundingClientRect().left,
        top: Math.min(box.y, box.endY) - grid.current.getBoundingClientRect().top,
        width: Math.abs(box.x - box.endX), height: Math.abs(box.y - box.endY),
      }} />}
      <div className="sc-grid-options">
        <div role="group" aria-label="Pitch row height" className="sc-pitch-zoom">
          <span>Pitch</span>
          <button aria-label="Smaller pitch rows" title="Zoom out vertically" disabled={smaller === undefined} onClick={() => smaller && zoomPitch(smaller)}>−</button>
          <button aria-label="Larger pitch rows" title="Zoom in vertically" disabled={larger === undefined} onClick={() => larger && zoomPitch(larger)}>+</button>
          <ScoreIconButton icon="fit" label="Fit pitches" hint="Fit pitches in the visible time window" onClick={fitPitches} />
        </div>
      </div>
      <div className="sc-grid-ruler" aria-label="Time from loop start" onClick={seekTrack}>
        {ticks.map(t => <small key={t} style={{ left: x(loopStart + t) + '%' }}>{+(t / 1000).toFixed(3)} s</small>)}
      </div>
      {markers.length > 0 && <div className="sc-bar-lane" aria-label="Barline positions">
        {scoreBoundaries.map(({ at, label, text }) =>
          <button type="button" key={label} data-score-boundary="" aria-label={`Seek to ${label.toLowerCase()}`} title={label + ' · ' + fmtPrecise(at)}
            style={{ left: x(at) + '%' }} onClick={() => seek(at)}>{text}</button>)}
        {markers.map((marker, i) => {
          if (marker.at < start || marker.at > end) return null;
          const at = draggedMarker?.id === marker.id ? draggedMarker.at : marker.at;
          return <button key={marker.id} type="button" aria-pressed={marker.id === selectedMarker || draggedMarker?.id === marker.id}
            aria-label={'Select barline ' + (i + 1) + ' on timeline'}
            title={'Drag barline ' + (i + 1) + ' · ' + fmtPrecise(at)}
            style={{ left: x(at) + '%' }}
            onPointerDown={e => {
              if (!e.isPrimary || e.button !== 0) return;
              const width = e.currentTarget.parentElement!.getBoundingClientRect().width * .94;
              if (width <= 0) return;
              suppressMarkerClick.current = false;
              markerDrag.current = { pointer: e.pointerId, x: e.clientX, perPixel: (end - start) / width, active: false };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={e => {
              const gesture = markerDrag.current;
              if (!gesture || gesture.pointer !== e.pointerId) return;
              const dx = e.clientX - gesture.x;
              if (!gesture.active && Math.abs(dx) < 4) return;
              if (!gesture.active) park();
              gesture.active = true;
              setDraggedMarker({ id: marker.id, at: snapMarker(marker, marker.at + dx * gesture.perPixel, 14 * gesture.perPixel) });
            }}
            onPointerUp={e => {
              const gesture = markerDrag.current;
              if (!gesture || gesture.pointer !== e.pointerId) return;
              markerDrag.current = null;
              setDraggedMarker(null);
              if (gesture.active) {
                suppressMarkerClick.current = true;
                moveMarker(marker, snapMarker(marker, marker.at + (e.clientX - gesture.x) * gesture.perPixel, 14 * gesture.perPixel));
              }
            }}
            onLostPointerCapture={() => { markerDrag.current = null; setDraggedMarker(null); }}
            onClick={e => {
              if (suppressMarkerClick.current && e.detail) { suppressMarkerClick.current = false; return; }
              visitMarker(marker);
            }} onDoubleClick={() => visitMarker(marker, true)}>{i + 1}
            {draggedMarker?.id === marker.id && <span className="sc-bar-drag-time" aria-hidden="true">{fmtPrecise(at)}</span>}
          </button>;
        })}
      </div>}
      {visibleBeatPoints.some(point => point.subdivision === 0) && <div className="sc-beat-ruler" role="group" aria-label="Beats" onClick={seekTrack}>
        {visibleBeatPoints.filter(point => point.subdivision === 0).map(({ at, beat }) =>
          <small key={at} style={{ left: x(at) + '%' }}>{beat}</small>)}
      </div>}
      <div className="sc-pitch-scroll" ref={pitchScroll} tabIndex={0} role="region" aria-label="Pitch lanes, scroll for other octaves">
        <div className="sc-pitch-sheet">
          <div className="sc-pitch-rows" aria-hidden="true">{pitchRows}</div>
          <div className="sc-roll" onPointerDown={beginBox} aria-label="Performance timeline" onClick={seekTrack}>
            {ticks.map(t => <i aria-hidden="true" key={t} className="sc-grid-tick" style={{ left: x(loopStart + t) + '%' }} />)}
            {visibleBeatPoints.map(({ at, subdivision }) => <i key={at} aria-hidden="true"
              className={subdivision ? 'sc-grid-tick sc-grid-subdivision' : 'sc-grid-tick sc-grid-beat'} style={{ left: x(at) + '%' }} />)}
            {scoreBoundaries.map(({ at, label }) =>
              <i key={label} aria-hidden="true" className="sc-grid-tick sc-grid-barline" style={{ left: x(at) + '%' }} />)}
            {markers.filter(marker => marker.at >= start && marker.at <= end).map(marker =>
              <i key={marker.id} aria-hidden="true" className="sc-grid-tick sc-grid-barline" style={{ left: x(draggedMarker?.id === marker.id ? draggedMarker.at : marker.at) + '%' }} />)}
            {shape.filter(({ note }) => note.midi !== null).map(renderNote)}
            {snapGuide}
            {cursor}
          </div>
        </div>
      </div>
      {breakTracks.map((track, i) => <div key={i} className="sc-rest-row" style={{ '--sc-row': '44px' } as CSSProperties}>
        <span>{i === 0 ? 'Break' : '𝄽'}</span>
        <div className="sc-rest-track" onPointerDown={beginBox} onClick={seekTrack}>
          {track.map(event => preview?.action === 'pitchBreaks' && preview.ids.includes(event.note.id) ? null : renderNote(event))}
          {snapGuide}
          {cursor}
        </div>
      </div>)}
    </div>
  );
}
