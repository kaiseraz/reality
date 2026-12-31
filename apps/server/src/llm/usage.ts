import { AsyncLocalStorage } from 'node:async_hooks';
import type pg from 'pg';
import { dollarsOf } from './prices.ts';

/**
 * What model use costs, call by call. Every model call (a bot's turn, the planner, research
 * answers, analysis code) reports its tokens here; the call's scope says which chat, bot and
 * task it was for, so a mission can add up everything done on its behalf and stop at its
 * budget. Costs are in the configured unit (credits, €), or in thousands of tokens.
 */

export interface Usage {
  /** Tokens sent at the full price (including what was written to the cache). */
  inputTokens: number;
  outputTokens: number;
  /** Tokens sent that the provider had cached: the repeated start of a prompt, at a fraction of the price. */
  cachedTokens?: number | undefined;
  /** Of inputTokens, those written to the provider's cache (Claude charges a little more). */
  cacheWriteTokens?: number | undefined;
  /** Of cacheWriteTokens, those kept for an hour instead of five minutes (dearer to write). */
  cacheWriteLongTokens?: number | undefined;
  /** Web searches the provider ran for this call; they are billed one by one. */
  webSearches?: number | undefined;
}

export interface Pricing {
  /** The unit costs are counted in, as people read it: "credits", "€", "k tokens". */
  unit: string;
  /** Cost per million tokens sent to the model. */
  inputPerMillion: number;
  /** Cost per million tokens the model wrote. */
  outputPerMillion: number;
  /** Cost per million tokens read from the provider's cache (a tenth of input, unless set). */
  cachedPerMillion: number;
}

/** Prices from the configuration; without them, a call costs its tokens in thousands. */
export function pricingOf(cfg: {
  MODEL_PRICE_INPUT?: number | undefined;
  MODEL_PRICE_OUTPUT?: number | undefined;
  MODEL_PRICE_UNIT?: string | undefined;
  MODEL_PRICE_CACHED?: number | undefined;
}): Pricing {
  if (cfg.MODEL_PRICE_INPUT === undefined && cfg.MODEL_PRICE_OUTPUT === undefined) {
    return {
      unit: 'k tokens',
      inputPerMillion: 1000,
      outputPerMillion: 1000,
      cachedPerMillion: 100,
    };
  }
  return {
    unit: cfg.MODEL_PRICE_UNIT ?? 'credits',
    inputPerMillion: cfg.MODEL_PRICE_INPUT ?? 0,
    outputPerMillion: cfg.MODEL_PRICE_OUTPUT ?? 0,
    cachedPerMillion: cfg.MODEL_PRICE_CACHED ?? (cfg.MODEL_PRICE_INPUT ?? 0) / 10,
  };
}

export const costOf = (p: Pricing, u: Usage) =>
  (u.inputTokens * p.inputPerMillion +
    (u.cachedTokens ?? 0) * p.cachedPerMillion +
    u.outputTokens * p.outputPerMillion) /
  1_000_000;

/** Who a model call is for. */
export interface UsageScope {
  chatId?: string;
  botId?: string;
  taskId?: string;
}

const scope = new AsyncLocalStorage<UsageScope>();

/** Runs fn with model calls inside it counted for this chat, bot or task. */
export function withUsageScope<T>(s: UsageScope, fn: () => Promise<T>): Promise<T> {
  return scope.run({ ...scope.getStore(), ...s }, fn);
}

export const currentUsageScope = (): UsageScope => scope.getStore() ?? {};

/** The model calls of each chat and task, with what they cost. */
export class UsageLedger {
  constructor(
    readonly pool: pg.Pool,
    readonly pricing: Pricing,
    private readonly log?: { error: (obj: unknown, msg?: string) => void },
  ) {}

  /** Records one call in the current scope. Never fails the call it counts. */
  record(model: string, usage: Usage): Promise<void> {
    const s = currentUsageScope();
    const cost = costOf(this.pricing, usage);
    return this.pool
      .query(
        `INSERT INTO model_usage (chat_id, bot_id, task_id, model, input_tokens, output_tokens, cost,
                                  cached_tokens, cache_write_tokens, usd)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          s.chatId ?? null,
          s.botId ?? null,
          s.taskId ?? null,
          model,
          usage.inputTokens + (usage.cachedTokens ?? 0),
          usage.outputTokens,
          cost,
          usage.cachedTokens ?? 0,
          usage.cacheWriteTokens ?? 0,
          dollarsOf(model, usage),
        ],
      )
      .then(
        () => undefined,
        (err: unknown) => this.log?.error({ err }, 'model usage not recorded'),
      );
  }

  /** Everything spent for a chat: its bots' turns and the tasks they started. */
  async spentForChat(chatId: string): Promise<number> {
    const { rows } = await this.pool.query<{ total: string | null }>(
      `SELECT COALESCE(SUM(cost), 0) AS total FROM model_usage
        WHERE chat_id = $1 OR task_id IN (SELECT task_id FROM chat_runs WHERE chat_id = $1)`,
      [chatId],
    );
    return Number(rows[0]?.total ?? 0);
  }

  /**
   * The same in dollars (input_tokens has the cached ones in it). A call of a model without a known price counts at the dearest price
   * there is here, so a limit in dollars holds for it too.
   */
  async dollarsForChat(chatId: string): Promise<number> {
    const { rows } = await this.pool.query<{ total: string | null }>(
      `SELECT SUM(COALESCE(usd, (input_tokens * 5.0 + output_tokens * 20.0) / 1000000)) AS total
         FROM model_usage
        WHERE chat_id = $1 OR task_id IN (SELECT task_id FROM chat_runs WHERE chat_id = $1)`,
      [chatId],
    );
    return Number(rows[0]?.total ?? 0);
  }

  /** What these bots spent in a chat, in dollars, counted as in dollarsForChat. */
  async dollarsOfBots(chatId: string, botIds: string[]): Promise<number> {
    const { rows } = await this.pool.query<{ total: string | null }>(
      `SELECT SUM(COALESCE(u.usd, (u.input_tokens * 5.0 + u.output_tokens * 20.0) / 1000000)) AS total
         FROM model_usage u
         LEFT JOIN chat_runs r ON r.task_id = u.task_id AND r.chat_id = $1
        WHERE (u.chat_id = $1 OR r.chat_id = $1) AND COALESCE(u.bot_id, r.bot_id::text) = ANY($2)`,
      [chatId, botIds],
    );
    return Number(rows[0]?.total ?? 0);
  }

  /** What each bot of a chat spent (tasks count for the bot that started them). */
  async byBot(chatId: string): Promise<{ botId: string | null; cost: number; calls: number }[]> {
    const { rows } = await this.pool.query<{
      bot_id: string | null;
      cost: string;
      calls: string;
    }>(
      `SELECT COALESCE(u.bot_id, r.bot_id) AS bot_id, SUM(u.cost) AS cost, COUNT(*) AS calls
         FROM model_usage u
         LEFT JOIN chat_runs r ON r.task_id = u.task_id AND r.chat_id = $1
        WHERE u.chat_id = $1 OR r.chat_id = $1
        GROUP BY 1 ORDER BY 2 DESC`,
      [chatId],
    );
    return rows.map((r) => ({ botId: r.bot_id, cost: Number(r.cost), calls: Number(r.calls) }));
  }
}
