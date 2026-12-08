/**
 * npm run eval:lessons [results file] [minutes per job]: do the lessons from Reality's checks
 * make bots better? The same jobs across the fields Reality checks (rockets, mechanical assembly,
 * optics, photonics, quantum circuits, chemistry, materials, electronics), done by fresh bots
 * through real missions, three times:
 *   A  without lessons: what the checks find is recorded, then taken out again before the next
 *      board, so no board of this round reads a lesson;
 *   B  with the lessons round A left (the same ones before every board);
 *   C  without lessons again: the same as A, to show how much two rounds differ by chance.
 * Team memory is cleared before every board, so lessons are the only thing that carries over.
 * Counted by code: whether the mission verified, how many tasks it took, how many findings the
 * checks made (each one a mistake a lesson would have named), minutes and model use (in Reality's unit: thousands of tokens, unless prices are set).
 * Own scratch database (reality_lessonsab). Needs Docker, Postgres, the sandbox, computer and board images and a model key.
 */
process.env.TEST_DATABASE_URL ??= 'postgres://reality:reality@localhost:5432/reality_lessonsab';
const { loadConfig, modelConfig } = await import('../src/config.ts');
const { buildApp } = await import('../src/app.ts');
const { createRuntime } = await import('../src/runtime.ts');
const { resetTestDatabase, TEST_DATABASE_URL } = await import('../test/db.ts');
const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const { HARD_JOBS } = await import('./hard-jobs.ts');

/** One job per field Reality checks independently, each judged by code against its results. */
const BOARDS: { id: string; goal: string; criteria: Record<string, unknown>[] }[] = [
  {
    id: 'rocket',
    goal: 'Design a two-stage rocket on methane and liquid oxygen that puts 5 tonnes into a 400 km orbit from 28.5 degrees latitude. Size the engine first, use its Isp for the staging, then fly it and make sure it reaches the orbit with propellant to spare.',
    criteria: [
      { field: 'orbit_reached', equals: 'true' },
      { field: 'propellant_margin_kg', min: 0 },
    ],
  },
  {
    id: 'assembly',
    goal: 'Design a pillow-block bearing assembly: a steel base plate (120 x 60 x 12 mm) with four 9 mm mounting holes, an aluminium housing on it with a 28 mm bore along x, a 20 mm steel shaft 140 mm long, two bearings (20 mm bore, 28 mm outside, 12 mm wide) pressed into the bore, and four M8 bolts in the plate holes. Nothing may intersect and the total mass must stay under 3 kg.',
    criteria: [
      { field: 'interference_count', max: 0 },
      { field: 'total_mass_kg', max: 3 },
    ],
  },
  {
    id: 'mirror',
    goal: 'Design a dielectric mirror for a 1064 nm Nd:YAG laser from TiO2 and SiO2 quarter-wave layers on glass: at least 99.5 % reflectance at 1064 nm, with as few layers as that allows.',
    criteria: [
      { field: 'peak_reflectance', min: 0.995 },
      { field: 'peak_wavelength_nm', min: 1054, max: 1074 },
    ],
  },
  {
    id: 'ring',
    goal: 'Design a silicon-on-insulator ring resonator filter for 1550 nm with a free spectral range of 10 nm (plus or minus 1 nm) and a loaded Q above 10000.',
    criteria: [
      { field: 'fsr_nm', min: 9, max: 11 },
      { field: 'q_loaded', min: 10000 },
    ],
  },
  {
    id: 'ghz',
    goal: 'Build a three-qubit quantum circuit that prepares the GHZ state (|000> + |111>)/sqrt(2) and confirm by simulation that the qubits are entangled and the measurement splits evenly between the two states.',
    criteria: [
      { field: 'entangled', equals: 'true' },
      { field: 'entropy_bits', min: 0.95, max: 1.05 },
    ],
  },
  {
    id: 'molecule',
    goal: 'Propose an orally available small molecule, as SMILES, with a molar mass between 250 and 400 g/mol, logP between 1 and 3 and a TPSA under 90 square angstrom, and confirm those properties by calculation.',
    criteria: [
      { field: 'mol_weight', min: 250, max: 400 },
      { field: 'logp', min: 1, max: 3 },
      { field: 'tpsa', max: 90 },
    ],
  },
  {
    id: 'crystal',
    goal: 'Compute the lattice constant, bulk modulus and cohesive energy of fcc copper from an interatomic potential, and check that the lattice constant is within 2 % of the measured value.',
    criteria: [{ field: 'deviation_percent', max: 2 }],
  },
  {
    id: 'charger',
    goal: 'Design a 40 x 30 mm two-layer single-cell Li-ion charger board with an MCP73831 (SOT23-5) charging at 500 mA from a 2-pin 5 V header, a status LED, the input and battery capacitors the datasheet asks for and a 2-pin JST PH battery connector. Route everything with no design-rule violations.',
    criteria: [
      { field: 'design_ok', equals: 'true' },
      { field: 'drc_violations', max: 0 },
    ],
  },
];

if (process.argv[4] === 'hard') BOARDS.splice(0, BOARDS.length, ...HARD_JOBS);

const config = loadConfig(process.env);
if (!modelConfig(config)) {
  console.log('\n  No model configured: put a model key into .env first (npm run check:model).\n');
  process.exit(2);
}
const out = process.argv[2] ?? 'lessons-ab-results.json';
const minutes = Number(process.argv[3] ?? 20);

await resetTestDatabase();
const dir = await mkdtemp(join(tmpdir(), 'reality-lessons-ab-'));
const cfg = loadConfig({
  ...process.env,
  AUTH: 'off',
  DATABASE_URL: TEST_DATABASE_URL,
  ARTIFACT_DIR: dir,
  CAPABILITY_DIR: dir,
});
const runtime = await createRuntime(cfg);
const app = buildApp(cfg, runtime);
runtime.chats.engine.start();
runtime.projects.start();
const pool = new (await import('pg')).default.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });

interface Lesson {
  owner_key: string;
  domain: string;
  key: string;
  text: string;
  count: number;
}
interface Run {
  round: 'A' | 'B' | 'C';
  board: string;
  verified: boolean;
  status: string;
  tasks: number;
  findings: number;
  found: string[];
  minutes: number;
  cost: number;
  lessonsShown: number;
}

const lessons = async (): Promise<Lesson[]> =>
  (
    await pool.query<Lesson>(
      'SELECT owner_key, domain, key, text, count FROM check_lessons ORDER BY count DESC',
    )
  ).rows;
const cost = async () =>
  Number(
    (await pool.query<{ c: string }>('SELECT COALESCE(SUM(cost), 0) c FROM model_usage')).rows[0]
      ?.c ?? 0,
  );
async function setLessons(rows: Lesson[]) {
  await pool.query('DELETE FROM check_lessons');
  for (const l of rows)
    await pool.query(
      'INSERT INTO check_lessons (owner_key, domain, key, text, count) VALUES ($1, $2, $3, $4, $5)',
      [l.owner_key, l.domain, l.key, l.text, l.count],
    );
}

/** What round A taught, merged board by board (a mistake on two boards counts twice). */
const learned = new Map<string, Lesson>();
const runs: Run[] = [];

async function board(round: Run['round'], b: (typeof BOARDS)[number]): Promise<Run> {
  // Only the lessons carry over: no team memory, a fresh bot, and the lessons this round allows.
  await pool.query('DELETE FROM team_memory');
  await setLessons(round === 'B' ? [...learned.values()] : []);
  const shown = round === 'B' ? Math.min(8, learned.size) : 0;
  const before = (await lessons()).reduce((s, l) => s + l.count, 0);
  const spent = await cost();
  const t0 = Date.now();
  const bot = (
    await app.inject({
      method: 'POST',
      url: '/api/bots',
      payload: { name: `Designer-${round}-${b.id}`, role: 'engineer' },
    })
  ).json<{ id: string }>();
  const mission = (
    await app.inject({
      method: 'POST',
      url: '/api/missions',
      payload: {
        goal: b.goal,
        botIds: [bot.id],
        criteria: b.criteria,
        maxTasks: 8,
        allowInstalls: ['cantera', 'cadquery-ocp-novtk'],
        hours: 1,
      },
    })
  ).json<{ id: string }>();
  const until = Date.now() + minutes * 60_000;
  let m: Record<string, unknown> = {};
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 5000));
    m = (await app.inject({ url: `/api/missions/${mission.id}` })).json();
    if (m.status !== 'running') break;
  }
  if (m.status === 'running')
    await app
      .inject({ method: 'POST', url: `/api/missions/${mission.id}/stop` })
      .catch(() => undefined);
  // Findings are recorded as each task ends; give the last one a moment.
  await new Promise((r) => setTimeout(r, 5000));
  const after = await lessons();
  const findings = after.reduce((s, l) => s + l.count, 0) - before;
  if (round === 'A')
    for (const l of after) {
      const k = `${l.domain}|${l.key}`;
      const had = learned.get(k);
      learned.set(k, had ? { ...l, count: had.count + l.count } : l);
    }
  const run: Run = {
    round,
    board: b.id,
    verified: m.verdict === 'verified',
    status: String(m.status),
    tasks: Number(m.tasksUsed ?? 0),
    findings,
    found: after.map((l) => `${l.count}x ${l.text}`),
    minutes: Math.round((Date.now() - t0) / 6000) / 10,
    cost: Math.round(((await cost()) - spent) * 100) / 100,
    lessonsShown: shown,
  };
  console.log(
    `  ${round} ${b.id.padEnd(9)} ${run.verified ? 'verified' : 'NOT verified'}, ${run.tasks} tasks, ${run.findings} findings, ${run.minutes} min, ${run.cost} usage${shown ? `, ${shown} lessons shown` : ''}`,
  );
  return run;
}

for (const round of ['A', 'B', 'C'] as const) {
  console.log(
    `\n== Round ${round}${round === 'B' ? ` (${learned.size} lessons from round A)` : ' (no lessons)'}`,
  );
  if (round === 'B')
    for (const l of [...learned.values()].sort((a, b) => b.count - a.count).slice(0, 8))
      console.log(`     ${l.count}x ${l.text}`);
  for (const b of BOARDS) {
    runs.push(await board(round, b));
    await writeFile(out, JSON.stringify({ runs, learned: [...learned.values()] }, null, 2));
  }
}

const sum = (r: Run['round']) => {
  const x = runs.filter((y) => y.round === r);
  return {
    verified: x.filter((y) => y.verified).length,
    tasks: x.reduce((s, y) => s + y.tasks, 0),
    findings: x.reduce((s, y) => s + y.findings, 0),
    minutes: Math.round(x.reduce((s, y) => s + y.minutes, 0)),
    cost: Math.round(x.reduce((s, y) => s + y.cost, 0) * 100) / 100,
  };
};
console.log('\n== Totals (of ' + BOARDS.length + ' boards)');
for (const r of ['A', 'B', 'C'] as const) {
  const s = sum(r);
  console.log(
    `  ${r}: ${s.verified} verified, ${s.tasks} tasks, ${s.findings} findings, ${s.minutes} min, ${s.cost} usage`,
  );
}
await writeFile(
  out,
  JSON.stringify(
    { runs, learned: [...learned.values()], totals: { A: sum('A'), B: sum('B'), C: sum('C') } },
    null,
    2,
  ),
);
await app.close();
await runtime.close();
await pool.end();
await rm(dir, { recursive: true, force: true });
process.exit(0);
