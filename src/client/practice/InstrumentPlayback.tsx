import { useMemo, type ReactNode } from 'react';
import type { ScoreNote } from '../../shared/score';
import { fmtPrecise } from '../../shared/practice';
import { ChordLabel, currentScoreCues } from './ScoreCues';
import { guitarTechnique } from './GuitarTechnique';
import { displayCueText } from './cueText';

export type InstrumentTiming = {
  untimed: boolean;
  cues: ScoreNote[];
  from: number;
  to: number;
  barStarts: number[];
  firstBarNumber: number;
  currentBar?: number;
  cursor: number;
  position: number;
  end: number;
  seek: (ms: number) => void;
};

export function InstrumentPlayback({ instrument, width, children, timing, readout, instructionOverride }: {
  instrument: 'Piano' | 'Fretboard';
  width: number;
  children: ReactNode;
  timing: InstrumentTiming;
  readout?: string;
  instructionOverride?: string;
}) {
  const { cues, from, to, barStarts, firstBarNumber, currentBar, cursor, position, end, seek } = timing;
  const visibleCues = useMemo(() => {
    const byTime = new Map<number, ScoreNote[]>();
    for (const cue of cues) {
      if (cue.at < from || cue.at >= to) continue;
      const group = byTime.get(cue.at) ?? [];
      group.push(cue);
      byTime.set(cue.at, group);
    }
    const ordered = [...byTime].sort(([a], [b]) => a - b);
    const clusters: (typeof ordered)[] = [];
    const minSeparation = 24 * (to - from) / Math.max(140, width - 100);
    for (const cue of ordered) {
      const last = clusters.at(-1);
      if (last && cue[0] - last[0][0] < minSeparation) last.push(cue);
      else clusters.push([cue]);
    }
    return clusters;
  }, [cues, from, to, width]);
  const current = currentScoreCues(cues, position, end);
  const label = current.text?.cue && displayCueText(current.text.cue.text);
  const instruction = label && guitarTechnique(label) ? label.replaceAll('?', '') : label;
  const chord = current.chord?.cue && displayCueText(current.chord.cue.text);
  const percent = (at: number) => 100 * (Math.min(to, Math.max(from, at)) - from) / Math.max(1, to - from);
  const activeStart = currentBar ?? from;
  const activeEnd = barStarts[barStarts.indexOf(activeStart) + 1] ?? to;
  const lastBarNumber = firstBarNumber + barStarts.length - 1;
  const scope = firstBarNumber === 0 ? (lastBarNumber > 0 ? `Pickup–${lastBarNumber}` : 'Pickup')
    : barStarts.length > 1 ? `Bars ${firstBarNumber}–${lastBarNumber}` : barStarts.length ? `Bar ${firstBarNumber}` : 'Phrase';
  return <div className="sc-instrument-panel">
    {cues.length > 0 && <div className="sc-instrument-context" role="group" aria-label="Current chord and instruction">
      {chord && <strong title={chord}><ChordLabel text={chord} /></strong>}
      {(instructionOverride || instruction) && <span title={label}>{instructionOverride || instruction}</span>}
    </div>}
    <div className="sc-instrument-visual">{children}</div>
    {!timing.untimed && <div className="sc-instrument-timing" role="group" aria-label={`${instrument} timeline · ${scope}`}>
      <span className="sc-instrument-scope" data-readout={readout !== undefined || undefined}
        title={readout ? scope + ' · ' + readout : undefined}>
        {scope}{readout && <span className="sc-instrument-readout" aria-hidden="true">{readout}</span>}
      </span>
      <div className="sc-instrument-rail" data-interactive={cues.length > 0 || undefined}>
        {barStarts.length > 0
          ? <div className="sc-instrument-active-bar" style={{ left: `${percent(activeStart)}%`, width: `${percent(activeEnd) - percent(activeStart)}%` }} />
          : <div className="sc-instrument-progress" style={{ width: `${percent(cursor)}%` }} />}
        {barStarts.slice(1).map(at => <span key={at} className="sc-instrument-bar-tick" style={{ left: `${percent(at)}%` }} />)}
        <span className="sc-score-playhead sc-instrument-cursor" data-playhead-time={cursor}
          style={{ left: `${percent(cursor)}%` }} />
        {visibleCues.map((cluster, index) => {
          const [at, events] = cluster[0];
          const previous = visibleCues[index - 1]?.at(-1)?.[0];
          const next = visibleCues[index + 1]?.[0][0];
          const last = cluster[cluster.length - 1][0];
          const leftEdge = previous === undefined ? 0 : percent((previous + at) / 2);
          const rightEdge = next === undefined ? 100 : percent((last + next) / 2);
          const offsetFor = (time: number) => (percent(time) - leftEdge) / (rightEdge - leftEdge) * 100;
          const offset = offsetFor(at);
          const titleFor = ([time, group]: (typeof cluster)[number]) =>
            `${group.map(event => displayCueText(event.cue?.text ?? '')).join(' · ')} · ${fmtPrecise(time)}`;
          const title = titleFor([at, events]);
          const isCurrent = cluster.some(([, group]) => group.some(event => event === current.chord || event === current.text));
          const placement = { left: `clamp(0px, calc(${offset}% - 22px), max(0px, calc(100% - 44px)))` };
          return <div key={at} className="sc-instrument-cue-slot" data-current={isCurrent}
            style={{ left: `${leftEdge}%`, width: `${rightEdge - leftEdge}%` }}>
            {cluster.length === 1 ? <button type="button" className="sc-instrument-cue" data-cue-time={at}
              title={title} aria-label={`Seek to ${title}`} style={placement} onClick={() => seek(at)} />
              : <select className="sc-instrument-cue" style={placement} value=""
                aria-label={`Choose from ${cluster.length} nearby cues`} title={cluster.map(titleFor).join('\n')}
                onChange={event => seek(Number(event.currentTarget.value))}>
                <option value="" disabled>Choose a cue</option>
                {cluster.map(entry => <option key={entry[0]} value={entry[0]}>{titleFor(entry)}</option>)}
              </select>}
            {cluster.map(([time]) => <span key={time} className="sc-instrument-cue-dot"
              data-grouped={cluster.length > 1} style={{ left: `${offsetFor(time)}%` }} />)}
          </div>;
        })}
      </div>
    </div>}
  </div>;
}
