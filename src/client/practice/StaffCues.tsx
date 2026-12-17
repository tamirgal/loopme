import type { KeyboardEvent } from 'react';
import type { ScoreNote } from '../../shared/score';
import { ChordLabel } from './ScoreCues';
import { displayCueText } from './cueText';

export function layoutStaffCues(cues: ScoreNote[], xAt: (at: number) => number, left: number, right: number) {
  return (['text', 'chord'] as const).flatMap(kind => {
    const lane = cues.filter(event => event.cue?.kind === kind);
    const fontSize = kind === 'chord' ? 22 : 16;
    const characterWidth = fontSize * (kind === 'chord' ? .5 : .52);
    const last = lane.at(-1);
    const lastX = last ? xAt(last.at) : right;
    const lastWidth = (last?.cue?.text.length ?? 0) * characterWidth + 1;
    const beforeLast = lane.at(-2);
    const trailingSpace = beforeLast ? (lastX - xAt(beforeLast.at) - 5) * .55 : lastX - left;
    const alignLast = right - lastX < lastWidth && trailingSpace > right - lastX;
    const reserve = alignLast ? Math.min(lastWidth, trailingSpace) : 0;
    return lane.map((event, i) => {
      const text = displayCueText(event.cue!.text);
      const x = xAt(event.at);
      const next = lane[i + 1];
      const nextX = next ? xAt(next.at) - 5 - (next === last ? reserve : 0) : right;
      const alignEnd = event === last && alignLast;
      const capacity = Math.floor((alignEnd ? reserve : nextX - x) / characterWidth);
      const shown = text.length <= capacity ? text : capacity > 1 ? text.slice(0, capacity - 1) + '…' : '';
      return { event, kind, text, shown, x, alignEnd, fontSize };
    });
  });
}

export function StaffCues({ layout, bottom, stacked, seek }: {
  layout: ReturnType<typeof layoutStaffCues>; bottom: number; stacked: boolean; seek: (ms: number) => void;
}) {
  return <g aria-label="Timed staff annotations">
    {layout.map(({ event, text, shown, x, kind, alignEnd, fontSize }) => {
      const y = bottom - (stacked && kind === 'text' ? 26 : 0);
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
