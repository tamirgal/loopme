import { useEffect, useRef, useState } from 'react';
import {
  centerView, clampView, fmtTime, fullView, isFullView, panView, rangeComplete, viewAround, viewFrac, viewMs, zoomView,
  type ChapterRange, type Range, type View,
} from '../../shared/practice';

/**
 * The wide timeline over a VISIBLE WINDOW (`view`): seek by clicking/dragging/touching, chapter marks,
 * the amber A/B band and two draggable handles all map through that window, so zooming in gives
 * sub-second placement. Handles are real `role=slider`s (←/→ 1s, Shift 0.1s — the page's shortcut
 * router stands down for arrows while one has focus). Zoom: buttons, Ctrl/⌘+wheel (at the pointer),
 * pan: slider, Shift/horizontal wheel. "Full video" resets.
 */
export function Timeline({ durationMs, posMs, range, chapters, activeIdx, view, onView, onSeek, onRange, pins = [], children, timingFields }: {
  children?: React.ReactNode; timingFields?: React.ReactNode;
  pins?: number[];   // saved point bookmarks, drawn as small flags
  durationMs: number; posMs: number; range: Range; chapters: ChapterRange[]; activeIdx: number;
  view: View; onView: (v: View | null) => void;
  onSeek: (ms: number) => void; onRange: (r: Range) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<null | 'seek' | 'a' | 'b'>(null);
  const [hoverFraction, setHoverFraction] = useState<number | null>(null);
  const complete = rangeComplete(range);
  const full = isFullView(view, durationMs);
  const width = view.endMs - view.startMs;

  const fractionAt = (clientX: number) => {
    const box = track.current?.getBoundingClientRect();
    return box?.width ? Math.max(0, Math.min(1, (clientX - box.left) / box.width)) : 0;
  };
  const set = (v: View) => onView(isFullView(clampView(v, durationMs), durationMs) ? null : clampView(v, durationMs));
  // Zoom anchor: the playhead while it is on screen, otherwise the middle of the window.
  const anchor = () => (posMs >= view.startMs && posMs <= view.endMs ? posMs : view.startMs + width / 2);
  const zoom = (factor: number, at?: number) => set(zoomView(view, durationMs, factor, at ?? anchor()));

  // React's onWheel is passive; zoom/pan need preventDefault, so attach natively.
  const latest = useRef({ view, durationMs, zoom, set });
  latest.current = { view, durationMs, zoom, set };
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const { view: v, durationMs: d, zoom: z, set: st } = latest.current;
      if (!(d > 0)) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const box = el.getBoundingClientRect();
        z(e.deltaY < 0 ? 1.25 : 0.8, viewMs((e.clientX - box.left) / box.width, v));
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        st(panView(v, d, ((e.deltaX || e.deltaY) / el.clientWidth) * (v.endMs - v.startMs)));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const moveEnd = (which: 'a' | 'b', ms: number) => {
    const a = which === 'a' ? ms : range.startMs ?? 0;
    const b = which === 'b' ? ms : range.endMs ?? durationMs;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    onRange(hi - lo >= 200 ? { startMs: lo, endMs: hi, enabled: complete ? range.enabled : true } : { startMs: lo, endMs: null, enabled: false });
  };
  const onDown = (e: React.PointerEvent, what: 'seek' | 'a' | 'b') => {
    if (durationMs <= 0) return;
    e.preventDefault();
    e.stopPropagation();
    setHoverFraction(null);
    drag.current = what;
    track.current?.setPointerCapture(e.pointerId);
    if (what === 'seek') onSeek(viewMs(fractionAt(e.clientX), view));
  };
  const preview = (e: React.PointerEvent) => {
    if (!drag.current && e.pointerType !== 'touch' && durationMs > 0) setHoverFraction(fractionAt(e.clientX));
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) return preview(e);
    const ms = viewMs(fractionAt(e.clientX), view);
    if (drag.current === 'seek') onSeek(ms); else moveEnd(drag.current, ms);
  };
  const onUp = (e: React.PointerEvent) => { drag.current = null; try { track.current?.releasePointerCapture(e.pointerId); } catch { /* not captured */ } };

  const key = (which: 'a' | 'b') => (e: React.KeyboardEvent) => {
    const cur = (which === 'a' ? range.startMs : range.endMs) ?? 0;
    const step = e.shiftKey ? 100 : 1000;
    let next: number | null = null;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = cur - step;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = cur + step;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = durationMs;
    if (next === null) return;
    e.preventDefault(); e.stopPropagation();
    moveEnd(which, Math.min(durationMs, Math.max(0, next)));
  };

  const f = (ms: number) => viewFrac(ms, view);
  const visible = (ms: number) => { const x = f(ms); return x >= -0.001 && x <= 1.001; };
  const pct = (ms: number) => `${Math.min(1, Math.max(0, f(ms))) * 100}%`;
  // The band is clipped to the window rather than hidden: a loop wider than the view still shows as amber.
  const bandOn = range.startMs !== null && (complete ? f(range.endMs as number) > 0 && f(range.startMs) < 1 : visible(range.startMs));
  const panVal = durationMs > width ? Math.round((view.startMs / (durationMs - width)) * 1000) : 0;

  return (
    <div className="pr-timeline-wrap">
      <div className="pr-timeline" ref={track} data-testid="timeline"
        role="group" aria-label="Timeline — click or drag to seek"
        onPointerEnter={preview} onPointerLeave={() => setHoverFraction(null)}
        onPointerDown={(e) => onDown(e, 'seek')} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <div className="pr-rail" />
        {hoverFraction !== null && durationMs > 0 && (
          <span className="pr-hover-time" aria-hidden="true"
            style={{ left: `${hoverFraction * 100}%`, transform: `translateX(-${hoverFraction * 100}%)` }}>
            {fmtTime(viewMs(hoverFraction, view), true)}
          </span>
        )}
        {bandOn && range.startMs !== null && (
          <div className={`pr-band${complete ? '' : ' partial'}${range.enabled ? ' on' : ''}`} data-testid="range-band"
            style={{ left: pct(range.startMs), width: complete ? `calc(${pct(range.endMs as number)} - ${pct(range.startMs)})` : '2px' }} />
        )}
        {chapters.filter((c) => visible(c.startMs)).map((c) => (
          <span key={c.startMs} className={`pr-mark${chapters[activeIdx]?.startMs === c.startMs ? ' active' : ''}`} style={{ left: pct(c.startMs) }} title={`${fmtTime(c.startMs)} ${c.title}`} />
        ))}
        {pins.filter(visible).map((ms) => <span key={`pin-${ms}`} className="pr-pin" data-testid="timeline-pin" style={{ left: pct(ms) }} title={`Bookmark ${fmtTime(ms, true)}`} />)}
        {visible(posMs) && <div className="pr-playhead" data-testid="playhead" style={{ left: pct(posMs) }} />}
        {range.startMs !== null && visible(range.startMs) && (
          <div className="pr-handle a" role="slider" tabIndex={0} aria-label="Loop start (A)" data-testid="handle-a"
            aria-valuemin={0} aria-valuemax={durationMs} aria-valuenow={range.startMs} aria-valuetext={fmtTime(range.startMs, true)}
            style={{ left: pct(range.startMs) }} onKeyDown={key('a')} onPointerDown={(e) => onDown(e, 'a')}><span>A</span></div>
        )}
        {range.endMs !== null && visible(range.endMs) && (
          <div className="pr-handle b" role="slider" tabIndex={0} aria-label="Loop end (B)" data-testid="handle-b"
            aria-valuemin={0} aria-valuemax={durationMs} aria-valuenow={range.endMs} aria-valuetext={fmtTime(range.endMs, true)}
            style={{ left: pct(range.endMs) }} onKeyDown={key('b')} onPointerDown={(e) => onDown(e, 'b')}><span>B</span></div>
        )}
      </div>
      <div className="pr-times" aria-hidden="true">
        <span data-testid="view-start">{fmtTime(view.startMs, !full)}</span>
        <span data-testid="pos-readout">{fmtTime(posMs, true)}</span>
        <span data-testid="view-end">{durationMs > 0 ? fmtTime(view.endMs, !full) : '–:––'}</span>
      </div>
      {children}
      <details className="pr-timing"><summary>Adjust timing{range.startMs !== null && <span> A {fmtTime(range.startMs, true)}{range.endMs !== null && ` · B ${fmtTime(range.endMs, true)}`}</span>}</summary>
      {timingFields}
      <div className="pr-zoom" role="group" aria-label="Timeline zoom" data-testid="zoom-bar">
        <button onClick={() => zoom(2)} disabled={durationMs <= 0 || width <= Math.min(2000, durationMs)} aria-label="Zoom in" data-testid="zoom-in">＋ Zoom in</button>
        <button onClick={() => zoom(0.5)} disabled={full} aria-label="Zoom out" data-testid="zoom-out">－ Zoom out</button>
        <button onClick={() => range.startMs !== null && range.endMs !== null && set(viewAround(range.startMs, range.endMs, durationMs))} disabled={!complete} data-testid="zoom-loop">Zoom to loop</button>
        <button onClick={() => set(centerView(view, durationMs, posMs))} disabled={full || !(durationMs > 0)} data-testid="show-playhead"
          title="Recenter the zoomed timeline on the current playback position">⌖ Show playhead</button>
        <button onClick={() => onView(null)} disabled={full} data-testid="zoom-full">Full video</button>
        <label className="pr-pan"><span className="pr-sr">Pan the visible window</span>
          <input type="range" min={0} max={1000} value={panVal} disabled={full} data-testid="pan"
            aria-valuetext={`${fmtTime(view.startMs)} to ${fmtTime(view.endMs)}`}
            onChange={(e) => { const w = view.endMs - view.startMs; set({ startMs: (Number(e.target.value) / 1000) * (durationMs - w), endMs: (Number(e.target.value) / 1000) * (durationMs - w) + w }); }} /></label>
        <span className="pr-fine pr-zoom-label" data-testid="zoom-label">{full ? 'Whole video' : `Showing ${fmtTime(view.startMs)}–${fmtTime(view.endMs)}`}</span>
      </div>
      </details>
    </div>
  );
}

export { fullView };
