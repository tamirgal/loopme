import { namespace } from '../../shared/deployment';

export type SnapMode = 'off' | 'note' | 'bar';

function read(key: string) {
  try { return localStorage.getItem(namespace + 'score-timing-' + key); } catch { return null; }
}
export function rememberTiming(key: string, value: number | SnapMode) {
  try { localStorage.setItem(namespace + 'score-timing-' + key, String(value)); } catch { /* Session controls still work. */ }
}
export function readTimingZoom(key: 'time' | 'pitch', fallback: number, max: number) {
  const value = Number(read(key));
  return Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
}
export function readSnapMode(): SnapMode {
  const value = read('snap');
  return value === 'note' || value === 'bar' ? value : 'off';
}

export function closestTimingPoint(points: number[], at: number) {
  return points.reduce<number | undefined>((closest, point) =>
    closest === undefined || Math.abs(point - at) < Math.abs(closest - at) ? point : closest, undefined);
}
