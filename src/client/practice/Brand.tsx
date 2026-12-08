/** The cassette mark is also the standalone site's favicon. */
export function Brand({ home = false }: { home?: boolean }) {
  const wordmark = <><img src={import.meta.env.BASE_URL + 'practice-favicon.svg'} alt="" width="40" height="40" /><span>Loop<i>Me</i></span></>;
  return home ? <h1 className="pr-brand">{wordmark}</h1>
    : <a className="pr-brand" href="#/" aria-label="LoopMe home">{wordmark}</a>;
}
