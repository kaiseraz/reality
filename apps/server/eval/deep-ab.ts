/**
 * npm run eval:deep [results file] [minutes per run] [runs per job and arm] [jobIds comma]:
 * do specialists forged for a job beat one bot that does everything when the job has parts that
 * hang on each other? The deep jobs (a launcher from engine to tanks, a charger board with its
 * enclosure, a laser cavity's ring and mirror, a drug candidate under six limits, a five-qubit W
 * state on a gate budget), each run through a real mission by three arms:
 *   solo    one fresh general bot;
 *   team    the lead always has a specialist forged for each part (staffing: team);
 *   decide  the lead judges the job: does it itself or has specialists forged (staffing: decide).
 * Scored by code, 0 to 100 per run: 60 for the share of criteria met, 25 for the quality of the
 * design when all are met (lighter, higher yield, fewer gates...), 15 when the numbers of its parts
 * agree with each other. Also counted: tasks, specialists and their fields, minutes, model use.
 * Own scratch database (reality_deepab). Needs Docker, Postgres, the sandbox, computer and board
 * images and a model key.
 */
process.env.TEST_DATABASE_URL ??= 'postgres://reality:reality@localhost:5432/reality_deepab';
const { loadConfig, modelConfig } = await import('../src/config.ts');
const { buildApp } = await import('../src/app.ts');
const { createRuntime } = await import('../src/runtime.ts');
const { resetTestDatabase, TEST_DATABASE_URL } = await import('../test/db.ts');
const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const { DEEP_JOBS } = await import('./deep-jobs.ts');
type DeepJob = (typeof DEEP_JOBS)[number];

const config = loadConfig(process.env);
if (!modelConfig(config)) {
  console.log('\n  No model configured: put a model key into .env first (npm run check:model).\n');
  process.exit(2);
}
// --resume keeps the runs already in the results file and does the rest; --redo=a,b runs those jobs again.
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const resume = process.argv.includes('--resume');
const redo =
  process.argv
    .find((a) => a.startsWith('--redo='))
    ?.slice(7)
    .split(',') ?? [];
const out = args[0] ?? 'deep-ab-results.json';
const minutes = Number(args[1] ?? 40);
const reps = Number(args[2] ?? 3);
const only = args[3]?.split(',');
/** Once every criterion is met, the run gets this long to improve the design, then it ends. */
const GRACE_MS = 5 * 60_000;
const jobs = only ? DEEP_JOBS.filter((j) => only.includes(j.id)) : DEEP_JOBS;
const ARMS = ['solo', 'team', 'decide'] as const;
type Arm = (typeof ARMS)[number];
// --arms=solo,decide runs only those arms.
const armsWanted = process.argv
  .find((a) => a.startsWith('--arms='))
  ?.slice(7)
  .split(',');
const arms = ARMS.filter((a) => !armsWanted || armsWanted.includes(a));

await resetTestDatabase();
const dir = await mkdtemp(join(tmpdir(), 'reality-deep-ab-'));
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

interface Run {
  arm: Arm;
  job: string;
  rep: number;
  score: number;
  met: number;
  criteria: number;
  quality: number;
  consistent: boolean | null;
  verified: boolean;
  status: string;
  missed: string[];
  tasks: number;
  team: number;
  fields: string[];
  minutes: number;
  cost: number;
  /** Instruments the person has after the run (id and status): fetched and calibrated by bots. */
  instruments?: string[];
}

const cost = async () =>
  Number(
    (await pool.query<{ c: string }>('SELECT COALESCE(SUM(cost), 0) c FROM model_usage')).rows[0]
      ?.c ?? 0,
  );
const lead = (await app.inject({ url: '/api/bots' }))
  .json<{ id: string; isMain: boolean }[]>()
  .find((b) => b.isMain);
if (!lead) throw new Error('no lead');
const leadId = lead.id;

/** The latest checked value of every field, as the criteria read them. */
async function values(chatId: string): Promise<Record<string, unknown>> {
  const v: Record<string, unknown> = {};
  for (const e of (await runtime.missions.evidence(chatId)).evidence) Object.assign(v, e.values);
  return v;
}

/** A timestamped progress line, so slow phases between runs show up in the log. */
const say = (what: string) =>
  console.log(`    [${new Date().toISOString().slice(11, 19)}] ${what}`);

async function run(arm: Arm, job: DeepJob, rep: number): Promise<Run> {
  say(`${arm} ${job.id} #${rep}: start`);
  // Nothing carries over from the run before but what Reality keeps by design.
  await pool.query('DELETE FROM team_memory');
  await pool.query('DELETE FROM check_lessons');
  const spent = await cost();
  const t0 = Date.now();
  const botId =
    arm === 'solo'
      ? (
          await app.inject({
            method: 'POST',
            url: '/api/bots',
            payload: { name: `Solo-${job.id}-${rep}`, role: 'engineer' },
          })
        ).json<{ id: string }>().id
      : leadId;
  const mission = (
    await app.inject({
      method: 'POST',
      url: '/api/missions',
      payload: {
        goal: job.goal,
        botIds: [botId],
        criteria: job.criteria,
        maxTasks: 20,
        allowInstalls: ['cantera', 'cadquery-ocp-novtk', 'rdkit'],
        hours: 1,
        ...(arm === 'solo' ? {} : { staffing: arm }),
      },
    })
  ).json<{ id: string; chatId: string }>();
  if (!mission.id) throw new Error(`mission not created: ${JSON.stringify(mission)}`);
  say(`mission ${mission.id.slice(0, 8)} created`);
  const until = Date.now() + minutes * 60_000;
  let m: Record<string, unknown> = {};
  let allMetAt = 0;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 5000));
    m = (await app.inject({ url: `/api/missions/${mission.id}` })).json();
    if (m.status !== 'running') break;
    // A bot that has met every goal and does not close the mission should not idle away the
    // budget: it gets a while to make the design better, then the run ends.
    const now = (m.criteria as { status: string }[] | undefined) ?? [];
    if (now.length && now.every((c) => c.status === 'met')) {
      allMetAt ||= Date.now();
      if (Date.now() - allMetAt > GRACE_MS) break;
    } else allMetAt = 0;
  }
  say(`watch ended: ${String(m.status)}${allMetAt ? ', all goals met' : ''}`);
  if (m.status === 'running')
    await app
      .inject({ method: 'POST', url: `/api/missions/${mission.id}/stop` })
      .catch(() => undefined);
  await new Promise((r) => setTimeout(r, 5000));
  m = (await app.inject({ url: `/api/missions/${mission.id}` })).json();
  say('stopped');
  const hired = (
    await pool.query<{ field: string | null }>(
      `SELECT b.expertise->>'field' AS field FROM bot_contracts c JOIN bots b ON b.id = c.bot_id
        WHERE c.chat_id = $1`,
      [mission.chatId],
    )
  ).rows;
  const crit = (m.criteria as { field: string; status: string; actual?: unknown }[]) ?? [];
  const met = crit.filter((c) => c.status === 'met').length;
  const v = await values(mission.chatId);
  const allMet = crit.length > 0 && met === crit.length;
  const quality = allMet ? job.quality(v) : 0;
  const consistent = job.consistent(v);
  const score =
    Math.round(
      (60 * (crit.length ? met / crit.length : 0) + 25 * quality + (consistent ? 15 : 0)) * 10,
    ) / 10;
  say('results read');
  const r: Run = {
    arm,
    job: job.id,
    rep,
    score,
    met,
    criteria: crit.length,
    quality: Math.round(quality * 100) / 100,
    consistent,
    verified: m.verdict === 'verified',
    status: String(m.status),
    missed: crit
      .filter((c) => c.status !== 'met')
      .map((c) => `${c.field}: ${c.status}${c.actual != null ? ` (${String(c.actual)})` : ''}`),
    tasks: Number(m.tasksUsed ?? 0),
    team: hired.length,
    fields: hired.map((h) => h.field ?? '(no profile)'),
    minutes: Math.round((Date.now() - t0) / 6000) / 10,
    cost: Math.round(((await cost()) - spent) * 100) / 100,
    instruments: (
      await pool.query<{ id: string; status: string; runs: number; probes: number }>(
        'SELECT id, status, runs, probes FROM instruments ORDER BY id',
      )
    ).rows.map((i) => `${i.id}:${i.status}:${i.runs} runs:${i.probes} probes`),
  };
  console.log(
    `  ${arm.padEnd(6)} ${job.id.padEnd(12)} #${rep} score ${r.score} (${met}/${crit.length} met, quality ${r.quality}, consistent ${String(consistent)}) ${r.status}, ${r.tasks} tasks, team ${r.team}, ${r.minutes} min, ${r.cost} usage`,
  );
  for (const f of r.fields) console.log(`        forged: ${f}`);
  if (r.instruments?.length) console.log(`        instruments: ${r.instruments.join(', ')}`);
  if (r.missed.length) console.log(`        missed: ${r.missed.join('; ')}`);
  return r;
}

const kept: Run[] = resume
  ? ((JSON.parse(await readFile(out, 'utf8').catch(() => '{}')) as { runs?: Run[] }).runs ?? [])
  : [];
const runs: Run[] = kept.filter((r) => !redo.includes(r.job));
if (resume) console.log(`  resuming: ${runs.length} runs kept`);
const totals = () =>
  Object.fromEntries(
    ARMS.map((arm) => {
      const x = runs.filter((r) => r.arm === arm);
      const n = x.length || 1;
      return [
        arm,
        {
          runs: x.length,
          meanScore: Math.round((x.reduce((s, r) => s + r.score, 0) / n) * 10) / 10,
          allMet: x.filter((r) => r.met === r.criteria && r.criteria > 0).length,
          consistent: x.filter((r) => r.consistent).length,
          specialists: x.reduce((s, r) => s + r.team, 0),
          minutes: Math.round(x.reduce((s, r) => s + r.minutes, 0)),
          cost: Math.round(x.reduce((s, r) => s + r.cost, 0) * 100) / 100,
        },
      ];
    }),
  );
// Round by round, so an early stop still compares the arms on the same jobs.
for (let rep = 1; rep <= reps; rep++) {
  for (const job of jobs) {
    for (const arm of arms) {
      if (runs.some((r) => r.arm === arm && r.job === job.id && r.rep === rep)) continue;
      runs.push(await run(arm, job, rep));
      await writeFile(out, JSON.stringify({ runs, totals: totals() }, null, 2));
    }
  }
}

console.log(`\n== Totals (${jobs.length} jobs x ${reps} runs)`);
for (const [arm, s] of Object.entries(totals()))
  console.log(
    `  ${arm}: mean score ${s.meanScore}, all goals met ${s.allMet}/${s.runs}, consistent ${s.consistent}/${s.runs}, ${s.specialists} specialists, ${s.minutes} min, ${s.cost} usage`,
  );
await writeFile(out, JSON.stringify({ runs, totals: totals() }, null, 2));
await app.close();
await runtime.close();
await pool.end();
await rm(dir, { recursive: true, force: true });
process.exit(0);
