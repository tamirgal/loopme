import { tabStringLines } from './guitarPositions';
import type { guitarTechnique } from './GuitarTechnique';

type Mark = NonNullable<ReturnType<typeof guitarTechnique>>;
type Position = { s: number; f: number };
export type TabAnchor = Position & { x: number; at: number };

export function tabSpans(anchors: TabAnchor[], right: number) {
  const byTime = new Map<number, TabAnchor>();
  for (const a of anchors) {
    // In the imported bent double stops the upper voice rings above the bent string.
    if ((byTime.get(a.at)?.s ?? -1) < a.s) byTime.set(a.at, a);
  }
  const ordered = [...byTime.values()].sort((a, b) => a.x - b.x);
  return new Map(ordered.map((a, i) => {
    const next = ordered[i + 1];
    return [a.at, { ...a, next, end: Math.min(right, next?.x ?? right) }];
  }));
}

export type TabSpans = ReturnType<typeof tabSpans>;

export function TabTechnique({ span, mark }: { span: NonNullable<ReturnType<TabSpans['get']>>; mark: Mark }) {
  const { x, end, s, f, next } = span;
  const y = tabStringLines[s];
  const { shape } = mark;
  const label = mark.label.replace('?', '').replace(/^1$/, 'full');
  const width = end - x;
  const mid = (x + end) / 2;
  const left = x + (f >= 10 ? 9 : 6);
  const right = end - (next && next.f >= 10 ? 10 : 7);
  const arc = (d: string) => <path d={d} fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />;
  const text = (cx: number, cy: number, value: string) =>
    <text x={cx} y={cy} textAnchor="middle" fontSize="13" fontWeight="600" fill="currentColor">{value}</text>;
  const arrow = (cx: number, cy: number, direction: number) =>
    <path d={`M${cx} ${cy}l-3.3 ${direction * 7}h6.6Z`} fill="currentColor" />;
  if (shape === 'vibrato') {
    const count = Math.max(1, Math.floor((width - 3) / 7));
    return <path d={`M${x} 24` + 'q1.75 -4 3.5 0t3.5 0'.repeat(count)}
      fill="none" stroke="currentColor" strokeWidth="2.2" />;
  }
  if (shape === 'legato') {
    const base = y + 7;
    return <g className="sc-legato">
      <path d={`M${x} ${base} Q${mid} ${base + 14} ${end} ${base} Q${mid} ${base + 10} ${x} ${base}`} fill="currentColor" />
      {text(mid, base + 20, label)}
    </g>;
  }
  if (shape === 'into') return arc(`M${x - 15} ${y + 7}L${x - 7} ${y - 2}`);
  if (shape === 'slide' || shape === 'down') {
    const delta = shape === 'down' || (next && next.f < f) ? -4 : 4;
    return arc(`M${Math.min(left,mid - 3)} ${y + delta}L${Math.max(right,mid + 3)} ${y - delta}`);
  }
  const [amount, partial] = label.split('↘');
  const release = shape === 'release';
  const back = shape === 'return';
  const peak = release || shape === 'pre' ? x : partial ? x + width * .37 : back || shape === 'hold' ? mid : x + width * .64;
  const bottom = partial ? 22 : y;
  const tip = partial ? Math.max(peak + 12, end - 6) : Math.max(peak + 4, right);
  return <>
    {!release && <>
      {arc(shape === 'pre' ? `M${x} ${y - 8}V19` :
        `M${Math.min(left, peak - 5)} ${y} Q${peak} ${y} ${peak} 19`)}
      {arrow(peak, 13, 1)}
    </>}
    {amount && text(peak, 9, amount)}
    {(release || back) && <>
      {arc(`M${peak} 14 Q${tip} 14 ${tip} ${bottom - 5}`)}
      {arrow(tip, bottom, -1)}
      {partial && text(tip + 1, 33, partial)}
    </>}
    {shape === 'hold' && arc(`M${peak} 14H${end - 3}`)}
  </>;
}
