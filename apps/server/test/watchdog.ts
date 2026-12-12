/**
 * A test run that stops moving says so and ends, instead of sitting there until someone looks. The
 * whole suite takes about 25 minutes on a laptop on mains power and over 45 on battery, where the
 * boards and instruments run in real KiCad, FreeCAD and solvers; 75 without an end means stuck.
 */
export default function watchdog(): () => void {
  const limit = Number(process.env.TEST_DEADLINE_MS ?? 75 * 60_000);
  const timer = setTimeout(() => {
    console.error(
      `The test run was still going after ${Math.round(limit / 60_000)} minutes: stopping it.`,
    );
    process.exit(124);
  }, limit);
  timer.unref();
  return () => clearTimeout(timer);
}
