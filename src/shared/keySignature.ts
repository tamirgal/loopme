const major = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
const minor = ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯'];
export const keySignatures = [major, minor].flatMap((names, i) => {
  const mode = i ? 'minor' : 'major';
  return names.map((name, index) => ({ value: name + ' ' + mode, name, mode, count: index - 7 }));
});
export const findKey = (value?: string) => keySignatures.find(key => key.value === value);

// Steps from middle C for a treble-clef signature, in conventional order.
const sharps = [10, 7, 11, 8, 5, 9, 6];
const flats = [6, 9, 5, 8, 4, 7, 3];
export function signatureSteps(count: number) {
  return (count < 0 ? flats : sharps).slice(0, Math.abs(count));
}
const letter = (step: number) => ((step % 7) + 7) % 7;
export function keyAccidental(count: number, step: number) {
  return signatureSteps(count).some(mark => letter(mark) === letter(step)) ? Math.sign(count) : 0;
}
export const accidentalGlyph = (accidental: number) => ['♭', '♮', '♯'][accidental + 1];
