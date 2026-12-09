# ADR 0014 — Instruments: programs Reality fetches for itself, trusted once calibrated

Status: accepted

## Context

There are thousands of programs that real work needs, and which ones depends on the task:

- a circuit simulator for a filter,
- a quantum chemistry code for a molecule,
- a molecular dynamics, finite-element or CFD solver.

Hand-writing a lab engine for each one does not scale. Each lab engine so far (rocket, board,
FEM) came with an independent check that was also written by hand. That check is where
"verified" comes from.

If bots can fetch any program, they can also misuse it: wrong units, an unconverged run, a
misparsed output. The result would look like a result. Reality must be able to fetch what a
task needs without losing what makes its results trustworthy.

## Decisions

### 1. Fetch from one trusted source, pinned and locked

`fetch_instrument` takes Debian package names. It builds them into a lab image of their own:
`debian:bookworm-slim`, the main archive only, plus Python with numpy. The packages are free
software, signed by Debian, and the names are checked before they reach the build.

The installed version of each package is recorded, so the image can be rebuilt exactly the
same. At run time the image has the same lockdown as every lab run: no network, read-only, no
privileges, uid 10001, limits. An image over 3 GB is refused.

New sources, such as conda-forge or vendor images, would each be a decision of their own and
need the person's approval.

### 2. Calibrate before anything counts

`calibrate_instrument` takes three to eight cases. Each case is run three ways:

- **The instrument**, running the case's program in its image.
- **The reference**, a formula or a published value, run in the plain lab image without the
  instrument.
- **The program without the instrument.** If it still gets the reference answer, it computed the
  answer itself, and the case calibrates nothing.

Every case must hit its reference within its tolerance, and each case must name its source. Only
then is the instrument `calibrated`. A failed calibration says which case was off and by how
much.

### 3. A run counts only with a proven check

`run_simulation` with engine `instrument` names the instrument, the program that drives it, and a
check written by the bot as `check(result) -> (ok, why)`. The check runs without the instrument.

Before the result counts, Reality proves the check. It must:

- pass the real result;
- reject an empty result;
- reject a result with other numbers;
- reject the result with any single number changed.

That last rule matters because every top-level number is evidence a mission criterion may name.
Numbers the check does not judge go under `info` and count for nothing.

A check that contains the result's own numbers (four or more significant digits) is refused:
it would copy the answer instead of computing it.

Reality writes the instrument's record (id, pinned versions, image id, calibration time) into
every result, and the check requires that the instrument was calibrated.

### 4. Kept, shared, forgotten, re-proven

Instruments belong to the person, so every bot of that person can use the calibrated ones.

An image unused for 30 days is dropped. Its record and pinned versions stay. The next run
rebuilds it and runs its calibration again before it computes anything, so a rebuilt instrument
is never trusted on its old record. The person can withdraw an instrument in the learning
panel; it then needs a new calibration.

## Consequences

- **Proven on two fields with the same code path.**
  - ngspice hits an RC corner, an RLC resonance and a loaded divider within 0.2 %.
  - psi4 hits the hydrogen atom, He⁺ and Szabo–Ostlund's H₂/STO-3G within 0.01 %.
- **Trust rests on the calibration cases.** A bot can still choose easy cases. The rules above
  catch a wrong instrument, a program that computes the answer itself, and a check that tells
  nothing. They do not catch cases far from the actual use. Reviewing cases by a second bot, as
  chip rule packs are reviewed, is the natural next step if evaluations show it is needed.
- **GPU programs and live systems stay out.** This covers what runs headless in a locked Linux
  container: not GPU simulators such as Isaac Sim, and not robot middleware such as ROS 2.
