import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import type { Usage } from './usage.ts';

/**
 * One way to ask a model for structured output, whichever provider runs it.
 *
 * - anthropic: Claude through the Anthropic API, with native structured outputs, adaptive
 *   effort and server-side fallback.
 * - meta: Meta's models (Muse Spark) through the Meta Model API, which speaks the Anthropic
 *   Messages format. Only the widely supported subset is used: a forced tool call whose input
 *   is the structured result. No thinking, no betas, no server tools. The Meta key goes only
 *   to Meta, as a bearer token; the Anthropic key is never sent there. The live endpoint
 *   supports only `tool_choice: "auto"` (named and "any" get a 400), so the forcing
 *   degrades gracefully along that chain and remembers which form worked. It also thinks
 *   before answering (several hundred thinking tokens even on trivial prompts), so the
 *   Meta path enforces a token floor and tells the model to answer through the tool.
 *
 * - kimi: Moonshot's Kimi (K3) through its Anthropic-compatible endpoint, handled like the Meta
 *   path: bearer key that goes only to Moonshot, a forced tool call for structured output, and
 *   the same token floor, since K3 thinks before it answers by default.
 *
 * - deepseek: DeepSeek's models through its Anthropic-compatible endpoint, the same way: bearer
 *   key that goes only to DeepSeek, a forced tool call. Thinking is switched off there: with it
 *   on, DeepSeek wants every thinking block of a turn sent back, which Reality does not keep.
 *
 * Either way, the result is validated by the caller's schema; nothing is trusted unparsed.
 */
export type Provider = 'anthropic' | 'meta' | 'kimi' | 'deepseek';

export interface ModelConfig {
  provider: Provider;
  model: string;
  apiKey: string;
  /** Meta and Kimi: the API base URL (their defaults: META_BASE_URL, KIMI_BASE_URL). */
  baseURL?: string;
  /** Told about every call's tokens, to count what model use costs. */
  onUsage?: (model: string, usage: Usage) => void;
}

export const META_BASE_URL = 'https://api.meta.ai';
/** Moonshot's endpoint for Kimi that speaks the Anthropic Messages format. */
export const KIMI_BASE_URL = 'https://api.moonshot.ai/anthropic';
/** DeepSeek's endpoint that speaks the Anthropic Messages format. */
export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/anthropic';

/** Endpoints that speak the Messages format but are not Anthropic's: bearer key, no betas. */
export const isCompatible = (p: Provider) => p !== 'anthropic';
const DEFAULT_BASE: Record<Exclude<Provider, 'anthropic'>, string> = {
  meta: META_BASE_URL,
  kimi: KIMI_BASE_URL,
  deepseek: DEEPSEEK_BASE_URL,
};
const WHO: Record<Provider, string> = {
  anthropic: 'Claude API',
  meta: 'Meta Model API',
  kimi: 'Kimi API',
  deepseek: 'DeepSeek API',
};

/** What a provider needs on every request beyond the shared shape. */
export function providerExtras(p: Provider): { thinking?: { type: 'disabled' } } {
  return p === 'deepseek' ? { thinking: { type: 'disabled' } } : {};
}

/** Half of a character pair, without its other half. */
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * The same value with every text well-formed. Text cut to a length (a page, a program's output)
 * can end in half an emoji; the endpoint refuses a whole request over one such character.
 */
export function wellFormed<T>(value: T): T {
  if (typeof value === 'string') return value.replace(LONE, '\ufffd') as T;
  if (Array.isArray(value)) return value.map((x: unknown) => wellFormed(x)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wellFormed(v)])) as T;
  }
  return value;
}

export class ModelCallError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

export interface StructuredResult {
  /** The model's structured output, not yet validated by the caller. */
  value: unknown;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
}

export function createClient(cfg: ModelConfig, fetch?: typeof globalThis.fetch): Anthropic {
  const via = fetch ? { fetch } : {};
  return cfg.provider !== 'anthropic'
    ? // apiKey: null keeps an ANTHROPIC_API_KEY from the environment out of Meta requests.
      new Anthropic({
        baseURL: cfg.baseURL ?? DEFAULT_BASE[cfg.provider],
        apiKey: null,
        authToken: cfg.apiKey,
        ...via,
      })
    : new Anthropic({ apiKey: cfg.apiKey, ...via });
}

/** The tokens of a response, as they are billed. */
const usageOf = (u: BilledUsage): Usage => ({
  inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0),
  outputTokens: u.output_tokens,
  cachedTokens: u.cache_read_input_tokens ?? 0,
  cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
  ...(u.server_tool_use?.web_search_requests
    ? { webSearches: u.server_tool_use.web_search_requests }
    : {}),
});

interface BilledUsage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number } | null;
}

/**
 * Counts every answer that arrives, also one that is thrown away afterwards (cut off, declined,
 * not in the asked form): the provider bills those too.
 */
export function countingFetch(
  onUsage: NonNullable<ModelConfig['onUsage']>,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): typeof globalThis.fetch {
  return async (url, init) => {
    const res = await fetch(url, init);
    if (res.ok) {
      const body = (await res
        .clone()
        .json()
        .catch(() => null)) as { model?: string; usage?: BilledUsage } | null;
      if (body?.usage && typeof body.usage.input_tokens === 'number') {
        onUsage(body.model ?? 'unknown', usageOf(body.usage));
      }
    }
    return res;
  };
}

/** JSON schema for a tool input: an object schema without the $schema marker. */
export function toolSchema(schema: z.ZodType): Record<string, unknown> {
  const json = { ...(z.toJSONSchema(schema) as Record<string, unknown>) };
  delete json.$schema;
  return json;
}

/** The live Meta endpoint thinks before it answers; smaller budgets truncate the tool call. */
const META_MIN_MAX_TOKENS = 2048;

export class StructuredModel {
  readonly client: Anthropic;
  /** The tool_choice form this endpoint last accepted; tried first on the next call. */
  private workingChoice: Anthropic.ToolChoice | undefined;

  constructor(
    readonly config: ModelConfig,
    client?: Anthropic,
  ) {
    this.client =
      client ?? createClient(config, config.onUsage ? countingFetch(config.onUsage) : undefined);
  }

  get name(): string {
    return this.config.model;
  }

  get provider(): Provider {
    return this.config.provider;
  }

  async call(req: {
    system: string;
    user: string;
    schema: z.ZodType;
    /** Tool name used for providers without native structured outputs. */
    toolName: string;
    toolDescription: string;
    maxTokens?: number;
    /** How hard Claude thinks about it; what it thinks counts in maxTokens. */
    effort?: 'low' | 'medium' | 'high';
  }): Promise<StructuredResult> {
    try {
      const said = { ...req, system: wellFormed(req.system), user: wellFormed(req.user) };
      return isCompatible(this.config.provider)
        ? await this.viaTool(said)
        : await this.native(said);
    } catch (err) {
      throw asModelError(err, this.config.provider);
    }
  }

  private async native(req: Parameters<StructuredModel['call']>[0]): Promise<StructuredResult> {
    const response = await this.client.beta.messages.parse({
      model: this.config.model,
      max_tokens: req.maxTokens ?? 16000,
      system: req.system,
      messages: [{ role: 'user', content: req.user }],
      output_config: { effort: req.effort ?? 'high', format: betaZodOutputFormat(req.schema) },
      // Server-side fallback: on a policy refusal the API retries on a suitable model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
    stopCheck(response.stop_reason);
    return {
      value: response.parsed_output,
      model: response.model,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
    };
  }

  private async viaTool(req: Parameters<StructuredModel['call']>[0]): Promise<StructuredResult> {
    // Strongest forcing first, then the form that worked last time. An endpoint that
    // refuses one form (the live Meta API supports only "auto") is retried with the next
    // weaker one; with a single tool offered, the instruction below pins the shape.
    const all: Anthropic.ToolChoice[] = [
      { type: 'tool', name: req.toolName },
      { type: 'any' },
      { type: 'auto' },
    ];
    const choices = this.workingChoice
      ? [this.workingChoice, ...all.filter((c) => c.type !== this.workingChoice?.type)]
      : all;
    let response: Anthropic.Message | undefined;
    for (const [i, tool_choice] of choices.entries()) {
      try {
        response = await this.client.messages.create({
          model: this.config.model,
          max_tokens: Math.max(req.maxTokens ?? 16000, META_MIN_MAX_TOKENS),
          // "auto" cannot force the tool, so the contract is stated in words.
          system: `${req.system}\n\nReturn the result by calling the "${req.toolName}" tool. Do not answer in text.`,
          messages: [{ role: 'user', content: req.user }],
          tools: [
            {
              name: req.toolName,
              description: req.toolDescription,
              input_schema: toolSchema(req.schema) as Anthropic.Tool.InputSchema,
            },
          ],
          tool_choice,
          ...providerExtras(this.config.provider),
        });
        this.workingChoice = tool_choice;
        break;
      } catch (err) {
        if (i === choices.length - 1 || !isUnsupportedToolChoice(err)) throw err;
      }
    }
    if (!response) throw new ModelCallError('The model returned no structured result.', true);
    stopCheck(response.stop_reason);
    const call = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use' && b.name === req.toolName,
    );
    let value: unknown = call?.input;
    if (value === undefined) {
      // Some endpoints answer in text despite the forced tool: accept a JSON object there.
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
      const json = /\{[\s\S]*\}/.exec(text)?.[0];
      try {
        value = json ? (JSON.parse(json) as unknown) : undefined;
      } catch {
        value = undefined;
      }
    }
    if (value === undefined) {
      throw new ModelCallError('The model returned no structured result.', true);
    }
    return {
      value,
      model: response.model,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
      },
    };
  }
}

/** A 400 that names `tool_choice`: this endpoint does not support that forcing form. */
function isUnsupportedToolChoice(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const { status, message } = err as { status?: unknown; message?: unknown };
  return status === 400 && typeof message === 'string' && /tool_choice/i.test(message);
}

function stopCheck(reason: string | null) {
  if (reason === 'refusal') throw new ModelCallError('The model declined this request.', false);
  if (reason === 'schema_enforcement_failed') {
    throw new ModelCallError('The model returned no structured result.', true);
  }
  if (reason === 'max_tokens') throw new ModelCallError('The model output was truncated.', true);
}

export function asModelError(err: unknown, provider: Provider): Error {
  if (err instanceof ModelCallError) return err;
  const who = WHO[provider];
  // The month's money is spent: it comes as a rate limit, but no waiting tonight helps.
  if (err instanceof Anthropic.APIError && /spend[_ ]limit/i.test(err.message))
    return new ModelCallError(`${who} spend limit reached: ${err.message}`, false);
  if (err instanceof Anthropic.RateLimitError || err instanceof Anthropic.InternalServerError) {
    return new ModelCallError(`${who} temporarily unavailable: ${err.message}`, true);
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new ModelCallError(`${who} unreachable: ${err.message}`, true);
  }
  if (err instanceof Anthropic.APIError) {
    return new ModelCallError(`${who} error ${err.status}: ${err.message}`, false);
  }
  return err instanceof Error ? err : new Error(String(err));
}
