/**
 * Notices when the machine slept: a beat that comes long after its time. A job whose time ran out
 * meanwhile did not work too long (seen: a laptop closed while the build plan was drawn).
 */
export function napWatch(everyMs = 5_000, lateMs = 60_000) {
  let last = Date.now();
  let slept = false;
  const look = () => {
    const now = Date.now();
    if (now - last > everyMs + lateMs) slept = true;
    last = now;
  };
  const timer = setInterval(look, everyMs);
  timer.unref();
  return {
    stop: () => {
      clearInterval(timer);
      look();
    },
    slept: () => slept,
  };
}
