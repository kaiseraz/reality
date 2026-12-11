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

Decided on 10 December 2026, when the person left the choice to Reality: Debian stays the only
source. All seven domains so far (ngspice, psi4, LAMMPS, GPAW, R, iapws, ERFA) run from it. Its versions are older
than the ones models know; the probes and the name hints of §4 answer that, while a second
source would add a supply chain whose signatures and pins Reality does not check yet.

### 2. Calibrate before anything counts

`calibrate_instrument` takes three to eight cases. Each case is run three ways:

- **The instrument**, running the case's program in its image.
- **The reference**, a formula or a published value, run in the plain lab image without the
  instrument.
- **The program without the instrument.** If it still gets the reference answer, it computed the
  answer itself, and the case calibrates nothing.

A reference must be known without the instrument. Reality keeps the precise numbers each
instrument has printed (in probes, calibrations and runs); a reference program that holds one of
them as a literal is refused, because the instrument would only agree with itself. In an
evaluation a bot did exactly that, calling psi4's own energy "an independent scan". A formula
computed in the reference program, an exact value or a published value to five digits is fine.

Every case must hit its reference within its tolerance, and each case must name its source. Only
then is the instrument `calibrated`. A failed calibration says which case was off and by how
much.

A case runs with the same limits as a run (ten minutes, two cpus): a case that would pass as a
run must not time out while calibrating. One that does is told to shrink (fewer points, a
coarser grid, a smaller basis). GPAW was the first to need it: three published PBE lattice
constants (Si, C, Al; Haas, Tran and Blaha 2009) at 1 % take about five minutes in all.

The best calibration cases are certified ones. R is calibrated on NIST's Statistical Reference
Datasets: Norris, Longley (six nearly collinear predictors, the classic trap for least squares)
and Wampler1 (an exact polynomial), each to its certified digits. A fit then counts when its
check proves least squares without R: the residual stands at right angles to every column.

A second implementation of the same standard is a reference too. iapws (water and steam,
IAPWS-95) is calibrated on the NIST Chemistry WebBook, which evaluates IAPWS-95 with its own code,
in liquid, vapour and supercritical states. A steam state then counts when its check confirms
dh = T ds at constant pressure from two near states, without any steam table.

A definition is the plainest reference. ERFA (the IAU SOFA routines for time and Earth rotation)
is calibrated on the Julian date of 2000 January 1, the IAU 2000 Earth rotation angle at J2000.0
and the IAU 1982 sidereal time, each computed from its definition without ERFA.

Every run container carries its deadline as a label. The kill at a run's limit comes from the
server; a server that died mid-run left two GPAW cases computing for 17 hours. Any later run
now first stops containers past their deadline.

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
it would only show that the run repeated itself. In evaluations bots did exactly this with
values from their own earlier runs, once labelled a cross-check by a program that never ran.
The refusal names the number and says what counts instead:

- a recomputation from what the result keeps under `info` (coordinates, vectors, spectra);
- a law or a bound (variational, conservation, symmetry, a limit);
- a run of a second calibrated instrument.

Numbers known before the run are references, not copies: the targets and bounds the person set
in the missions of the task's chat, and the values the calibration hit. A literal also counts
as a copy only to its own precision, so a bound such as -76.0 is not one.

The run itself must need its instrument. Reality runs the same program again without it; if
it still reports the same numbers, it wrote them itself, and the run does not count.

Reality writes the instrument's record into every result:

- its id, pinned versions, image id and calibration time;
- what each calibration case proved.

The check requires that the instrument was calibrated, and its verdict names what the
calibration proved. Energies that hit their references do not prove a dipole: calibration asks
for every kind of quantity a run will report.

### 4. Learn the version you have, and keep what worked

Debian's version of a program is often older than the one a model knows: psi4 1.3.2 has no
`SCF DIPOLE`, only its components. Two solo evaluations lost 33 runs guessing such names.

- `probe_instrument` runs a short program inside the instrument and returns what it printed
  (`dir()`, `help()`, `--help`, a tiny input). It works before calibration, and nothing it prints
  counts as a result.
- A failed run names the exact versions and points to the probe. The error comes last and is
  not cut off; the program's own traceback is kept and the wrapper's frames are dropped.
- `run()` returns the program's output and exit code and does not raise on the code: ngspice
  exits 1 after a good batch run.
- `list_instruments` shows, per instrument, programs whose results passed their check. What
  one bot learned about a version's interface reaches the bots after it.
- A name the version lacks is answered with the names it has. An `AttributeError` lists the
  nearest attributes of that object; a `KeyError` lists the keys that are set and look like the
  one asked for, from the program's dicts and from a `variables()` its modules offer (psi4:
  "SCF DIPOLE is not set here; what is set: SCF DIPOLE X, SCF DIPOLE Y, SCF DIPOLE Z").
- A check is code. A bot once passed a sentence as its check and got back only "SyntaxError,
  line 1"; a check without `def check(...)` is now refused when the task is made.
- Each instrument counts the probes bots made into it; the learning panel shows it next to its
  runs, so a person sees whether bots look before they guess.
- A mission lead cannot give up in the first third of its time and tasks. One gave up after
  4 of 20 tasks and 3 of 30 minutes, with every failure saying how to fix it.

With these, a cold solo bot met all three water criteria in 2 of 2 runs (before: 0 of 2), in
3 tasks each.

### 5. Kept, shared, forgotten, re-proven

Instruments belong to the person, so every bot of that person can use the calibrated ones.

An image unused for 30 days is dropped. Its record and pinned versions stay. The next run
rebuilds it and runs its calibration again before it computes anything, so a rebuilt instrument
is never trusted on its old record. The person can withdraw an instrument in the learning
panel; it then needs a new calibration.

## Consequences

- **Proven on two fields with the same code path.**
  - ngspice hits an RC corner, an RLC resonance and a loaded divider within 0.2 %.
  - psi4 hits the hydrogen atom, He⁺ and Szabo–Ostlund's H₂/STO-3G within 0.01 %.
- **Bots do it alone.** A solo bot with no engine for it fetched ngspice, calibrated it on its
  own textbook cases and met a subwoofer filter mission in 3 of 3 runs. The water geometry and
  dipole mission (psi4) is met in some runs, not yet reliably; the failures are wrong physics
  (a dipole with the wrong sign of the electronic part) and checks that repeat earlier runs,
  and the rules above refuse both.
- **Trust rests on the calibration cases.** A bot can still choose easy cases. The rules above
  catch a wrong instrument, a program that computes the answer itself, and a check that tells
  nothing. They do not catch cases far from the actual use. Reviewing cases by a second bot, as
  chip rule packs are reviewed, is the natural next step if evaluations show it is needed.
- **GPU programs and live systems stay out.** This covers what runs headless in a locked Linux
  container: not GPU simulators such as Isaac Sim, and not robot middleware such as ROS 2.
