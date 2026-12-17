import { signatureSteps } from '../../shared/keySignature';

export function TrebleClef({ x, y, size = 36 }: { x: number; y: number; size?: number }) {
  return <text className="sc-music-glyph sc-staff-clef" x={x} y={y} fontSize={size} aria-hidden="true">{'\uE050'}</text>;
}

export function StaffKeySignature({ count, x, gap, y, name, size = 36 }: {
  count: number; x: number; gap: number; y: (step: number) => number; name?: string; size?: number;
}) {
  if (!count) return null;
  return <g aria-label={name ? 'Key signature ' + name : undefined} fill="currentColor">
    {signatureSteps(count).map((step, i) => <text key={step} x={x + i * gap} y={y(step)}
      className="sc-music-glyph" fontSize={size}>
      {count < 0 ? '\uE260' : '\uE262'}
    </text>)}
  </g>;
}
