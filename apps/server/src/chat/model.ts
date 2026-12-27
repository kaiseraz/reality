import type Anthropic from '@anthropic-ai/sdk';
import {
  asModelError,
  createClient,
  ModelCallError,
  providerExtras,
  type ModelConfig,
} from '../llm/structured.ts';

/**
 * One step of a bot's turn: the model sees the conversation and the tools and answers with
 * text and/or tool calls. Meta Muse Spark (Anthropic-compatible endpoint) and Claude use the
 * same request shape; tests use a scripted fake.
 */

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

export type ToolResultPart =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } };

export interface ToolResult {
  type: 'tool_result';
  tool_use_id: string;
  /** Text, or text and a picture (a bot looking at its own screen). */
  content: string | ToolResultPart[];
  is_error?: boolean;
}

export type AgentMessage =
  { role: 'user'; content: string | ToolResult[] } | { role: 'assistant'; content: Block[] };

export interface TurnResult {
  content: Block[];
  /** tool_use: run the tools and call again; end: the turn is over. */
  /** cut: it ran out of room mid-answer, so a tool call in it may be incomplete. */
  stop: 'tool_use' | 'end' | 'cut';
  model: string;
  usage: { inputTokens: number; outputTokens: number; cachedTokens?: number | undefined };
}

/**
 * What a model is asked. `system` is the part of the instructions that stays the same from
 * step to step and turn to turn; `volatile` is what changes (a notebook, a budget). The stable
 * part goes first so that the provider's prompt cache can serve it: a turn sends the same
 * instructions and tools up to thirty times, and a cached start costs a tenth.
 */
export interface TurnRequest {
  system: string;
  volatile?: string | undefined;
  messages: AgentMessage[];
  tools: ToolSpec[];
}

export interface AgentModel {
  readonly name: string;
  turn(req: TurnRequest): Promise<TurnResult>;
}

export class SdkAgentModel implements AgentModel {
  private readonly client: Anthropic;

  constructor(private readonly config: ModelConfig) {
    this.client = createClient(config);
  }

  get name(): string {
    return this.config.model;
  }

  /**
   * One model call. Tolerant of endpoints that differ in small ways: tool arguments sent as a
   * JSON string, a tool call with the wrong stop reason, an empty tool list; and it retries a
   * call that failed for a passing reason (rate limit, server error, network).
   */
  async turn(req: TurnRequest): Promise<TurnResult> {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.client.messages.create({
          model: this.config.model,
          max_tokens: 16000,
          // Claude also caches the conversation so far: the marker sits on its last block and moves
          // on with every step, so a step pays in full only for what is new since the one before.
          ...(this.config.provider === 'anthropic'
            ? { cache_control: { type: 'ephemeral' as const } }
            : {}),
          // Claude caches what is marked; Kimi and Meta cache a repeated start by themselves (and
          // ignore or refuse markers), so there the stable part simply comes first.
          system:
            this.config.provider === 'anthropic'
              ? [
                  { type: 'text', text: req.system, cache_control: { type: 'ephemeral' } },
                  ...(req.volatile ? [{ type: 'text' as const, text: req.volatile }] : []),
                ]
              : req.system + (req.volatile ?? ''),
          messages: req.messages as Anthropic.MessageParam[],
          ...(req.tools.length
            ? {
                tools:
                  this.config.provider === 'anthropic'
                    ? markedTools(req.tools)
                    : (req.tools as Anthropic.Tool[]),
              }
            : {}),
          ...providerExtras(this.config.provider),
        });
        const content: Block[] = [];
        for (const b of res.content) {
          if (b.type === 'text') content.push({ type: 'text', text: b.text });
          else if (b.type === 'tool_use') {
            content.push({ type: 'tool_use', id: b.id, name: b.name, input: toolInput(b.input) });
          }
        }
        return {
          content,
          // A tool call means tools to run, whatever stop reason came with it.
          stop:
            res.stop_reason === 'max_tokens'
              ? ('cut' as const)
              : content.some((b) => b.type === 'tool_use')
                ? ('tool_use' as const)
                : ('end' as const),
          model: res.model,
          usage: {
            // Written to the cache is sent at (about) the full price; read from it is not.
            inputTokens: res.usage.input_tokens + (res.usage.cache_creation_input_tokens ?? 0),
            outputTokens: res.usage.output_tokens,
            cachedTokens: res.usage.cache_read_input_tokens ?? 0,
            ...(res.usage.cache_creation_input_tokens
              ? { cacheWriteTokens: res.usage.cache_creation_input_tokens }
              : {}),
          },
        };
      } catch (err) {
        const e = asModelError(err, this.config.provider);
        if (e instanceof ModelCallError && e.retryable && attempt < RETRIES.length) {
          // Not all bots of a team at the same moment again.
          const wait = (RETRIES[attempt] ?? 0) * (1 + Math.random() * 0.3);
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        throw e;
      }
    }
  }
}

/**
 * The tools with a cache marker of their own: they come first in what Claude caches, so they are
 * still served from it when a bot's instructions changed, or for another bot with the same tools.
 */
function markedTools(tools: ToolSpec[]): Anthropic.Tool[] {
  return tools.map((t, i) => ({
    ...(t as Anthropic.Tool),
    ...(i === tools.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}),
  }));
}

/** Waits before the retries of a call that failed for a passing reason. */
// An overloaded endpoint at night needs minutes, not seconds: nobody is there to press again.
// A limit counted by the minute is over only after a whole one.
const RETRIES = [800, 2500, 10_000, 30_000, 60_000];

/** Tool arguments as an object, also when an endpoint sends them as a JSON string. */
function toolInput(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}
