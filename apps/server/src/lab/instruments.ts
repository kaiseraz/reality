import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { prose } from './params.ts';
import type { SandboxService } from '../analysis/sandbox-service.ts';
import type { Check } from '../verification/checks.ts';
import type { LabEngine } from './engines.ts';

/**
 * Instruments: programs Reality fetches for itself when a task needs one nobody built in (a
 * circuit simulator, a quantum chemistry code), and that earn trust before anything they compute
 * counts.
 *
 *   fetch      A bot names Debian packages. Reality builds them into a lab image of their own,
 *              from Debian's main archive only (free software, signed by Debian), and records
 *              the exact version of each so the image can be rebuilt the same. It then runs under
 *              the lab's lockdown: no network, read-only, no privileges, limits.
 *   calibrate  The bot gives at least three cases with a known answer, each computed by the
 *              instrument and, separately, by a reference that runs without it (a formula, a
 *              published value). The instrument must hit every reference within the tolerance,
 *              and each case must really use the instrument: run without it, it must not get
 *              the answer. Only then is it calibrated.
 *   run        A run names a calibrated instrument, the program that drives it and a check of
 *              its result. Reality proves the check before the result counts: it must pass the
 *              real result, reject an empty one and one with other numbers, and not copy the
 *              result's own numbers. The check runs in the plain lab image, without the
 *              instrument.
 *
 * An image nobody used for a while is dropped; the next run rebuilds it from the recorded
 * versions and calibrates it again, so a rebuilt instrument is never trusted on its old record.
 */

export const INSTRUMENT_BASE = process.env.INSTRUMENT_BASE ?? 'debian:bookworm-slim';
export const INSTRUMENT_ID = /^[a-z][a-z0-9_]{1,30}$/;
/** The id a program goes by, however its name was written: calculix-ccx is calculix_ccx. */
export const instrumentId = (name: unknown): string =>
  (typeof name === 'string' ? name : '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .slice(0, 31)
    .replace(/^_+|_+$/g, '');
/** A Debian package name (policy 5.6.7). */
export const DEBIAN_PACKAGE = /^[a-z0-9][a-z0-9+.-]{1,60}$/;
/** An instrument image larger than this is not kept. */
export const MAX_IMAGE_BYTES = 3_000_000_000;
export const MIN_CASES = 3;
/** An input file a run or a case writes to /tmp before its program starts. */
export const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,80}$/;

/**
 * Where a package's Python modules live when Debian keeps them outside the usual path (psi4 puts
 * its package under /usr/lib/<arch>/): the folder above each top-level package it installs.
 */
export function pythonPaths(listing: string): string[] {
  const inits = new Set(
    listing
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.endsWith('/__init__.py')),
  );
  const out = new Set<string>();
  for (const init of inits) {
    let dir = init.slice(0, -'/__init__.py'.length);
    // Up to the top-level package: the highest folder that is still a package.
    while (inits.has(`${dir.slice(0, dir.lastIndexOf('/'))}/__init__.py`))
      dir = dir.slice(0, dir.lastIndexOf('/'));
    const parent = dir.slice(0, dir.lastIndexOf('/'));
    if (
      !/^\/usr\/lib\/python3(\.\d+)?\/(dist|site)-packages$/.test(parent) &&
      parent.startsWith('/')
    )
      out.add(parent);
  }
  return [...out].sort().slice(0, 6);
}
/** Unused for this long, an instrument's image is removed (its record and versions stay). */
export const FORGET_AFTER_DAYS = 30;

export const InstrumentFetch = z.object({
  id: z.string().regex(INSTRUMENT_ID, 'a short name like ngspice or quantum_espresso'),
  packages: z
    .array(z.string().regex(DEBIAN_PACKAGE, 'a Debian package name like ngspice'))
    .min(1)
    .max(8),
  purpose: prose(10, 500),
  howto: prose(0, 3000).default(''),
});
export type InstrumentFetch = z.input<typeof InstrumentFetch>;

export const CalibrationCase = z.object({
  name: z.string().trim().min(3).max(80),
  /** Runs in the instrument's image: drives it and calls summary({...}) with numbers. */
  program: z.string().min(20).max(40_000),
  /** Runs in the plain lab image, without the instrument: summary({...}) with the same keys. */
  reference: z.string().min(10).max(20_000),
  tolerance_pct: z.number().min(0.001).max(10),
  /** Where the reference answer comes from: the formula, the table, the paper. */
  source: prose(5, 300),
  /** Input files written to /tmp before the program runs. */
  files: z.record(z.string().regex(FILE_NAME), z.string().max(200_000)).optional(),
});
export type CalibrationCase = z.infer<typeof CalibrationCase>;

export const CalibrationInput = z
  .object({
    id: z.string().regex(INSTRUMENT_ID),
    cases: z.array(CalibrationCase).min(MIN_CASES).max(8),
  })
  .superRefine((c, ctx) => {
    const programs = new Set(c.cases.map((x) => x.program.replace(/\s+/g, ' ').trim()));
    if (programs.size < c.cases.length)
      ctx.addIssue({ code: 'custom', message: 'Each case must be a different program.' });
    const names = new Set(c.cases.map((x) => x.name.toLowerCase()));
    if (names.size < c.cases.length)
      ctx.addIssue({ code: 'custom', message: 'Each case needs its own name.' });
  });

export type InstrumentStatus = 'fetched' | 'calibrated' | 'failed';

export interface CaseResult {
  name: string;
  ok: boolean;
  source: string;
  keys: { key: string; instrument: number | null; reference: number; dev_pct: number | null }[];
  problem?: string;
}

export interface Instrument {
  id: string;
  authorBot: string;
  packages: string[];
  /** package=version, as built. */
  pins: string[];
  image: string;
  imageId: string;
  bytes: number;
  purpose: string;
  howto: string;
  status: InstrumentStatus;
  calibration: CaseResult[];
  calibratedAt: string | null;
  runs: number;
  note: string;
  pythonPaths: string[];
  /** Precise numbers it printed (probes, calibrations, runs): never a reference for it. */
  seen: number[];
  /** How often bots looked into it with probe_instrument. */
  probes: number;
}

/** What a run and its check learn about the instrument (written into its result by Reality). */
export interface InstrumentStamp {
  id: string;
  status: InstrumentStatus;
  pins: string[];
  image_id: string;
  calibrated_at: string | null;
  cases: number;
  /** The quantities its calibration proved, case by case: what a run of it may be trusted for. */
  calibrated_for?: string[];
  /** Numbers known before the run: the person's mission targets and calibration references. */
  known?: number[];
  python_paths: string[];
}

/** The image an instrument is built into: Debian main, its packages, Python with numpy. */
export function dockerfile(packages: readonly string[], base = INSTRUMENT_BASE): string {
  for (const p of packages) {
    // Pinned versions (name=version) come from dpkg; anything else would reach the shell.
    if (!/^[a-z0-9][a-z0-9+.-]{1,60}(=[A-Za-z0-9.+~:-]{1,80})?$/.test(p))
      throw new Error(`Not a Debian package: ${p}`);
  }
  return [
    `FROM ${base}`,
    'ENV DEBIAN_FRONTEND=noninteractive',
    'RUN apt-get update \\',
    ` && apt-get install -y --no-install-recommends python3 python3-numpy ${packages.join(' ')} \\`,
    ' && rm -rf /var/lib/apt/lists/* \\',
    ' && ln -sf /usr/bin/python3 /usr/local/bin/python',
    'RUN useradd --uid 10001 --no-create-home --home-dir /tmp sandbox || true',
    'USER sandbox',
    'WORKDIR /tmp',
    '',
  ].join('\n');
}

export const imageTag = (id: string, packages: readonly string[]) =>
  `reality-instrument-${id.replace(/_/g, '-')}:${createHash('sha256')
    .update([...packages].sort().join(' '))
    .digest('hex')
    .slice(0, 12)}`;

/** The numbers of a summary, by key (what calibration compares). */
export function numbersOf(summary: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!summary || typeof summary !== 'object') return out;
  for (const [k, v] of Object.entries(summary as Record<string, unknown>)) {
    if (k === 'instrument') continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

/** How far the instrument is from the reference, in percent of the reference. */
export const deviationPct = (got: number, ref: number) =>
  (Math.abs(got - ref) / Math.max(Math.abs(ref), 1e-12)) * 100;

/** A case judged from its three runs: the instrument, the reference, the program without it. */
const LITERAL = /(?<![A-Za-z_0-9.])\d+\.\d+(?:[eE][-+]?\d+)?|(?<![A-Za-z_0-9.])\d+[eE][-+]?\d+/g;

/** A number as written: its value, significant digits, and the size of its last digit. */
function literal(tok: string): { value: number; digits: number; ulp: number } {
  const [mant = '', exp = '0'] = tok.toLowerCase().split('e');
  const dec = mant.includes('.') ? (mant.split('.')[1] ?? '').length : 0;
  return {
    value: Number(tok),
    digits: mant.replace('.', '').replace(/^0+/, '').length,
    ulp: 10 ** (Number(exp) - dec),
  };
}

/** Magnitudes of numbers precise enough to be recognised again: six significant digits or more. */
export function preciseNumbers(text: string): number[] {
  return (text.match(LITERAL) ?? [])
    .map(literal)
    .filter((l) => l.digits >= 6)
    .map((l) => l.value);
}

/**
 * Literals in a reference program that are numbers this instrument printed before: a reference
 * that is the instrument's own earlier output only proves the instrument agrees with itself.
 */
export function echoes(code: string, seen: readonly number[]): string[] {
  const out: string[] = [];
  for (const tok of code.match(LITERAL) ?? []) {
    const l = literal(tok);
    if (l.digits < 6) continue;
    if (
      seen.some((s) => Math.abs(Math.abs(s) - l.value) <= Math.min(2 * l.ulp, 1e-6 * Math.abs(s)))
    )
      out.push(tok);
  }
  return [...new Set(out)];
}

/** Every finite number in a result, nested ones too. */
export function allNumbers(v: unknown, out: number[] = []): number[] {
  if (typeof v === 'number' && Number.isFinite(v)) out.push(v);
  else if (Array.isArray(v)) for (const x of v) allNumbers(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) allNumbers(x, out);
  return out;
}

export function judgeCase(
  c: CalibrationCase,
  runs: {
    instrument: { ok: boolean; summary: unknown; error: string };
    reference: { ok: boolean; summary: unknown; error: string };
    without: { ok: boolean; summary: unknown };
  },
): CaseResult {
  const base = { name: c.name, source: c.source, keys: [] as CaseResult['keys'] };
  if (!runs.reference.ok)
    return { ...base, ok: false, problem: `The reference did not run: ${runs.reference.error}` };
  const ref = numbersOf(runs.reference.summary);
  if (Object.keys(ref).length === 0)
    return { ...base, ok: false, problem: 'The reference gave no numbers: summary({...}).' };
  if (!runs.instrument.ok)
    return { ...base, ok: false, problem: `The instrument did not run: ${runs.instrument.error}` };
  const got = numbersOf(runs.instrument.summary);
  const keys = Object.entries(ref).map(([key, reference]) => {
    const v = got[key];
    return {
      key,
      instrument: v ?? null,
      reference,
      dev_pct: v === undefined ? null : deviationPct(v, reference),
    };
  });
  const missing = keys.filter((k) => k.instrument === null).map((k) => k.key);
  if (missing.length)
    return {
      ...base,
      keys,
      ok: false,
      problem: `The instrument's result has no ${missing.join(', ')}.`,
    };
  const off = keys.filter((k) => (k.dev_pct ?? Infinity) > c.tolerance_pct);
  if (off.length)
    return {
      ...base,
      keys,
      ok: false,
      problem: off
        .map(
          (k) =>
            `${k.key}: ${fmt(k.instrument)} vs ${fmt(k.reference)} (${fmt(k.dev_pct)}% > ${c.tolerance_pct}%)`,
        )
        .join('; '),
    };
  // The same answer without the instrument means the program computed it itself.
  const alone = numbersOf(runs.without.summary);
  if (
    runs.without.ok &&
    keys.every(
      (k) =>
        alone[k.key] !== undefined &&
        deviationPct(alone[k.key] ?? NaN, k.reference) <= c.tolerance_pct,
    )
  )
    return {
      ...base,
      keys,
      ok: false,
      problem:
        'The program gets the same answer without the instrument: it computes it itself, so it calibrates nothing. Let the instrument compute it.',
    };
  return { ...base, keys, ok: true };
}

const fmt = (v: number | null | undefined) =>
  v === null || v === undefined ? '-' : Number(v.toPrecision(6)).toString();

/**
 * Said before anything is imported. A program sees every core of the machine and not the two it
 * may use, starts a thread for each, and they stand in each other's way: a GPAW energy took 12 s
 * on eight threads and 3 s on one, to the same digit. Whoever wants more can still ask for it.
 */
export const ONE_THREAD =
  'import os\nfor _v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"): os.environ.setdefault(_v, "1")\n';

/** What every program in an instrument starts with: its paths, its files and run(). */
const INSTRUMENT_SETUP = String.raw`
import os, subprocess, glob, traceback
os.chdir("/tmp")
_I = P.get("_instrument") or {}
# Python modules a package keeps outside the usual path (psi4 under /usr/lib/<arch>/), for this
# process and for any Python the program starts.
for _p in reversed(_I.get("python_paths") or []):
    if _p not in sys.path:
        sys.path.insert(0, _p)
if _I.get("python_paths"):
    os.environ["PYTHONPATH"] = os.pathsep.join(_I["python_paths"] + [x for x in os.environ.get("PYTHONPATH", "").split(os.pathsep) if x])
os.environ.setdefault("HOME", "/tmp")
# Input files as given, so they need not be nested inside the program's own strings.
for _name, _text in (P.get("files") or {}).items():
    with open(os.path.join("/tmp", _name), "w") as _f:
        _f.write(_text)
def _tail(text, n=25):
    return "\n".join((text or "").rstrip().split("\n")[-n:])
_last = {}
def run(cmd, timeout=1500, **kw):
    """Runs the instrument and returns what it printed (.stdout, .stderr, .returncode). Many
    programs exit non-zero after a good run (ngspice in batch mode), so it does not raise on
    that; if the program then fails, the error shows how this command ended."""
    r = subprocess.run(cmd, cwd="/tmp", capture_output=True, text=True, timeout=timeout, **kw)
    _last.update(cmd=cmd if isinstance(cmd, str) else " ".join(cmd), code=r.returncode, out=r.stdout, err=r.stderr)
    return r
_ns = {"__name__": "__main__", "P": P, "INPUTS": P.get("inputs") or {}, "summary": summary,
       "write_csv": write_csv, "subprocess": subprocess, "run": run, "np": np, "math": math,
       "json": json, "csv": csv, "os": os, "re": __import__("re")}
`;

/**
 * A look into an instrument, for the bot that drives it: the program runs as a run would, and
 * what it prints comes back. Nothing it computes counts.
 */
export const INSTRUMENT_PROBE = `${INSTRUMENT_SETUP}
try:
    exec(compile(P["program"], "probe.py", "exec"), _ns)
except BaseException:
    print(traceback.format_exc()[-1500:])
`;

/** The program a run executes: after the lab prelude, so P, summary() and write_csv() exist. */
export const INSTRUMENT_BODY =
  INSTRUMENT_SETUP +
  String.raw`
try:
    exec(compile(P["program"], "program.py", "exec"), _ns)
except BaseException:
    # What the bot needs to fix it, kept short so the error itself (last) is never cut off: how
    # the last command ended, and the end of the newest log the program wrote.
    _files = sorted((p for p in glob.glob("/tmp/**", recursive=True) if os.path.isfile(p)), key=os.path.getmtime)
    _logs = [p for p in _files if p.rsplit(".", 1)[-1] in ("out", "log", "err")]
    _say = ["(files in /tmp: " + ", ".join(p[5:] for p in _files)[-200:] + ")"]
    if _last:
        _say.append("last command: %s, exit code %d; it printed at the end:\n%s" % (_last["cmd"][:120], _last["code"], (_tail(_last["out"], 8) + "\n" + _tail(_last["err"], 4)).strip()[-450:]))
    elif _logs:
        with open(_logs[-1], errors="replace") as _f:
            _say.append("end of " + _logs[-1] + ":\n" + _tail(_f.read(), 8)[-400:])
    _e = sys.exc_info()[1]
    if isinstance(_e, AttributeError) and getattr(_e, "obj", None) is not None and getattr(_e, "name", None):
        # The names this version does have that look like the one asked for.
        import difflib
        _near = difflib.get_close_matches(_e.name, [n for n in dir(_e.obj) if not n.startswith("_")], 6, 0.45)
        _say.append("this version has no %s%s" % (_e.name, ("; its nearest names: " + ", ".join(_near)) if _near else ""))
    elif isinstance(_e, KeyError) and _e.args and isinstance(_e.args[0], str):
        # A key this version does not set: the keys it does hold, from the program's dicts and
        # from a variables() its modules offer (where programs keep computed results by name).
        import difflib, re, types
        _m = re.search(r"variable (.+?) was not set", _e.args[0])
        _want = _m.group(1) if _m else _e.args[0]
        _keys = set()
        _tbk = _e.__traceback__
        while _tbk is not None:
            if _tbk.tb_frame.f_code.co_filename == "program.py":
                _keys.update(k for v in _tbk.tb_frame.f_locals.values() if isinstance(v, dict) for k in v if isinstance(k, str))
            _tbk = _tbk.tb_next
        for _v in list(_ns.values()):
            for _o in (_v, getattr(_v, "core", None)) if isinstance(_v, types.ModuleType) else ():
                _fv = getattr(_o, "variables", None)
                if callable(_fv):
                    try:
                        _keys.update(k for k in _fv() if isinstance(k, str))
                    except Exception:
                        pass
        _near = difflib.get_close_matches(_want, sorted(_keys), 8, 0.4) or [k for k in sorted(_keys) if any(w in k for w in _want.split())][:8]
        if _near:
            _say.append("%s is not set here; what is set and looks like it: %s" % (_want, ", ".join(_near)))
    if _I.get("pins"):
        _say.append("this is " + ", ".join(_I["pins"]) + ": interfaces differ between versions, so look at what this one offers with probe_instrument (dir(module), help(x), --help) instead of guessing; list_instruments shows programs that worked with it")
    _tb = traceback.format_exc().strip().split("\n")
    # The frames of this wrapper are noise: keep the program's own lines and the error.
    _tb = [l for l in _tb if "/input/main.py" not in l and "exec(compile(P[" not in l and set(l.strip()) != {"^"}]
    sys.stderr.write("\n".join(_say) + "\n" + "\n".join(_tb)[-600:] + "\n")
    # os._exit: a package's exit hooks (psi4 cleans its scratch) would print after the error.
    sys.stderr.flush()
    os._exit(1)
if not os.path.exists("/output/summary.json"):
    raise SystemExit("The program wrote no result: call summary({...}) with its numbers.")
with open("/output/summary.json") as _f:
    _s = json.load(_f)
if not isinstance(_s, dict):
    raise SystemExit("summary(...) takes a dict of results.")
_s["instrument"] = P.get("_instrument") or {}
summary(_s)
if not os.path.exists("/output/result.csv"):
    _flat = [(k, v) for k, v in _s.items() if isinstance(v, (int, float)) and not isinstance(v, bool)]
    write_csv("result.csv", ["quantity", "value"], _flat or [("none", 0)])
`;

export const INSTRUMENT_PARAMS = z.object({
  instrument: z.string().regex(INSTRUMENT_ID),
  /** Python that drives the instrument (subprocess) and calls summary({...}) with numbers. */
  program: z.string().min(20).max(60_000),
  /** Python defining check(result) -> (ok, why), run without the instrument. */
  check: z
    .string()
    .min(20)
    .max(20_000)
    .refine((s) => /^\s*def\s+check\s*\(/m.test(s), {
      message:
        'check is Python code, not a description: def check(result): ... return ok, why, computing what each number must be without the instrument',
    }),
  inputs: z.record(z.string(), z.unknown()).optional(),
  files: z.record(z.string().regex(FILE_NAME), z.string().max(200_000)).optional(),
  /** Set by Reality from the instrument's record; what a bot writes here is replaced. */
  _instrument: z.unknown().optional(),
});

/** What a run and a calibration case may use: the same, so a case that runs as a run calibrates. */
const INSTRUMENT_LIMITS = { cpus: 2, pids: 256, timeoutMs: 600_000, memoryMb: 2048, tmpMb: 1024 };

export const INSTRUMENT_ENGINE: LabEngine = {
  name: 'instrument',
  domain: 'instruments',
  title: 'A calibrated instrument',
  description:
    'Runs a program Reality fetched for this person (fetch_instrument) and that passed its calibration (calibrate_instrument): a circuit simulator, a chemistry code, anything in Debian. params: instrument (its id), files (optional: {name: text}, input files written to /tmp before the program starts, e.g. {"c.cir": "...netlist..."}; no need to nest them in Python strings), program (Python, run in /tmp, that runs the program with run([...]), e.g. out = run(["ngspice", "-b", "c.cir"]).stdout, which returns .stdout, .stderr and .returncode and does not raise on a non-zero exit (ngspice exits 1 after a good batch run), parses its output and calls summary({...}) with the numbers; re, os, json, math, np and INPUTS (params.inputs) are there; a Debian package\x27s Python module, e.g. psi4, imports directly; when the program fails, the error lists the files it left in /tmp and the end of the newest log), check (Python defining check(result) that returns (ok, why): it gets the summary dict and must decide whether the numbers are right from an independent computation, e.g. a formula, a bound, a conservation law; it runs without the instrument). The check is proven before the result counts: it must pass the real result and reject an empty one and one with other numbers, it must reject the result with any single number of it changed (so every top-level number is checked; put numbers the check does not judge into a dict under "info": kept, but they count for nothing), and it must not copy the result\x27s numbers. Top-level numbers are evidence a mission criterion names by key, so name them as the criteria do (e.g. cutoff_hz). Only a calibrated instrument runs; list_instruments shows them.',
  params: INSTRUMENT_PARAMS as unknown as z.ZodType<Record<string, unknown>>,
  requires: [],
  check: 'instrument_checked',
  checkDescription:
    "Runs the run's own check without the instrument and proves it first: it must pass the result, reject an empty result, one with other numbers and one with any single number changed, and not copy the result's numbers. The instrument must have been calibrated.",
  body: INSTRUMENT_BODY,
  instrument: true,
  limits: INSTRUMENT_LIMITS,
};

export const INSTRUMENT_CHECK: Check = {
  name: 'instrument_checked',
  description: INSTRUMENT_ENGINE.checkDescription,
  params: z.object({ step: z.string() }).passthrough() as unknown as z.ZodType<
    Record<string, unknown>
  >,
  needsResult: true,
  needsData: false,
  body: String.raw`
import copy, re
claim = CLAIM if isinstance(CLAIM, dict) else {}
inst = claim.get("instrument") or {}
data = {k: v for k, v in claim.items() if k != "instrument"}
mismatches = []
if inst.get("status") != "calibrated":
    mismatches.append({"problem": "the instrument was not calibrated when it ran", "expected": "calibrated", "claimed": inst.get("status")})
code = P.get("check") or ""
fn = None
try:
    ns = {"__name__": "check", "math": math, "json": json}
    exec(compile(code, "check.py", "exec"), ns)
    fn = ns.get("check")
    if not callable(fn):
        raise ValueError("no function check(result)")
except Exception as e:
    fn = None
    mismatches.append({"problem": "the check does not run", "expected": "check(result) -> (ok, why)", "claimed": (type(e).__name__ + ": " + str(e))[:200]})
def judge(s):
    try:
        r = fn(copy.deepcopy(s))
    except Exception as e:
        return False, ("raised " + type(e).__name__ + ": " + str(e))[:160]
    if isinstance(r, tuple):
        return bool(r[0]), str(r[1] if len(r) > 1 else "")[:200]
    return bool(r), ""
def moved(x):
    if isinstance(x, bool):
        return x
    if isinstance(x, (int, float)):
        return 7 if x == 0 else x * 1.37 + 1
    if isinstance(x, dict):
        return {k: moved(v) for k, v in x.items()}
    if isinstance(x, list):
        return [moved(v) for v in x]
    return x
def sig_digits(v):
    m = ("%.10g" % abs(v)).split("e")[0].replace(".", "").strip("0")
    return len(m)
def literal(tok):
    # Its value, its significant digits and the size of its last digit: 76.0 is a bound, not a copy.
    mant, _, exp = tok.lower().partition("e")
    dec = len(mant.split(".")[1]) if "." in mant else 0
    return float(tok), len(mant.replace(".", "").lstrip("0")), 10.0 ** ((int(exp) if exp else 0) - dec)
# Values the person stated (a mission's targets) or that calibration proved are references, not copies.
known = [abs(float(x)) for x in (inst.get("known") or []) if isinstance(x, (int, float)) and not isinstance(x, bool)]
literals = [literal(t) for t in re.findall(r"(?<![A-Za-z_0-9.])\d+\.\d+(?:[eE][-+]?\d+)?|(?<![A-Za-z_0-9.])\d+[eE][-+]?\d+", code)]
literals = [(t, n, ulp) for t, n, ulp in literals if n >= 4 and not any(abs(t - x) <= 1e-9 * max(1.0, x) for x in known)]
copied = []
for k, v in data.items():
    if isinstance(v, (int, float)) and not isinstance(v, bool) and v != 0 and sig_digits(v) >= 4:
        hit = [t for t, n, ulp in literals if abs(abs(v) - t) <= min(2 * ulp, 5e-4 * abs(v))]
        if hit:
            copied.append("%s = %s holds %s" % (k, ("%.8g" % v), ("%.10g" % hit[0])))
if copied:
    # A number the check already holds says only that the run repeated itself: an earlier run's
    # output, or a value remembered, is no reference. What counts is what must hold for it.
    mismatches.append({"problem": "the check holds the result's own numbers instead of judging them (" + "; ".join(copied[:3]) + "): a value from an earlier run is no reference. Judge each number by what must hold: recompute it from what the result keeps under info (coordinates, vectors, spectra), a law or bound (variational, conservation, symmetry, a limit), or a run of a second calibrated instrument; put numbers you cannot judge under info", "expected": "an independent judgement", "claimed": ", ".join(c.split(" = ")[0] for c in copied)})
numbers = [k for k, v in data.items() if isinstance(v, (int, float)) and not isinstance(v, bool)]
if not numbers:
    mismatches.append({"problem": "the result has no numbers to check", "expected": "summary({...}) with numbers", "claimed": list(data)[:6]})
why_real = ""
if fn is not None:
    ok, why_real = judge(data)
    if not ok:
        mismatches.append({"problem": "the check rejects the result", "expected": "pass", "claimed": why_real or "failed"})
    for what, s in (("an empty result", {}), ("the result with other numbers", moved(data))):
        if judge(s)[0]:
            mismatches.append({"problem": "the check passes " + what + ", so it tells nothing", "expected": "reject", "claimed": "passed"})
    # Every number of the result is evidence a mission may count: the check must see each one move.
    if ok:
        blind = [k for k in numbers if judge(dict(data, **{k: moved(data[k])}))[0]]
        if blind:
            mismatches.append({"problem": "the check does not look at " + ", ".join(blind[:6]) + " (put numbers it does not judge under info)", "expected": "reject", "claimed": "passed"})
note =(("instrument %s (%s), " % (inst.get("id"), ", ".join(inst.get("pins") or []))) +
        ("%d numbers checked" % len(numbers)) + ((": " + why_real) if why_real else "") +
        ("; calibrated for " + "; ".join(inst.get("calibrated_for"))[:300] if inst.get("calibrated_for") else ""))
if mismatches:
    note = "; ".join(m["problem"] + (" (" + str(m["claimed"]) + ")" if m.get("claimed") not in (None, "passed") else "") for m in mismatches[:4])
verdict(not mismatches, len(numbers), 0.0, mismatches, note)
`,
  limits: { timeoutMs: 120_000, memoryMb: 1024 },
};

interface Row {
  owner_key: string;
  id: string;
  author_bot: string;
  packages: string[];
  pins: string[];
  image: string;
  image_id: string;
  bytes: string | number;
  purpose: string;
  howto: string;
  cases: CalibrationCase[];
  calibration: CaseResult[];
  status: InstrumentStatus;
  calibrated_at: Date | null;
  runs: number;
  note: string;
  python_paths: string[] | null;
  seen: number[] | null;
  probes: number | null;
}

const view = (r: Row): Instrument => ({
  id: r.id,
  authorBot: r.author_bot,
  packages: r.packages,
  pins: r.pins,
  image: r.image,
  imageId: r.image_id,
  bytes: Number(r.bytes),
  purpose: r.purpose,
  howto: r.howto,
  status: r.status,
  calibration: r.calibration,
  calibratedAt: r.calibrated_at ? r.calibrated_at.toISOString() : null,
  runs: r.runs,
  note: r.note,
  pythonPaths: r.python_paths ?? [],
  seen: (r.seen ?? []).map(Number),
  probes: r.probes ?? 0,
});

const stamp = (i: Instrument): InstrumentStamp => ({
  id: i.id,
  status: i.status,
  pins: i.pins,
  image_id: i.imageId,
  calibrated_at: i.calibratedAt,
  python_paths: i.pythonPaths,
  cases: i.calibration.length,
  calibrated_for: i.calibration.map((c) => `${c.name}: ${c.keys.map((k) => k.key).join(', ')}`),
});

type Docker = (
  args: string[],
  opts?: { stdin?: string; timeoutMs?: number },
) => Promise<{ code: number | null; stdout: string; stderr: string }>;

/** Docker, called without a shell (arguments are passed as they are). */
export function dockerCli(bin: string): Docker {
  return (args, opts = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, args, { shell: false, windowsHide: true });
      let stdout = '';
      let stderr = '';
      child.stdout.on(
        'data',
        (c: Buffer) => (stdout = (stdout + c.toString('utf8')).slice(-200_000)),
      );
      child.stderr.on(
        'data',
        (c: Buffer) => (stderr = (stderr + c.toString('utf8')).slice(-200_000)),
      );
      const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 120_000);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
      else child.stdin.end();
    });
}

const must = <T>(v: T | undefined): T => {
  if (v === undefined) throw new Error('The instrument record is gone.');
  return v;
};

const tail = (s: string, n = 700) => (s.length > n ? `…${s.slice(-n)}` : s).trim();

/** Built here from Debian by its package names. An image from elsewhere would not come back. */
const rebuildable = (r: { image: string; id: string; packages: string[] }) =>
  r.image === imageTag(r.id, r.packages);

export class Instruments {
  private readonly docker: Docker;
  private readonly busy = new Map<string, Promise<unknown>>();

  constructor(
    private readonly deps: {
      pool: pg.Pool;
      sandbox: SandboxService | null;
      dockerBin: string;
      docker?: Docker;
      /** How much disk all instruments together may take; the longest unused go first. */
      budgetBytes?: number;
    },
  ) {
    this.docker = deps.docker ?? dockerCli(deps.dockerBin);
  }

  /** One build or calibration per instrument at a time. */
  private once<T>(key: string, work: () => Promise<T>): Promise<T> {
    const prev = this.busy.get(key) ?? Promise.resolve();
    const next = prev.then(work, work);
    this.busy.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  async get(ownerId: string | null, id: string): Promise<Instrument | undefined> {
    const { rows } = await this.deps.pool.query<Row>(
      'SELECT * FROM instruments WHERE owner_key = $1 AND id = $2',
      [ownerId ?? '', id],
    );
    return rows[0] ? view(rows[0]) : undefined;
  }

  async list(ownerId: string | null): Promise<Instrument[]> {
    const { rows } = await this.deps.pool.query<Row>(
      "SELECT * FROM instruments WHERE owner_key = $1 ORDER BY status = 'calibrated' DESC, runs DESC, id",
      [ownerId ?? ''],
    );
    return rows.map(view);
  }

  /**
   * Programs that drove this instrument to a result whose check passed, newest first: what a bot
   * learned about this version's interface, for the bots after it (and for itself next time).
   */
  async worked(
    ownerId: string | null,
    id: string,
    limit = 2,
  ): Promise<{ taskId: string; program: string; files: string[] }[]> {
    const { rows } = await this.deps.pool.query<{
      task_id: string;
      program: string;
      files: Record<string, string> | null;
    }>(
      `SELECT task_id, program, files FROM (
         SELECT DISTINCT ON (p.task_id) p.task_id, p.params->>'program' AS program,
                p.params->'files' AS files, e.id AS event_id
           FROM task_presets p
           JOIN tasks t ON t.id = p.task_id
           JOIN events e ON e.task_id = p.task_id AND e.type = 'check.completed'
                        AND e.payload->>'status' = 'passed'
          WHERE p.engine = 'instrument' AND p.params->>'instrument' = $2
            AND coalesce(t.owner_id, '') = $1
          ORDER BY p.task_id, e.id DESC
       ) x ORDER BY event_id DESC LIMIT $3`,
      [ownerId ?? '', id, limit],
    );
    return rows.map((r) => ({
      taskId: r.task_id,
      program: r.program,
      files: Object.keys(r.files ?? {}),
    }));
  }

  private async build(
    packages: readonly string[],
    tag: string,
  ): Promise<
    | { ok: true; pins: string[]; imageId: string; bytes: number; pythonPaths: string[] }
    | { ok: false; reason: string }
  > {
    const built = await this.docker(['build', '--pull=false', '-t', tag, '-'], {
      stdin: dockerfile(packages),
      timeoutMs: 900_000,
    });
    if (built.code !== 0) {
      const why =
        built.stderr
          .split('\n')
          .filter((l) => /E: |Unable to locate|has no installation candidate|error/i.test(l))
          .slice(-4)
          .join(' ') || tail(built.stderr);
      return { ok: false, reason: `Debian could not install it: ${why}` };
    }
    const info = await this.docker(['image', 'inspect', '-f', '{{.Id}} {{.Size}}', tag]);
    const [imageId = '', size = '0'] = info.stdout.trim().split(' ');
    const bytes = Number(size);
    if (bytes > MAX_IMAGE_BYTES) {
      await this.docker(['image', 'rm', '-f', tag]);
      return {
        ok: false,
        reason: `It is ${(bytes / 1e9).toFixed(1)} GB; an instrument may take ${MAX_IMAGE_BYTES / 1e9} GB. Name fewer or smaller packages.`,
      };
    }
    return { ok: true, imageId, bytes, ...(await this.inside(packages, tag)) };
  }

  /** What an image holds of the packages it was made for: their versions, and where Python looks. */
  private async inside(
    packages: readonly string[],
    tag: string,
  ): Promise<{ pins: string[]; pythonPaths: string[] }> {
    const names = packages.map((p) => p.split('=')[0] ?? p);
    const q = await this.docker(
      [
        'run',
        '--rm',
        '--network',
        'none',
        tag,
        'dpkg-query',
        '-W',
        '-f',
        '$' + '{Package}=$' + '{Version}\\n',
        ...names,
      ],
      { timeoutMs: 60_000 },
    );
    const pins = q.stdout
      .replace(/\\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^[a-z0-9][a-z0-9+.-]+=\S+$/.test(l));
    const listed = await this.docker(
      ['run', '--rm', '--network', 'none', tag, 'dpkg', '-L', ...names],
      {
        timeoutMs: 60_000,
      },
    );
    return {
      pins: pins.length ? pins : [...packages],
      pythonPaths: pythonPaths(listed.stdout),
    };
  }

  /**
   * Takes on a program whose image is already on this machine. It gets the same record as one
   * fetched a minute ago and no more rights; a record that is there already is left as it is.
   */
  async enrol(
    ownerId: string | null,
    p: { id: string; image: string; packages: string[]; purpose: string },
  ): Promise<void> {
    if (await this.get(ownerId, p.id)) return;
    const info = await this.docker(['image', 'inspect', '-f', '{{.Id}} {{.Size}}', p.image]);
    const [imageId = '', size = '0'] = info.stdout.trim().split(' ');
    const { pins, pythonPaths: paths } = await this.inside(p.packages, p.image);
    await this.deps.pool.query(
      `INSERT INTO instruments (owner_key, id, author_bot, packages, pins, image, image_id, bytes, purpose, status, last_used, python_paths)
       VALUES ($1, $2, 'shelf', $3, $4, $5, $6, $7, $8, 'fetched', now(), $9)
       ON CONFLICT (owner_key, id) DO NOTHING`,
      [
        ownerId ?? '',
        p.id,
        [...p.packages].sort(),
        pins,
        p.image,
        imageId,
        Number(size) || 0,
        p.purpose,
        paths,
      ],
    );
  }

  /** It was asked something just now: the longest unused go first when room is needed. */
  async touch(ownerId: string | null, id: string): Promise<void> {
    await this.deps.pool.query(
      'UPDATE instruments SET last_used = now() WHERE owner_key = $1 AND id = $2',
      [ownerId ?? '', id],
    );
  }

  /** Which bytes stand under its image name today; an exam passed on others is no exam. */
  async refreshImage(ownerId: string | null, id: string): Promise<string> {
    const inst = await this.get(ownerId, id);
    if (!inst) return '';
    const now = (
      await this.docker(['image', 'inspect', '-f', '{{.Id}}', inst.image])
    ).stdout.trim();
    return now || inst.imageId;
  }

  /**
   * Lets go of the longest unused programs until the rest fits the budget. Only what Debian can
   * build again is dropped: the record stays, and the program comes back when it is asked for.
   */
  async makeRoom(keep: string): Promise<string[]> {
    const budget = this.deps.budgetBytes;
    if (!budget) return [];
    const have = await this.docker(['images', '--format', '{{.Repository}}:{{.Tag}}']);
    const present = new Set(have.stdout.split('\n').map((l) => l.trim()));
    const { rows } = await this.deps.pool.query<{
      image: string;
      bytes: string;
      id: string;
      packages: string[];
    }>(
      `SELECT image, max(bytes) AS bytes, min(id) AS id, (array_agg(to_json(packages)))[1] AS packages
         FROM instruments WHERE image <> '' GROUP BY image ORDER BY max(last_used)`,
    );
    const here = rows.filter((r) => present.has(r.image));
    let used = here.reduce((sum, r) => sum + Number(r.bytes), 0);
    const dropped: string[] = [];
    for (const r of here) {
      if (used <= budget) break;
      if (r.image === keep || !rebuildable(r)) continue;
      const out = await this.docker(['image', 'rm', r.image]);
      if (out.code !== 0) continue; // a run is using it
      used -= Number(r.bytes);
      dropped.push(r.image);
    }
    return dropped;
  }

  /** Fetches packages from Debian into an instrument image (minutes the first time). */
  async fetch(
    ownerId: string | null,
    bot: string,
    input: InstrumentFetch,
  ): Promise<{ ok: true; instrument: Instrument } | { ok: false; reason: string }> {
    if (!this.deps.sandbox) return { ok: false, reason: 'The lab has no sandbox here.' };
    const packages = [...new Set(input.packages)].sort();
    const tag = imageTag(input.id, packages);
    return this.once(`${ownerId ?? ''}/${input.id}`, async () => {
      await this.forget().catch(() => undefined);
      const built = await this.build(packages, tag);
      if (!built.ok) return built;
      const { rows } = await this.deps.pool.query<Row>(
        `INSERT INTO instruments (owner_key, id, author_bot, packages, pins, image, image_id, bytes, purpose, howto, status, last_used, python_paths)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'fetched', now(), $11)
         ON CONFLICT (owner_key, id) DO UPDATE SET author_bot = $3, packages = $4, pins = $5, image = $6,
           image_id = $7, bytes = $8, python_paths = $11, purpose = $9, howto = $10, last_used = now(), updated_at = now(),
           status = CASE WHEN instruments.image_id = $7 THEN instruments.status ELSE 'fetched' END,
           note = CASE WHEN instruments.image_id = $7 THEN instruments.note ELSE 'Fetched anew: calibrate it.' END
         RETURNING *`,
        [
          ownerId ?? '',
          input.id,
          bot,
          packages,
          built.pins,
          tag,
          built.imageId,
          built.bytes,
          input.purpose,
          input.howto ?? '',
          built.pythonPaths,
        ],
      );
      await this.makeRoom(tag).catch(() => undefined);
      return { ok: true as const, instrument: view(must(rows[0])) };
    });
  }

  private async runIn(
    image: string | undefined,
    program: string,
    files: Record<string, string> | undefined,
    pythonPaths: string[],
    label: string,
    taskId: string | null,
    body = INSTRUMENT_BODY,
  ): Promise<{ ok: boolean; summary: unknown; error: string; stdout: string }> {
    const sandbox = this.deps.sandbox;
    if (!sandbox) return { ok: false, summary: undefined, error: 'no sandbox', stdout: '' };
    // Loaded here: engines.ts lists this module's engine, so a top-level import would be a cycle.
    const { labPrelude } = await import('./engines.ts');
    const exec = await sandbox.execute({
      taskId,
      kind: 'capability-test',
      label,
      code:
        ONE_THREAD +
        labPrelude({
          program,
          files: files ?? {},
          _instrument: { calibrating: true, python_paths: pythonPaths },
        }) +
        body,
      ...(image ? { image } : {}),
      // As long as a run may take: a case that would pass as a run must not time out here.
      limits: INSTRUMENT_LIMITS,
    });
    await exec.result.cleanup();
    const ok = exec.result.status === 'succeeded';
    return {
      ok,
      summary: exec.summary,
      stdout: exec.result.stdout,
      error: ok
        ? ''
        : tail(
            exec.result.status === 'timed_out'
              ? `timed out after ${INSTRUMENT_LIMITS.timeoutMs / 60_000} minutes (the three ways of a case run at once and share the cpus): make the case smaller, e.g. fewer points, a coarser grid, a smaller basis`
              : exec.result.stderr.trim() ||
                  `${exec.result.status}, exit code ${exec.result.exitCode}`,
            500,
          ),
    };
  }

  /**
   * Runs a short program in the instrument and returns what it printed: how a bot learns the
   * interface of the exact version it has (dir(), help(), --help, a tiny input) before it writes
   * a run. Works before calibration; nothing it prints counts as a result.
   */
  async probe(
    ownerId: string | null,
    id: string,
    program: string,
    files?: Record<string, string>,
  ): Promise<{ ok: true; printed: string } | { ok: false; reason: string }> {
    const inst = await this.get(ownerId, id);
    if (!inst) return { ok: false, reason: `No instrument ${id}: fetch_instrument first.` };
    const out = await this.runIn(
      inst.image,
      program,
      files,
      inst.pythonPaths,
      `probe ${id}`,
      null,
      INSTRUMENT_PROBE,
    );
    const printed = (out.stdout + (out.ok ? '' : `\n${out.error}`)).trim();
    // A number seen in a probe is the instrument's own: it cannot come back as a reference.
    await this.remember(ownerId, id, preciseNumbers(printed));
    await this.deps.pool.query(
      'UPDATE instruments SET probes = probes + 1 WHERE owner_key = $1 AND id = $2',
      [ownerId ?? '', id],
    );
    return {
      ok: true,
      printed:
        printed.length > 6000 ? `…${printed.slice(-6000)}` : printed || '(it printed nothing)',
    };
  }

  /** Runs every case three ways and keeps the instrument's status to what they show. */
  async calibrate(
    ownerId: string | null,
    id: string,
    cases: CalibrationCase[],
    taskId: string | null = null,
  ): Promise<{ ok: true; instrument: Instrument } | { ok: false; reason: string }> {
    return this.once(`${ownerId ?? ''}/${id}`, () => this.calibrateNow(ownerId, id, cases, taskId));
  }

  /** Keeps the precise numbers an instrument printed (the latest 3000), so none returns as a reference. */
  async remember(ownerId: string | null, id: string, numbers: number[]): Promise<void> {
    const precise = numbers.filter(
      (n) => Number.isFinite(n) && preciseNumbers(String(n)).length > 0,
    );
    if (precise.length === 0) return;
    await this.deps.pool.query(
      `UPDATE instruments SET seen = (seen || $3::float8[])[greatest(1, cardinality(seen) + cardinality($3::float8[]) - 2999):]
        WHERE owner_key = $1 AND id = $2`,
      [ownerId ?? '', id, precise.slice(-3000)],
    );
  }

  /** The same, for a run of a task: its person's instrument. */
  async rememberRun(taskId: string, id: string, result: unknown): Promise<void> {
    const { rows } = await this.deps.pool.query<{ owner: string }>(
      `SELECT coalesce(owner_id, '') AS owner FROM tasks WHERE id = $1`,
      [taskId],
    );
    if (rows[0]) await this.remember(rows[0].owner || null, id, allNumbers(result));
  }

  private async calibrateNow(
    ownerId: string | null,
    id: string,
    cases: CalibrationCase[],
    taskId: string | null,
  ): Promise<{ ok: true; instrument: Instrument } | { ok: false; reason: string }> {
    const inst = await this.get(ownerId, id);
    if (!inst) return { ok: false, reason: `No instrument ${id}: fetch_instrument first.` };
    const results = await Promise.all(
      cases.map(async (c) => {
        const [instrument, reference, without] = await Promise.all([
          this.runIn(
            inst.image,
            c.program,
            c.files,
            inst.pythonPaths,
            `calibrate ${id}: ${c.name}`,
            taskId,
          ),
          this.runIn(
            undefined,
            c.reference,
            undefined,
            [],
            `reference for ${id}: ${c.name}`,
            taskId,
          ),
          this.runIn(
            undefined,
            c.program,
            c.files,
            [],
            `${id}: ${c.name} without the instrument`,
            taskId,
          ),
        ]);
        const judged = judgeCase(c, { instrument, reference, without });
        const echoed = echoes(c.reference, inst.seen);
        return echoed.length && judged.ok
          ? {
              ...judged,
              ok: false,
              problem: `Its reference holds ${echoed.slice(0, 3).join(', ')}, a number this instrument printed before: a reference must be known without the instrument (a formula, an exact value, a published table), or the instrument only agrees with itself.`,
            }
          : judged;
      }),
    );
    // What it printed now is known from now on, for the next calibration.
    await this.remember(
      ownerId,
      id,
      allNumbers(results.map((r) => r.keys.map((k) => k.instrument))),
    );
    const passed = results.every((r) => r.ok);
    const { rows } = await this.deps.pool.query<Row>(
      `UPDATE instruments SET cases = $3, calibration = $4, status = $5, updated_at = now(), last_used = now(),
         calibrated_at = CASE WHEN $5 = 'calibrated' THEN now() ELSE calibrated_at END, note = $6
       WHERE owner_key = $1 AND id = $2 RETURNING *`,
      [
        ownerId ?? '',
        id,
        JSON.stringify(cases),
        JSON.stringify(results),
        passed ? 'calibrated' : 'failed',
        passed
          ? ''
          : results
              .filter((r) => !r.ok)
              .map((r) => `${r.name}: ${r.problem}`)
              .join(' | ')
              .slice(0, 2000),
      ],
    );
    return { ok: true, instrument: view(must(rows[0])) };
  }

  /**
   * What a lab run needs: the image of a calibrated instrument of the task's person. An image
   * that was dropped is rebuilt from the recorded versions and calibrated again first.
   */
  async forRun(
    taskId: string,
    id: string,
  ): Promise<{ ok: true; image: string; stamp: InstrumentStamp } | { ok: false; reason: string }> {
    const { rows } = await this.deps.pool.query<Row>(
      `SELECT i.* FROM instruments i JOIN tasks t ON t.id = $1
        WHERE i.owner_key = coalesce(t.owner_id, '') AND i.id = $2`,
      [taskId, id],
    );
    const row = rows[0];
    if (!row)
      return {
        ok: false,
        reason: `No instrument ${id}: fetch_instrument, then calibrate_instrument.`,
      };
    let inst = view(row);
    if (inst.status !== 'calibrated')
      return {
        ok: false,
        reason: `Instrument ${id} is ${inst.status}${inst.note ? ` (${inst.note.slice(0, 300)})` : ''}: calibrate_instrument first; nothing it computes counts before.`,
      };
    const owner = row.owner_key || null;
    const present = await this.docker(['image', 'inspect', '-f', '{{.Id}}', inst.image]);
    if (present.code !== 0 || present.stdout.trim() !== inst.imageId) {
      const rebuilt = await this.once(`${row.owner_key}/${id}`, async () => {
        const b = await this.build(inst.pins, inst.image);
        if (!b.ok) return b;
        await this.deps.pool.query(
          `UPDATE instruments SET image_id = $3, bytes = $4, python_paths = $5, updated_at = now() WHERE owner_key = $1 AND id = $2`,
          [row.owner_key, id, b.imageId, b.bytes, b.pythonPaths],
        );
        return b;
      });
      if (!rebuilt.ok) {
        await this.deps.pool.query(
          `UPDATE instruments SET status = 'failed', note = $3 WHERE owner_key = $1 AND id = $2`,
          [row.owner_key, id, `Could not be rebuilt: ${rebuilt.reason}`.slice(0, 2000)],
        );
        return { ok: false, reason: `Instrument ${id} could not be rebuilt: ${rebuilt.reason}` };
      }
      const again = await this.calibrate(owner, id, row.cases, taskId);
      if (!again.ok) return again;
      inst = again.instrument;
      if (inst.status !== 'calibrated')
        return {
          ok: false,
          reason: `Instrument ${id} was rebuilt and no longer passes its calibration: ${inst.note.slice(0, 400)}`,
        };
    }
    await this.deps.pool.query(
      `UPDATE instruments SET runs = runs + 1, last_used = now() WHERE owner_key = $1 AND id = $2`,
      [row.owner_key, id],
    );
    return {
      ok: true,
      image: inst.image,
      stamp: { ...stamp(inst), known: await this.known(taskId, inst) },
    };
  }

  /**
   * Runs a run's program once more without the instrument (the plain lab image). If it still
   * reports the same numbers, it wrote them itself, and the instrument proved nothing: the
   * reason is returned. Null when the run needs its instrument, as it should.
   */
  async computesWithout(taskId: string, code: string, summary: unknown): Promise<string | null> {
    const sandbox = this.deps.sandbox;
    if (!sandbox) return null;
    const exec = await sandbox.execute({
      taskId,
      kind: 'capability-test',
      label: 'instrument: the same program without it',
      code,
      limits: { timeoutMs: 120_000, memoryMb: 1024, cpus: 1, pids: 64, tmpMb: 256 },
    });
    await exec.result.cleanup();
    if (exec.result.status !== 'succeeded') return null;
    const numbers = (s: unknown) =>
      Object.entries((s ?? {}) as Record<string, unknown>).filter(
        (e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]),
      );
    const without = new Map(numbers(exec.summary));
    const same = numbers(summary).filter(([k, v]) => {
      const w = without.get(k);
      return w !== undefined && Math.abs(w - v) <= 1e-9 * Math.max(1, Math.abs(v));
    });
    return same.length > 0
      ? `The program reports ${same
          .slice(0, 4)
          .map(([k]) => k)
          .join(
            ', ',
          )} without the instrument too, so it wrote them itself and the instrument proved nothing: take every number from what the instrument computes.`
      : null;
  }

  /**
   * Numbers known before this run, which a check may compare against without copying: the
   * targets and bounds the person set in the missions of the task's chat, the numbers in their
   * goals, and the references the instrument's calibration hit.
   */
  private async known(taskId: string, inst: Instrument): Promise<number[]> {
    const { rows } = await this.deps.pool.query<{ goal: string; criteria: unknown }>(
      `SELECT m.goal, m.criteria FROM missions m JOIN chat_runs r ON r.chat_id = m.chat_id
        WHERE r.task_id = $1`,
      [taskId],
    );
    const out = new Set<number>();
    for (const m of rows) {
      for (const t of m.goal.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g) ?? []) out.add(Number(t));
      for (const c of Array.isArray(m.criteria) ? (m.criteria as Record<string, unknown>[]) : [])
        for (const k of ['target', 'min', 'max']) if (typeof c[k] === 'number') out.add(c[k]);
    }
    for (const c of inst.calibration)
      for (const k of c.keys) if (typeof k.reference === 'number') out.add(k.reference);
    return [...out].filter((n) => Number.isFinite(n)).slice(0, 200);
  }

  /** The person takes an instrument back: it runs again only after a new calibration. */
  async withdraw(ownerId: string | null, id: string): Promise<boolean> {
    const { rowCount } = await this.deps.pool.query(
      `UPDATE instruments SET status = 'failed', note = 'Withdrawn by the person: calibrate it again to use it.',
         updated_at = now() WHERE owner_key = $1 AND id = $2 AND status <> 'failed'`,
      [ownerId ?? '', id],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Drops the images nobody used for a while; their records stay, to be rebuilt on use. */
  async forget(days = FORGET_AFTER_DAYS): Promise<string[]> {
    const { rows } = await this.deps.pool.query<{ image: string; id: string; packages: string[] }>(
      `SELECT image, min(id) AS id, (array_agg(to_json(packages)))[1] AS packages
         FROM instruments WHERE image <> ''
        GROUP BY image HAVING max(last_used) < now() - make_interval(days => $1)`,
      [days],
    );
    const dropped: string[] = [];
    for (const r of rows) {
      if (!rebuildable(r)) continue;
      const out = await this.docker(['image', 'rm', r.image]);
      if (out.code === 0) dropped.push(r.image);
    }
    return dropped;
  }
}
