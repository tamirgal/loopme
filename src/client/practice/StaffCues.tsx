import type { KeyboardEvent } from 'react';
import type { ScoreNote } from '../../shared/score';
import { TabTechnique, type TabSpans } from './TabTechnique';
import { GuitarTechnique, guitarTechnique } from './GuitarTechnique';
import { ChordLabel } from './ScoreCues';
import { displayCueText } from './cueText';

export function layoutStaffCues(cues: ScoreNote[], xAt: (at: number) => number, left: number, right: number, attacks?: Map<number, number>) {
  return (['text', 'chord'] as const).flatMap(kind => {
    const lane = cues.filter(event => event.cue?.kind === kind);
    const fontSize = kind === 'chord' ? 22 : 16;
    const characterWidth = fontSize * (kind === 'chord' ? .5 : .52);
    const points = lane.map(event => {
      const text = displayCueText(event.cue!.text);
      const mark = kind === 'text' ? guitarTechnique(text) : null;
      const x = (mark && attacks?.get(event.at)) ?? xAt(event.at);
      return { event, text, mark, x };
    });
    const last = points.at(-1);
    const lastX = last?.x ?? right;
    const lastWidth = (last?.text.length ?? 0) * characterWidth + 1;
    const beforeLast = points.at(-2);
    const trailingSpace = beforeLast ? (lastX - beforeLast.x - 5) * .55 : lastX - left;
    const alignLast = right - lastX < lastWidth && trailingSpace > right - lastX;
    const reserve = alignLast ? Math.min(lastWidth, trailingSpace) : 0;
    return points.map(({ event, text, mark, x }, i) => {
      const previous = points[i - 1];
      const next = points[i + 1];
      const nextX = next ? next.x - 5 - (next.mark ? Math.min(32, (next.x - x) / 2) : next === last ? reserve : 0) : right;
      const alignEnd = event === last?.event && alignLast;
      const capacity = Math.floor((alignEnd ? reserve : nextX - x) / characterWidth);
      const printed = kind === 'chord' ? text.replace(/\?$/, '') : text;
      const shown = printed.length <= capacity ? printed : capacity > 1 ? printed.slice(0, capacity - 1) + '…' : '';
      const room = Math.min(previous ? x - previous.x : 2 * (x - left),
        next ? next.x - x : 2 * (right - x)) - 3;
      return { event, kind, text, shown, x, alignEnd, fontSize, mark, room };
    });
  });
}

export function StaffCues({ layout, bottom, stacked, seek, spans, activeAt }: {
  spans?: TabSpans; activeAt?: Set<number>;
  layout: ReturnType<typeof layoutStaffCues>; bottom: number; stacked: boolean; seek: (ms: number) => void;
}) {
  const tabMarks = spans && layout.some(item => item.mark && spans.has(item.event.at));
  return <g aria-label="Timed staff annotations">
    {layout.map(({ event, text, shown, x, kind, alignEnd, fontSize, mark, room }) => {
      const span = spans?.get(event.at);
      const y = bottom - (stacked && (tabMarks ? kind === 'chord' : kind === 'text') ? 26 : 0);
      const action = {
        role: 'button', tabIndex: 0, 'aria-label': text, 'data-cue-time': event.at,
        onClick: () => seek(event.at),
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            seek(event.at);
          }
        },
      };
      if (mark?.shape === 'uncertain') return null;
      if (mark && span && span.end - span.x >= 12) return <g key={event.id} className="sc-staff-cue sc-technique sc-tab-gesture"
        data-lit={activeAt?.has(event.at)} data-technique={mark.shape} {...action}>
        <title>{text}</title>
        <rect x={span.x - 3} y={mark.shape === 'legato' ? 47 + span.s * 10 : 0}
          width={span.end - span.x} height={mark.shape === 'legato' ? 20 : 30} fill="transparent" />
        <TabTechnique span={span} mark={mark} />
      </g>;
      if (mark && room >= 9) return <g key={event.id} className="sc-staff-cue sc-technique"
        data-technique={mark.shape} {...action}>
        <title>{text}</title>
        <GuitarTechnique mark={mark} x={x} y={y} room={room} />
      </g>;
      return shown
        ? <text key={event.id} x={x} y={y} textAnchor={alignEnd ? 'end' : 'start'} fontSize={fontSize}
            className={`sc-staff-cue sc-staff-cue-${kind}`} {...action}>
            <title>{text}</title>{kind === 'chord' ? <ChordLabel text={shown} staff /> : shown}
          </text>
        : <g key={event.id} className="sc-staff-cue sc-staff-cue-tick" {...action}>
            <title>{text}</title>
            <rect x={x - 5} y={y - 11} width="10" height="16" fill="transparent" />
            <path d={`M${x} ${y - 7}v6`} />
          </g>;
    })}
  </g>;
}
