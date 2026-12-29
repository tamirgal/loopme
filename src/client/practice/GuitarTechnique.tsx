// Read the compact instructions used by imported scores. Leave prose and chord cues alone.
const shapes = {
  bend: 'M1 16 Q12 16 12 2 M8 6 L12 2 L16 6',
  pre: 'M7 16 V2 M3 6 L7 2 L11 6 M7 2 H16',
  release: 'M1 2 Q12 2 12 16 M8 12 L12 16 L16 12',
  return: 'M1 16 Q7 16 8 2 Q9 16 16 16 M5 6 L8 2 L11 6 M12 16 L16 16 L16 12',
  hold: 'M1 16 Q8 16 8 2 H17 M5 6 L8 2 L11 6',
  vibrato: 'M0 10 Q2 1 4 10 T8 10 T12 10 T16 10',
  slide: 'M1 15 L16 3',
  down: 'M1 3 L16 15',
  into: 'M1 15 L12 4 H17',
  legato: 'M1 18 Q9 11 17 18',
  uncertain: '',
};
type Mark = { shape: keyof typeof shapes; label: string };
const named = new Map<string, Mark>([
  ['vib', { shape: 'vibrato', label: '' }], ['vibrato', { shape: 'vibrato', label: '' }],
  ['slide', { shape: 'slide', label: '' }], ['slide up', { shape: 'slide', label: '' }],
  ['slide down', { shape: 'down', label: '' }], ['slide in', { shape: 'into', label: '' }],
  ['h', { shape: 'legato', label: 'H' }], ['hammer-on', { shape: 'legato', label: 'H' }],
  ['p', { shape: 'legato', label: 'P' }], ['pull-off', { shape: 'legato', label: 'P' }],
  ['re-bend & hold', { shape: 'hold', label: '' }],
]);

export function guitarTechnique(text: string) {
  if (text === '?') return { shape: 'uncertain' as const, label: '?' };
  const main = text.split(/\s*·\s*High [A-G][♯♭]?\??$/iu)[0];
  const term = main.replace(/[.?]+$/, '').toLowerCase();
  let mark = named.get(term);
  if (!mark) {
    const match = /^(?:(¼|½|¾|full|1½) )?(bend|pre-?bend|release)(?: to ([a-g][♯♭]?))?(?: (↘|& release)(?: (¼|½|¾))?)?$/u.exec(term);
    if (!match) return null;
    const [, interval, type, target, release, tail] = match;
    const label = interval === 'full' ? '1' : interval ?? target?.toUpperCase() ?? '';
    mark = { shape: type === 'release' ? 'release' : type.startsWith('pre') ? 'pre' : release ? 'return' : 'bend',
      label: tail ? label + '↘' + tail : label };
  }
  return { ...mark, label: mark.label + (main.endsWith('?') ? '?' : '') };
}

export function GuitarTechnique({ mark, x, y, room }: {
  mark: NonNullable<ReturnType<typeof guitarTechnique>>; x: number; y: number; room: number;
}) {
  const stacked = mark.shape === 'legato' || mark.shape === 'uncertain';
  const label = mark.label.replace('?', '');
  const width = stacked ? 18 : 18 + (label ? 3 + label.length * 12 : 0);
  const scale = Math.min(1, room / width);
  return <g transform={`translate(${x} ${y - 9}) scale(${scale}) translate(${-width / 2} -9)`}>
    <rect width={width} height="19" fill="transparent" />
    <path d={shapes[mark.shape]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    {label && <text x={stacked ? 9 : 20} y={mark.shape === 'legato' ? 12 : 15}
      textAnchor={stacked ? 'middle' : 'start'} fill="currentColor" fontSize={mark.shape === 'legato' ? 13 : 15} fontWeight="600">{label}</text>}
  </g>;
}
