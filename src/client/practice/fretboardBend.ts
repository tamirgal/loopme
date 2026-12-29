import { guitarTechnique } from './GuitarTechnique';
import { pitchName } from '../../shared/score';

const intervals: Record<string, number> = { '¼': 50, '½': 100, '¾': 150, '1': 200, '1½': 300 };

export function fretboardBend(text: string, midi: number) {
  const mark = guitarTechnique(text);
  if (!mark || !['bend', 'pre', 'hold', 'release', 'return'].includes(mark.shape)) return;
  const amount = mark.label.replaceAll('?', '').split('↘')[0];
  const targetCents = intervals[amount];
  const target = targetCents === undefined
    ? /^[A-G][♯♭]?$/.test(amount) ? amount : undefined
    : pitchName(midi + Math.floor(targetCents / 100)).replace(/-?\d+$/, '') + (targetCents % 100 ? ' +50¢' : '');
  return { shape: mark.shape, amount, target, targetCents };
}
