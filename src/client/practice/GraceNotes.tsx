import { noteLabel, staffPitch, tuning, type GraceNote } from '../../shared/score';
import { accidentalGlyph, keyAccidental } from '../../shared/keySignature';
import { tabStringLines } from './guitarPositions';

export function spaceForGraceNotes(positions: number[], counts: number[], room: number) {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (!total || room <= 0) return { positions, step: 16 };
  const step = Math.min(16, room * 0.5 / total);
  const start = positions[0];
  const scale = 1 - step * total / room;
  let inset = 0;
  return {
    step,
    positions: positions.map((x, index) => {
      inset += (counts[index] ?? 0) * step;
      return start + (x - start) * scale + inset;
    }),
  };
}

export function graceAccidentals(notes: GraceNote[], fifths: number, alterations: Map<number, number>) {
  return notes.map(note => {
    const { step, accidental } = staffPitch(note, fifths);
    const previous = alterations.get(step) ?? keyAccidental(fifths, step);
    alterations.set(step, accidental);
    return accidental !== previous;
  });
}

export function GraceNotes({ notes, x, step, fifths, yAt, marks, tab = false }: {
  notes: GraceNote[]; x: number; step: number; fifths: number; yAt: (step: number) => number;
  marks?: boolean[]; tab?: boolean;
}) {
  const scale = step / 16;
  return <g className="sc-grace-notes" role="group" aria-label={'Grace notes ' + notes.map(noteLabel).join(', ')}>
    {notes.map((note, index) => {
      const cx = x - (notes.length - index - 0.22) * step;
      if (tab) {
        const string = note.string ?? tuning.findIndex(open => note.midi >= open && note.midi - open <= 24);
        return <text key={index} x={cx} y={tabStringLines[string] ?? 107} fontSize={10 * scale}
          dominantBaseline="central" textAnchor="middle">{string < 0 ? noteLabel(note) : note.midi - tuning[string]}</text>;
      }
      const pitch = staffPitch(note, fifths);
      const cy = yAt(pitch.step);
      const ledger = [];
      for (let line = 0; line >= pitch.step; line -= 2) ledger.push(line);
      for (let line = 12; line <= pitch.step; line += 2) ledger.push(line);
      return <g key={index} transform={`translate(${cx} ${cy}) scale(${scale} 1)`}>
        {ledger.map(line => <path key={line} d={`M-5 ${yAt(line) - cy}h10`} stroke="currentColor" />)}
        {marks?.[index] &&
          <text x="-4" y="3" textAnchor="end" fontSize="10">{accidentalGlyph(pitch.accidental)}</text>}
        <ellipse rx="3.6" ry="2.4" transform="rotate(-18)" />
        <path d="M3 -1v-15q5 2 4 7M0 -10l6-4" fill="none" stroke="currentColor" />
      </g>;
    })}
  </g>;
}
