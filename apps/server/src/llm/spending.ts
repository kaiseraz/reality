import type pg from 'pg';

/** Tokens and dollars of a group of model calls. */
export interface Spent {
  usd: number;
  calls: number;
  /** All tokens sent, those from the cache included. */
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  /** Calls whose cost is not known: made before costs were kept, or a model without a price. */
  unpriced: number;
}

export interface ProjectSpending extends Spent {
  /** chat: a conversation and everything done for it; the others were started without one. */
  kind: 'chat' | 'project' | 'task' | 'other';
  id: string | null;
  /** Null when it was deleted since; what it cost stays. */
  title: string | null;
  folder: string | null;
  owner: string | null;
  firstAt: string;
  lastAt: string;
  bots: ({ name: string | null } & Spent)[];
  models: ({ model: string } & Spent)[];
}

export interface Spending {
  total: Spent;
  projects: ProjectSpending[];
  /** Per account; null is work without one. */
  users: ({ email: string | null; projects: number } & Spent)[];
  /** Models that were used and have no price here. */
  unknownModels: string[];
}

export interface CallRow extends Omit<Spent, 'usd' | 'calls' | 'unpriced'> {
  at: string;
  project: string | null;
  owner: string | null;
  bot: string | null;
  model: string;
  cacheWriteTokens: number;
  usd: number | null;
}

/** Each call with the piece of work it was for: a task's calls belong to the chat it ran for. */
const CALLS = `
  SELECT u.*,
         COALESCE(u.chat_id, r.chat_id) AS chat,
         COALESCE(u.bot_id, r.bot_id, t.bot_id) AS bot,
         p.project_id AS project,
         CASE WHEN COALESCE(u.chat_id, r.chat_id) IS NOT NULL THEN 'chat'
              WHEN p.project_id IS NOT NULL THEN 'project'
              WHEN u.task_id IS NOT NULL THEN 'task' ELSE 'other' END AS kind,
         COALESCE(u.chat_id, r.chat_id, p.project_id, u.task_id) AS work,
         COALESCE(c.title, pr.goal, t.request) AS title,
         c.host_folder AS folder,
         o.email AS owner,
         b.name AS bot_name
    FROM model_usage u
    LEFT JOIN LATERAL
      (SELECT chat_id, bot_id FROM chat_runs WHERE task_id = u.task_id LIMIT 1) r ON true
    LEFT JOIN chats c ON c.id = COALESCE(u.chat_id, r.chat_id)
    LEFT JOIN tasks t ON t.id = u.task_id
    LEFT JOIN project_tasks p ON p.task_id = u.task_id
    LEFT JOIN projects pr ON pr.id = p.project_id
    LEFT JOIN bots b ON b.id = COALESCE(u.bot_id, r.bot_id, t.bot_id)
    LEFT JOIN users o ON o.id = COALESCE(c.owner_id, pr.owner_id, t.owner_id)
   WHERE u.created_at >= $1 AND u.created_at < $2`;

const SUMS = `
  COALESCE(SUM(usd), 0) AS usd, COUNT(*) AS calls, COUNT(*) FILTER (WHERE usd IS NULL) AS unpriced,
  COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(cached_tokens), 0) AS cached,
  COALESCE(SUM(output_tokens), 0) AS output`;

interface SumRow {
  usd: string;
  calls: string;
  unpriced: string;
  input: string;
  cached: string;
  output: string;
}

const spent = (r: SumRow): Spent => ({
  usd: Number(r.usd),
  calls: Number(r.calls),
  inputTokens: Number(r.input),
  cachedTokens: Number(r.cached),
  outputTokens: Number(r.output),
  unpriced: Number(r.unpriced),
});

const NEVER = '9999-01-01T00:00:00Z';

/** What everything on this server cost, by project, bot, model and account. */
export async function spending(
  pool: pg.Pool,
  range: { from?: string | undefined; to?: string | undefined } = {},
): Promise<Spending> {
  const args = [range.from ?? '1970-01-01T00:00:00Z', range.to ?? NEVER];
  const rows = async <T extends pg.QueryResultRow>(sql: string) =>
    (await pool.query<T>(`WITH calls AS (${CALLS}) ${sql}`, args)).rows;
  const [work, bots, models, users, totals, unknown] = await Promise.all([
    rows<
      SumRow & {
        kind: ProjectSpending['kind'];
        work: string | null;
        title: string | null;
        folder: string | null;
        owner: string | null;
        first: Date;
        last: Date;
      }
    >(`SELECT kind, work, MAX(title) AS title, MAX(folder) AS folder, MAX(owner) AS owner,
              MIN(created_at) AS first, MAX(created_at) AS last, ${SUMS}
         FROM calls GROUP BY kind, work ORDER BY usd DESC, last DESC`),
    rows<SumRow & { kind: string; work: string | null; name: string | null }>(
      `SELECT kind, work, MAX(bot_name) AS name, ${SUMS}
         FROM calls GROUP BY kind, work, bot ORDER BY usd DESC, calls DESC`,
    ),
    rows<SumRow & { kind: string; work: string | null; model: string }>(
      `SELECT kind, work, model, ${SUMS}
         FROM calls GROUP BY kind, work, model ORDER BY usd DESC, calls DESC`,
    ),
    rows<SumRow & { owner: string | null; projects: string }>(
      `SELECT owner, COUNT(DISTINCT work) AS projects, ${SUMS}
         FROM calls GROUP BY owner ORDER BY usd DESC`,
    ),
    rows<SumRow>(`SELECT ${SUMS} FROM calls`),
    // Calls from before costs were kept have no split of their tokens; those are no missing price.
    rows<{ model: string }>(
      `SELECT DISTINCT model FROM calls WHERE usd IS NULL AND cached_tokens IS NOT NULL ORDER BY 1`,
    ),
  ]);
  const same = (a: { kind: string; work: string | null }) => (b: typeof a) =>
    a.kind === b.kind && a.work === b.work;
  return {
    total: spent(
      totals[0] ?? { usd: '0', calls: '0', unpriced: '0', input: '0', cached: '0', output: '0' },
    ),
    projects: work.map((w) => ({
      kind: w.kind,
      id: w.work,
      title: w.title,
      folder: w.folder,
      owner: w.owner,
      firstAt: w.first.toISOString(),
      lastAt: w.last.toISOString(),
      ...spent(w),
      bots: bots.filter(same(w)).map((b) => ({ name: b.name, ...spent(b) })),
      models: models.filter(same(w)).map((m) => ({ model: m.model, ...spent(m) })),
    })),
    users: users.map((u) => ({ email: u.owner, projects: Number(u.projects), ...spent(u) })),
    unknownModels: unknown.map((u) => u.model),
  };
}

/** Every call by itself, oldest first: to check against the provider's bill. */
export async function calls(
  pool: pg.Pool,
  range: { from?: string | undefined; to?: string | undefined } = {},
): Promise<CallRow[]> {
  const { rows } = await pool.query<{
    created_at: Date;
    title: string | null;
    owner: string | null;
    bot_name: string | null;
    model: string;
    input_tokens: number;
    cached_tokens: number | null;
    cache_write_tokens: number | null;
    output_tokens: number;
    usd: string | null;
  }>(`WITH calls AS (${CALLS}) SELECT * FROM calls ORDER BY id`, [
    range.from ?? '1970-01-01T00:00:00Z',
    range.to ?? NEVER,
  ]);
  return rows.map((r) => ({
    at: r.created_at.toISOString(),
    project: r.title,
    owner: r.owner,
    bot: r.bot_name,
    model: r.model,
    inputTokens: r.input_tokens,
    cachedTokens: r.cached_tokens ?? 0,
    cacheWriteTokens: r.cache_write_tokens ?? 0,
    outputTokens: r.output_tokens,
    usd: r.usd === null ? null : Number(r.usd),
  }));
}
