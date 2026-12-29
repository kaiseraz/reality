import type Anthropic from '@anthropic-ai/sdk';
import {
  asModelError,
  createClient,
  ModelCallError,
  providerExtras,
  wellFormed,
  type ModelConfig,
} from '../llm/structured.ts';
import { Thoughts } from './thoughts.ts';

/**
 * One step of a bot's turn: the model sees the conversation and the tools and answers with
 * text and/or tool calls. Meta Muse Spark (Anthropic-compatible endpoint) and Claude use the
 * same request shape; tests use a scripted fake.
 */

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  /** Not shown to the model until a tool result refers to it (see tool-groups.ts). */
  later?: boolean | undefined;
}

export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

export type ToolResultPart =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }
  /** Shows the model a tool that was put off. */
  | { type: 'tool_reference'; tool_name: string };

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
  usage: {
    inputTokens: number;
    outputTokens: number;
    cachedTokens?: number | undefined;
    cacheWriteTokens?: number | undefined;
  };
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
  /**
   * The bot comes back to this start again and again with minutes in between (a team waits for
   * each other and for the lab): what never changes in it is kept for an hour. It costs more to
   * write once, so a chat with one bot goes without.
   */
  comesBack?: boolean | undefined;
  /** An answer in words: the tools stay in the request (the conversation used them), none is called. */
  wordsOnly?: boolean | undefined;
}

export interface AgentModel {
  readonly name: string;
  /** Whether tools can be put off until they are asked for; otherwise all are shown at once. */
  readonly putsOff?: boolean | undefined;
  turn(req: TurnRequest): Promise<TurnResult>;
  /** Has the provider keep what it holds of this request, without an answer; null: it cannot. */
  keepWarm?(req: TurnRequest): Promise<Pick<TurnResult, 'model' | 'usage'> | null>;
}

export class SdkAgentModel implements AgentModel {
  private readonly client: Anthropic;
  private readonly thoughts = new Thoughts();
  /** An endpoint that will not have tools put off gets them all at once from then on. */
  private allAtOnce = false;

  constructor(private readonly config: ModelConfig) {
    this.client = createClient(config);
  }

  get name(): string {
    return this.config.model;
  }

  get putsOff(): boolean {
    return this.config.provider === 'anthropic' && !this.allAtOnce;
  }

  private woven(req: TurnRequest) {
    return this.thoughts.weave(
      [req.system, req.volatile, req.tools],
      sendable(this.putsOff ? req.messages : spelledOut(req.messages)),
    );
  }

  /** The request as it goes out. */
  private body(req: TurnRequest, messages: unknown[]): Anthropic.MessageCreateParamsNonStreaming {
    return {
      model: this.config.model,
      // Claude's thinking counts here too: too little room cuts a long file off. More than
      // this the SDK sends only as a stream.
      max_tokens: this.config.provider === 'anthropic' ? 21_000 : 16_000,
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
              {
                type: 'text',
                text: wellFormed(req.system),
                cache_control: kept(req.comesBack),
              },
              ...(req.volatile ? [{ type: 'text' as const, text: wellFormed(req.volatile) }] : []),
            ]
          : wellFormed(req.system + (req.volatile ?? '')),
      messages: messages as Anthropic.MessageParam[],
      ...(req.tools.length
        ? {
            tools:
              this.config.provider === 'anthropic'
                ? markedTools(req.tools, this.putsOff, req.comesBack)
                : (req.tools.map(shown) as Anthropic.Tool[]),
            ...(req.wordsOnly && this.config.provider === 'anthropic'
              ? { tool_choice: { type: 'none' as const } }
              : {}),
          }
        : {}),
      ...providerExtras(this.config.provider),
    };
  }

  /**
   * The same request again without room for an answer: Claude only reads it, and keeps what it
   * has of it for another five minutes. Null where nothing is kept that way.
   */
  async keepWarm(req: TurnRequest): Promise<Pick<TurnResult, 'model' | 'usage'> | null> {
    if (this.config.provider !== 'anthropic') return null;
    const res = await this.client.messages.create({
      ...this.body(req, this.woven(req).messages),
      max_tokens: 0,
    });
    return { model: res.model, usage: tokensOf(res.usage) };
  }

  /**
   * One model call. Tolerant of endpoints that differ in small ways: tool arguments sent as a
   * JSON string, a tool call with the wrong stop reason, an empty tool list; and it retries a
   * call that failed for a passing reason (rate limit, server error, network).
   */
  async turn(req: TurnRequest): Promise<TurnResult> {
    for (let attempt = 0; ; attempt++) {
      const convo = this.woven(req);
      try {
        const res = await this.client.messages.create(this.body(req, convo.messages));
        const content: Block[] = [];
        for (const b of res.content) {
          if (b.type === 'text') content.push({ type: 'text', text: b.text });
          else if (b.type === 'tool_use') {
            content.push({ type: 'tool_use', id: b.id, name: b.name, input: toolInput(b.input) });
          }
        }
        // It would not answer: said in words, so the bot's turn ends with a reason and not in silence.
        if (res.stop_reason === 'refusal') {
          content.splice(0, content.length, { type: 'text', text: DECLINED });
        } else if (this.config.provider === 'anthropic' && res.stop_reason === 'tool_use') {
          this.thoughts.keep(res.content, content, convo.behind);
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
          usage: tokensOf(res.usage),
        };
      } catch (err) {
        const e = asModelError(err, this.config.provider);
        // Never worth a failed turn: refused with its thoughts, the step goes again without them.
        if (convo.count && /thinking|signature/i.test(e.message)) {
          this.thoughts.off = true;
          continue;
        }
        if (this.putsOff && /defer_loading|tool.?reference/i.test(e.message)) {
          this.allAtOnce = true;
          continue;
        }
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

/** The marker of what the provider keeps: five minutes, or an hour. What is kept longer comes first. */
const kept = (long = false) => ({
  type: 'ephemeral' as const,
  ...(long ? { ttl: '1h' as const } : {}),
});

/** The tokens of an answer as they are counted here. */
const tokensOf = (u: Anthropic.Usage): TurnResult['usage'] => ({
  // Written to the cache is sent at (about) the full price; read from it is not.
  inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0),
  outputTokens: u.output_tokens,
  cachedTokens: u.cache_read_input_tokens ?? 0,
  ...(u.cache_creation_input_tokens ? { cacheWriteTokens: u.cache_creation_input_tokens } : {}),
  ...(u.cache_creation?.ephemeral_1h_input_tokens
    ? { cacheWriteLongTokens: u.cache_creation.ephemeral_1h_input_tokens }
    : {}),
});

/** What stands in the chat when the model declines a step. */
export const DECLINED =
  'The AI model behind me declined this step. Put it in other words or leave that part out, and I go on.';

/**
 * The conversation as an endpoint takes it: no empty words and no empty answer. A model that
 * thinks may end a step with nothing but its thoughts, and one empty message in the history made
 * every later call of that turn fail.
 */
export function sendable(messages: AgentMessage[]): AgentMessage[] {
  return wellFormed(messages).map((m) => {
    if (typeof m.content === 'string') {
      return m.content.trim() ? m : ({ role: 'user', content: '(nothing)' } as const);
    }
    if (m.role === 'user') {
      const empty = (c: ToolResult['content']) =>
        Array.isArray(c) && c.some((p) => p.type === 'text' && !p.text.trim());
      if (!m.content.some((r) => empty(r.content))) return m;
      return {
        role: 'user' as const,
        content: m.content.map((r) =>
          Array.isArray(r.content)
            ? { ...r, content: r.content.filter((p) => p.type !== 'text' || p.text.trim()) }
            : r,
        ),
      };
    }
    const content = m.content.filter((b) => b.type !== 'text' || b.text.trim());
    if (content.length === m.content.length && content.length) return m;
    return {
      role: 'assistant' as const,
      content: content.length ? content : [{ type: 'text' as const, text: '(no words)' }],
    };
  });
}

/**
 * The tools with a cache marker of their own: they come first in what Claude caches, so they are
 * still served from it when a bot's instructions changed, or for another bot with the same tools.
 */
function markedTools(tools: ToolSpec[], putsOff: boolean, long?: boolean): Anthropic.Tool[] {
  // One that is put off may not carry the marker: it is no part of what is cached.
  const last = tools.findLastIndex((t) => !(putsOff && t.later));
  return tools.map((t, i) => ({
    ...(shown(t) as Anthropic.Tool),
    ...(putsOff && t.later ? { defer_loading: true } : {}),
    ...(i === last ? { cache_control: kept(long) } : {}),
  }));
}

/** A tool as an endpoint knows it, without what is only for Reality. */
function shown({ later: _later, ...tool }: ToolSpec): ToolSpec {
  return tool;
}

/** References to tools as words, for an endpoint that shows every tool from the start. */
function spelledOut(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((m) => {
    if (m.role !== 'user' || typeof m.content === 'string') return m;
    return {
      role: 'user' as const,
      content: m.content.map((r) => {
        if (!Array.isArray(r.content)) return r;
        const names = r.content.flatMap((p) => (p.type === 'tool_reference' ? [p.tool_name] : []));
        return names.length ? { ...r, content: `Ready to use: ${names.join(', ')}.` } : r;
      }),
    };
  });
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
