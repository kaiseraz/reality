import { useCallback, useEffect, useState } from 'react';
import { api, type LocalHandStatus } from './api.ts';

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/** The switch for the little model that operates the bots' computers without costing credit. */
export function LocalHandCard() {
  const [hand, setHand] = useState<LocalHandStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loading = hand?.state === 'loading';
  useEffect(() => {
    let live = true;
    const load = () =>
      api
        .localHand()
        .then((h) => live && setHand(h))
        .catch(() => undefined);
    void load();
    // Only a running download changes by itself.
    const timer = loading ? setInterval(() => void load(), 1000) : undefined;
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [loading]);

  const flip = useCallback((on: boolean) => {
    setBusy(true);
    setError(null);
    api
      .switchLocalHand(on)
      .then(setHand)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  }, []);

  if (!hand || hand.state === 'unsupported') return null;
  const installed = hand.state === 'ready' || hand.state === 'running';
  const share = hand.total ? Math.floor((100 * hand.bytes) / hand.total) : 0;
  const problem = error ?? hand.error;
  return (
    <section className="card local-hand" aria-label="Free clicking">
      <div className="local-hand-row">
        <div className="grow">
          <h2>Free clicking</h2>
          <p className="muted">
            {hand.on && installed
              ? 'On. A small model on this computer does the clicking for your bots and costs nothing. Each bot plans and checks the result.'
              : loading
                ? `Downloading, ${gb(hand.bytes)} of ${gb(hand.total)}. You can go on working.`
                : `A small model on this computer can do the clicking for your bots without using credit. ${installed ? '' : `One download of ${gb(hand.total)}. `}It needs about 3 GB of memory while it clicks.`}
          </p>
        </div>
        <button
          className={hand.on || loading ? 'btn' : 'btn btn-primary'}
          disabled={busy}
          onClick={() => flip(!(loading || (hand.on && installed)))}
        >
          {loading
            ? 'Stop'
            : hand.on && installed
              ? 'Turn off'
              : installed
                ? 'Turn on'
                : 'Download'}
        </button>
      </div>
      {loading && (
        <div
          className="local-hand-bar"
          role="progressbar"
          aria-label="Download"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={share}
        >
          <div style={{ width: `${share}%` }} />
        </div>
      )}
      {problem && (
        <p className="callout tone-bad" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
