/**
 * npm run eval:forge [results file] [minutes per job]: are the specialists Reality forges for a
 * job better than one bot that does everything? The hard jobs (tight goals across rockets,
 * mechanics, optics, photonics, quantum, chemistry, materials and electronics), each done twice
 * through a real mission:
 *   solo   one fresh general bot, as before;
 *   forge  the lead, which splits the job into as many parts as it has and hires a specialist
 *          forged for each (full auto: nobody clicks Hire).
 * Counted by code: whether the mission verified, tasks, how many specialists the lead hired and
 * for which fields, minutes and model use (thousands of tokens unless prices are set).
 * Own scratch database (reality_forgeab). Needs Docker, Postgres, the sandbox, computer and board
 * images and a model key.
 */
process.env.TEST_DATABASE_URL ??= 'postgres://reality:reality@localhost:5432/reality_forgeab';
const { loadConfig, modelConfig } = await import('../src/config.ts');
const { buildApp } = await import('../src/app.ts');
const { createRuntime } = await import('../src/runtime.ts');
const { resetTestDatabase, TEST_DATABASE_URL } = await import('../test/db.ts');
const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const { HARD_JOBS } = await import('./hard-jobs.ts');

const config = loadConfig(process.env);
if (!modelConfig(config)) {
  console.log('\n  No model configured: put a model key into .env first (npm run check:model).\n');
  process.exit(2);
}
const out = process.argv[2] ?? 'forge-ab-results.json';
const minutes = Number(process.argv[3] ?? 20);
const only = process.argv[4]?.split(',');
const jobs = only ? HARD_JOBS.filter((j) => only.includes(j.id)) : HARD_JOBS;

await resetTestDatabase();
const dir = await mkdtemp(join(tmpdir(), 'reality-forge-ab-'));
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

type Arm = 'solo' | 'forge';
interface Run {
  arm: Arm;
  job: string;
  verified: boolean;
  status: string;
  criteria: string[];
  tasks: number;
  team: number;
  fields: string[];
  minutes: number;
  cost: number;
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

async function run(arm: Arm, job: (typeof HARD_JOBS)[number]): Promise<Run> {
  // Nothing carries over from the job before but what Reality keeps by design.
  await pool.query('DELETE FROM team_memory');
  await pool.query('DELETE FROM check_lessons');
  const spent = await cost();
  const t0 = Date.now();
  const botId =
    arm === 'forge'
      ? leadId
      : (
          await app.inject({
            method: 'POST',
            url: '/api/bots',
            payload: { name: `Solo-${job.id}`, role: 'engineer' },
          })
        ).json<{ id: string }>().id;
  const mission = (
    await app.inject({
      method: 'POST',
      url: '/api/missions',
      payload: {
        goal: job.goal,
        botIds: [botId],
        criteria: job.criteria,
        maxTasks: 12,
        allowInstalls: ['cantera', 'cadquery-ocp-novtk'],
        hours: 1,
      },
    })
  ).json<{ id: string; chatId: string }>();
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
  await new Promise((r) => setTimeout(r, 5000));
  m = (await app.inject({ url: `/api/missions/${mission.id}` })).json();
  const hired = (
    await pool.query<{ field: string | null }>(
      `SELECT b.expertise->>'field' AS field FROM bot_contracts c JOIN bots b ON b.id = c.bot_id
        WHERE c.chat_id = $1`,
      [mission.chatId],
    )
  ).rows;
  const r: Run = {
    arm,
    job: job.id,
    verified: m.verdict === 'verified',
    status: String(m.status),
    criteria: ((m.criteria as { field: string; status: string; actual?: unknown }[]) ?? []).map(
      (c) =>
        `${c.field}: ${c.status}${c.actual !== undefined && c.actual !== null ? ` (${String(c.actual)})` : ''}`,
    ),
    tasks: Number(m.tasksUsed ?? 0),
    team: hired.length,
    fields: hired.map((h) => h.field ?? '(no profile)'),
    minutes: Math.round((Date.now() - t0) / 6000) / 10,
    cost: Math.round(((await cost()) - spent) * 100) / 100,
  };
  console.log(
    `  ${arm.padEnd(5)} ${job.id.padEnd(9)} ${r.verified ? 'verified' : 'NOT verified'} (${r.status}), ${r.tasks} tasks, team ${r.team}, ${r.minutes} min, ${r.cost} usage`,
  );
  for (const f of r.fields) console.log(`        forged: ${f}`);
  console.log(`        ${r.criteria.join('; ')}`);
  return r;
}

const runs: Run[] = [];
for (const job of jobs) {
  for (const arm of ['solo', 'forge'] as const) {
    runs.push(await run(arm, job));
    await writeFile(out, JSON.stringify({ runs }, null, 2));
  }
}

const sum = (arm: Arm) => {
  const x = runs.filter((r) => r.arm === arm);
  return {
    verified: x.filter((r) => r.verified).length,
    criteriaMet: x.reduce((s, r) => s + r.criteria.filter((c) => c.includes(': met')).length, 0),
    criteria: x.reduce((s, r) => s + r.criteria.length, 0),
    team: x.reduce((s, r) => s + r.team, 0),
    minutes: Math.round(x.reduce((s, r) => s + r.minutes, 0)),
    cost: Math.round(x.reduce((s, r) => s + r.cost, 0) * 100) / 100,
  };
};
console.log(`\n== Totals (of ${jobs.length} jobs)`);
for (const arm of ['solo', 'forge'] as const) {
  const s = sum(arm);
  console.log(
    `  ${arm}: ${s.verified} verified, ${s.criteriaMet}/${s.criteria} goals met, ${s.team} specialists, ${s.minutes} min, ${s.cost} usage`,
  );
}
await writeFile(
  out,
  JSON.stringify({ runs, totals: { solo: sum('solo'), forge: sum('forge') } }, null, 2),
);
await app.close();
await runtime.close();
await pool.end();
await rm(dir, { recursive: true, force: true });
process.exit(0);
