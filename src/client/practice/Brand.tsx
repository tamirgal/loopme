import { BackLink } from './BackLink';

/** The cassette mark is also the standalone site's favicon. */
export function Brand({ home = false, root = home, fallback }: { home?: boolean; root?: boolean; fallback?: string }) {
  const wordmark = <><img src={import.meta.env.BASE_URL + 'practice-favicon.svg'} alt="" width="40" height="40" /><span>Loop<i>Me</i></span></>;
  return <div className="pr-brand-nav"><BackLink root={root} fallback={fallback}/>{home ? <h1 className="pr-brand">{wordmark}</h1>
    : <a className="pr-brand" href="#/" aria-label="LoopMe home">{wordmark}</a>}
  </div>;
}
