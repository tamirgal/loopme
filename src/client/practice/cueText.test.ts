import { expect, it } from 'vitest';
import { displayCueText } from './cueText';

it('prints chord roots, bass notes and altered degrees with musical accidentals', () => {
  expect(displayCueText('Bb7(b9,#11)/Ab')).toBe('B♭7(♭9,♯11)/A♭');
  expect(displayCueText('C#dim7/Eb → Fm7 → G♯m7')).toBe('C♯dim7/E♭ → Fm7 → G♯m7');
});

it('formats recognisable chord names inside instructions and preserves adjoining words', () => {
  expect(displayCueText('About Bb7: let the bass ring into (Ab7), then Gb.'))
    .toBe('About B♭7: let the bass ring into (A♭7), then G♭.');
  expect(displayCueText('About the Abbot, Ebensburg, or Goodbye')).toBe('About the Abbot, Ebensburg, or Goodbye');
});
