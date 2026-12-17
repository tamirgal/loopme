import { tuning, type PitchedNote } from '../../shared/score';

export const guitarStringNames = ['e', 'B', 'G', 'D', 'A', 'E'];
export const tabStringLines = [40, 50, 60, 70, 80, 90];

// Reserve recorded fingerings first, then assign the remaining chord tones to available strings.
export function guitarPositions(notes: PitchedNote[]) {
  const positions = new Map<string, { s: number; f: number }>();
  const used = new Set(notes.flatMap((n) => (n.string === undefined ? [] : [n.string])));
  for (const n of [...notes].sort((a, b) => b.midi - a.midi)) {
    const s =
      n.string ?? tuning.findIndex((open, i) => !used.has(i) && n.midi >= open && n.midi - open <= 24);
    if (s >= 0) {
      positions.set(n.id, { s, f: n.midi - tuning[s] });
      used.add(s);
    }
  }
  return positions;
}

export function guitarPositionsByAttack(notes: PitchedNote[]) {
  const attacks = new Map<number, PitchedNote[]>();
  for (const note of notes) {
    const group = attacks.get(note.at) ?? [];
    group.push(note);
    attacks.set(note.at, group);
  }
  return new Map([...attacks.values()].flatMap(group => [...guitarPositions(group)]));
}
