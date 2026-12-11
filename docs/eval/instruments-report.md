# Instruments: evaluation with bot teams

Run A2, 10 December 2026, in `apps/server`:
`npm run eval:deep -- out.json <minutes> 1 subwoofer,water,argon --arms=solo,decide,team` (one run
each; the missions are in `apps/server/eval/deep-jobs.ts`). Raw results:
[instruments-eval-a2.json](instruments-eval-a2.json). Decision behind the engine:
[ADR 0014](../adr/0014-instruments.md).

![Score of each run, three missions times three ways of staffing; all nine runs met all criteria](instruments-eval-a2.svg)

## What was asked

Each mission names its criteria as numbers with a tolerance, and only a checked lab run counts as
evidence. The bots had to fetch the right program from Debian, calibrate it on cases with a known
answer, and write a check that Reality proves before the result counts.

| Mission   | Program | Criteria                                                                      |
| --------- | ------- | ----------------------------------------------------------------------------- |
| subwoofer | ngspice | an active low-pass: −3 dB at 120 Hz within 5 %, at least 24 dB down at 500 Hz |
| water     | psi4    | Hartree-Fock geometry of H₂O: bond length, bond angle, dipole moment          |
| argon     | LAMMPS  | solid argon, Lennard-Jones: lattice constant and energy per atom at 0 K       |

The three ways of staffing: **solo**, the lead does the work itself; **decide**, the lead chooses
whether to work alone or hire; **team**, the lead must hire specialists.

## Result

| Way    | Runs | All criteria met | Mean score | Consistent | Minutes (sum) |
| ------ | ---- | ---------------- | ---------- | ---------- | ------------- |
| solo   | 3    | 3                | 85.0       | 2          | 26            |
| decide | 3    | 3                | 92.5       | 3          | 5             |
| team   | 3    | 3                | 92.1       | 3          | 7             |

All nine runs met every criterion. The score is 60 × the share of criteria met, plus 25 × the
mission's quality measure (for example whether the optional numbers were reported too), plus 15
when the reported numbers agree with each other (for argon: the nearest-neighbour distance is
a/√2). Solo water lost the 15 because it did not report what the consistency test needs.

## Reading this honestly

- One run per cell. A second run to confirm it has not been made: the API credit for the model
  ran out before it. Earlier runs on the same day, before the fixes recorded in ADR 0014 §3–4,
  reached all goals in 7 of 9.
- Solo is slower and spends more model calls: on water it needed 13 tasks against 1 for a hired
  specialist.
- The materials mission (`germanium`, GPAW, PBE lattice constant 5.763 Å at 1 %) is defined but
  has not run with bots yet.
- Without bots, every instrument has its own test in `apps/server/test/instruments.test.ts`:
  calibration on published or exact values and one counted run with a proven check, for ngspice,
  psi4, LAMMPS, GPAW (opt-in: `RUN_DFT_TESTS=1`), R, iapws and ERFA.
