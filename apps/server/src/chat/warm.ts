/**
 * Claude keeps the start of a conversation at hand for five minutes. A step that ran longer (a
 * board being routed, a calculation) used to pay for the whole conversation again, 0.26 dollars in
 * one case. While a tool runs, the same request goes out now and then without asking for a single
 * word: that costs a cent or less and starts the five minutes anew.
 */

/** Before the five minutes are over; they count from the start of a request. */
const EVERY_MS = 4 * 60_000;
/** So long the provider keeps it. */
const KEPT_MS = 5 * 60_000;
/** After about 50 minutes: by then the asking comes near to what it saves. */
const MOST = 12;

/**
 * Asks again every few minutes until it is told to stop. `ask` says whether it still helps; one
 * that fails ends it, and never the turn.
 */
export function keepWarm(
  ask: () => Promise<boolean>,
  since: number,
  { everyMs = EVERY_MS, most = MOST } = {},
): () => void {
  let over = false;
  let timer: NodeJS.Timeout | undefined;
  const next = (from: number, left: number) => {
    if (over || left <= 0) return;
    timer = setTimeout(
      () => {
        const at = Date.now();
        // The computer slept: what was kept is gone, and asking would pay for all of it anew.
        if (at - from > Math.max(KEPT_MS, everyMs)) return;
        void ask()
          .catch(() => false)
          .then((helps) => {
            if (helps) next(at, left - 1);
          });
      },
      Math.max(0, from + everyMs - Date.now()),
    );
    timer.unref();
  };
  next(since, most);
  return () => {
    over = true;
    clearTimeout(timer);
  };
}
