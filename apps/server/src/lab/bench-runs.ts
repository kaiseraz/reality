import type pg from 'pg';
import type { ExperimentRun } from './experiment.ts';

/**
 * Bench experiments a bot ran from a chat. They are kept beside the chat because they count like
 * a checked lab task: a mission reads its evidence from them, and a contract can be met by one.
 * Whether a run counts is decided here from what the bench measured, not by the bot.
 */

/** A number may only stand under a criterion whose name does not promise another unit. */
const UNITS = new Set(
  'mm cm m km um nm kg g mg t N kN MN Pa kPa MPa GPa bar J kJ eV W kW MW V mV kV A mA uA Hz kHz MHz GHz K C s ms us ns min h rpm ohm nF uF pF uH mH dB pct deg rad'.split(
    ' ',
  ),
);

export interface BenchRunLine {
  runId: string;
  title: string;
  trusted: boolean;
  passed: number;
  checks: number;
  values: Record<string, number>;
  createdAt: Date;
}

/** Why a run does not count as evidence; empty when it does. */
export function whyNot(s: Record<string, unknown>): string {
  const names = (v: unknown) => (Array.isArray(v) ? v.map(String).join(', ') : '');
  if (!Number(s.checks_passed)) return 'nothing on the bench was checked';
  if (s.checks_failed) return `${Number(s.checks_failed)} of its checks failed`;
  if (s.independent !== true)
    return 'its numbers rest on one program only; a second one of other authors has to agree';
  if (names(s.disagreements)) return `${names(s.disagreements)} disagrees with what is known`;
  if (names(s.off_theory)) return `${names(s.off_theory)} misses the closed form`;
  return '';
}

/**
 * The numbers of a run under the names a mission's criteria use: {field: variant}. The value is
 * always the bench's own; the bot only says which one answers which criterion.
 */
export function reported(
  report: unknown,
  run: ExperimentRun,
  unit: string,
): { values: Record<string, number> } | { error: string } {
  const values: Record<string, number> = {};
  if (report === undefined || report === null) return { values };
  if (typeof report !== 'object' || Array.isArray(report))
    return { error: 'report is {"criterion field": "variant name"}.' };
  const variants = (run.summary.variants ?? []) as { name: string; value: unknown }[];
  for (const [field, name] of Object.entries(report as Record<string, unknown>).slice(0, 20)) {
    const v = variants.find((x) => x.name === name);
    if (typeof v?.value !== 'number')
      return {
        error: `report ${field}: no variant "${String(name)}" with a number. There are: ${variants.map((x) => x.name).join(', ')}.`,
      };
    const says = field.split('_').at(-1) ?? '';
    if (field.includes('_') && UNITS.has(says) && says !== unit)
      return {
        error: `report ${field}: that name says ${says}, but the bench measured in ${unit}.`,
      };
    values[field] = v.value;
  }
  return { values };
}

export class BenchRuns {
  private readonly pool: pg.Pool;
  constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  async add(
    chatId: string,
    botId: string,
    run: ExperimentRun,
    values: Record<string, number>,
  ): Promise<void> {
    const passed = Number(run.summary.checks_passed ?? 0);
    await this.pool.query(
      `INSERT INTO bench_runs (run_id, chat_id, bot_id, title, trusted, passed, checks, reported)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        run.id,
        chatId,
        botId,
        run.title,
        whyNot(run.summary) === '',
        passed,
        passed + Number(run.summary.checks_failed ?? 0),
        JSON.stringify(values),
      ],
    );
  }
}

/** The runs of a chat, oldest first. */
export async function benchRunsOf(pool: pg.Pool, chatId: string): Promise<BenchRunLine[]> {
  const { rows } = await pool.query<{
    run_id: string;
    title: string;
    trusted: boolean;
    passed: number;
    checks: number;
    reported: Record<string, number>;
    created_at: Date;
  }>('SELECT * FROM bench_runs WHERE chat_id = $1 ORDER BY created_at', [chatId]);
  return rows.map((r) => ({
    runId: r.run_id,
    title: r.title,
    trusted: r.trusted,
    passed: r.passed,
    checks: r.checks,
    values: r.reported,
    createdAt: r.created_at,
  }));
}
