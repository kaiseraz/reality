import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { TaskSpec } from '@reality/schemas';
import { loadConfig, modelConfig, resolvePlannerKind } from '../src/config.ts';
import {
  createClient,
  ModelCallError,
  StructuredModel,
  type ModelConfig,
} from '../src/llm/structured.ts';
import { ModelAnalyst } from '../src/analysis/model-analyst.ts';
import { SdkAgentModel } from '../src/chat/model.ts';
import { costOf, pricingOf } from '../src/llm/usage.ts';
import { ModelPlanner } from '../src/planner/model-planner.ts';
import { ModelProjectPlanner } from '../src/projects/project-planner.ts';

/** A stand-in for the Anthropic SDK client that records requests and replays one response. */
function fakeClient(response: Record<string, unknown>) {
  const calls: { api: string; params: Record<string, unknown> }[] = [];
  const reply = (api: string) => async (params: Record<string, unknown>) => {
    calls.push({ api, params });
    return { model: params.model, usage: { input_tokens: 10, output_tokens: 20 }, ...response };
  };
  const client = {
    messages: { create: reply('messages.create') },
    beta: { messages: { parse: reply('beta.messages.parse') } },
  } as unknown as Anthropic;
  return { client, calls };
}

const META = { provider: 'meta' as const, model: 'muse-spark-1.3', apiKey: 'meta-test-key' };
const CLAUDE = {
  provider: 'anthropic' as const,
  model: 'claude-opus-5-5',
  apiKey: 'claude-test-key',
};

interface Sent {
  system?: unknown;
  cache_control?: unknown;
  tools?: unknown;
}

describe('what model use costs', () => {
  it('counts tokens the provider had cached at a tenth of the input price, unless a price is set', () => {
    const p = pricingOf({ MODEL_PRICE_INPUT: 2, MODEL_PRICE_OUTPUT: 8, MODEL_PRICE_UNIT: 'USD' });
    expect(p.cachedPerMillion).toBe(0.2);
    // A step deep in a turn: most of what is sent is the same instructions and tools again.
    const cached = costOf(p, { inputTokens: 2_000, outputTokens: 500, cachedTokens: 28_000 });
    const uncached = costOf(p, { inputTokens: 30_000, outputTokens: 500 });
    expect(cached).toBeCloseTo(0.0136, 6);
    expect(uncached).toBeCloseTo(0.064, 6);
    expect(pricingOf({ MODEL_PRICE_INPUT: 2, MODEL_PRICE_CACHED: 0.5 }).cachedPerMillion).toBe(0.5);
  });

  it('sends what stays the same first, so a repeated start can be served from the cache', async () => {
    const sent: Sent[] = [];
    const answer = {
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
      model: 'm',
      usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 900 },
    };
    const stub = (model: SdkAgentModel) => {
      (model as unknown as { client: unknown }).client = {
        messages: {
          create: async (req: Sent) => {
            sent.push(req);
            return answer;
          },
        },
      };
      return model;
    };
    const req = { system: 'STABLE', volatile: ' NOTEBOOK', messages: [], tools: [] };
    // Kimi (and Meta) cache a repeated start by themselves: one string, stable part first.
    const kimi = stub(new SdkAgentModel({ provider: 'kimi', model: 'kimi-k3.1-pro', apiKey: 'k' }));
    const res = await kimi.turn(req);
    expect(sent[0]?.system).toBe('STABLE NOTEBOOK');
    expect(sent[0]).not.toHaveProperty('cache_control');
    expect(res.usage).toEqual({ inputTokens: 100, outputTokens: 5, cachedTokens: 900 });
    // Claude caches what is marked: the stable part carries the marker, the rest follows it.
    const claude = stub(new SdkAgentModel(CLAUDE));
    await claude.turn(req);
    expect(sent[1]?.system).toEqual([
      { type: 'text', text: 'STABLE', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: ' NOTEBOOK' },
    ]);
    // And the conversation, marked at its end, wherever that is by now.
    expect(sent[1]?.cache_control).toEqual({ type: 'ephemeral' });
    // The tools have a marker of their own, for when the instructions change; the list itself stays.
    const tools = ['a', 'b'].map((name) => ({ name, description: '', input_schema: {} }));
    await claude.turn({ ...req, tools });
    expect(sent[2]?.tools).toEqual([
      tools[0],
      { ...tools[1], cache_control: { type: 'ephemeral' } },
    ]);
    expect(tools[1]).not.toHaveProperty('cache_control');
    await kimi.turn({ ...req, tools });
    expect(sent[3]?.tools).toEqual(tools);
    // In a team a bot comes back after minutes: what never changes is kept for an hour, the
    // conversation for five minutes. The longer one must come first, or Claude refuses.
    Object.assign(answer.usage, {
      cache_creation_input_tokens: 50,
      cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 40 },
    });
    const back = await claude.turn({ ...req, tools, comesBack: true });
    const hour = { type: 'ephemeral', ttl: '1h' };
    expect(sent[4]).toMatchObject({
      tools: [{ name: 'a' }, { name: 'b', cache_control: hour }],
      system: [{ text: 'STABLE', cache_control: hour }, { text: ' NOTEBOOK' }],
      cache_control: { type: 'ephemeral' },
    });
    expect(sent[4]?.cache_control).not.toHaveProperty('ttl');
    expect(back.usage).toMatchObject({ cacheWriteTokens: 50, cacheWriteLongTokens: 40 });
  });
});

describe('choosing the model', () => {
  const env = { AUTH: 'off' };
  it('runs on Kimi whenever a Kimi key is set, under either of its names', () => {
    const all = loadConfig({
      ...env,
      KIMI_API_KEY: 'k',
      META_MODEL_API_KEY: 'm',
      ANTHROPIC_API_KEY: 'a',
    });
    expect(resolvePlannerKind(all)).toBe('kimi');
    expect(modelConfig(all)).toMatchObject({
      provider: 'kimi',
      model: 'kimi-k3.1-pro',
      apiKey: 'k',
    });
    const other = loadConfig({ ...env, MOONSHOT_API_KEY: 'k2', KIMI_MODEL: 'kimi-k3' });
    expect(modelConfig(other)).toMatchObject({ provider: 'kimi', model: 'kimi-k3', apiKey: 'k2' });
    // The key goes to Moonshot only, as a bearer token, never as an Anthropic key.
    const client = createClient(modelConfig(all) as ModelConfig);
    expect(client.baseURL).toBe('https://api.moonshot.ai/anthropic');
    expect(client.apiKey).toBeNull();
    expect(client.authToken).toBe('k');
  });

  it('runs on DeepSeek with a DeepSeek key, or when told to, with the key going to DeepSeek only', async () => {
    const ds = loadConfig({ ...env, DEEPSEEK_API_KEY: 'd', META_MODEL_API_KEY: 'm' });
    expect(resolvePlannerKind(ds)).toBe('deepseek');
    expect(modelConfig(ds)).toMatchObject({
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      apiKey: 'd',
    });
    // For tests while a Kimi key is still there: PLANNER=deepseek picks it anyway.
    const forced = loadConfig({
      ...env,
      PLANNER: 'deepseek',
      KIMI_API_KEY: 'k',
      DEEPSEEK_API_KEY: 'd',
      DEEPSEEK_MODEL: 'deepseek-flash',
    });
    expect(modelConfig(forced)).toMatchObject({ provider: 'deepseek', model: 'deepseek-flash' });
    expect(
      resolvePlannerKind(loadConfig({ ...env, KIMI_API_KEY: 'k', DEEPSEEK_API_KEY: 'd' })),
    ).toBe('kimi');
    const client = createClient(modelConfig(ds) as ModelConfig);
    expect(client.baseURL).toBe('https://api.deepseek.com/anthropic');
    expect(client.apiKey).toBeNull();
    expect(client.authToken).toBe('d');
    // Thinking off: DeepSeek would want every thinking block sent back, which Reality drops.
    const sent: Record<string, unknown>[] = [];
    const bot = new SdkAgentModel(modelConfig(ds) as ModelConfig);
    (bot as unknown as { client: unknown }).client = {
      messages: {
        create: async (req: Record<string, unknown>) => {
          sent.push(req);
          return {
            content: [{ type: 'text', text: 'ok' }],
            stop_reason: 'end_turn',
            model: 'deepseek-v4-pro',
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        },
      },
    };
    await bot.turn({ system: 's', messages: [], tools: [] });
    expect(sent[0]?.thinking).toEqual({ type: 'disabled' });
    const { client: fake, calls } = fakeClient({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 't', name: 'answer', input: { a: 1 } }],
    });
    const z = (await import('zod')).z;
    await new StructuredModel(modelConfig(ds) as ModelConfig, fake).call({
      system: 's',
      user: 'u',
      schema: z.object({ a: z.number() }),
      toolName: 'answer',
      toolDescription: 'd',
    });
    expect(calls[0]?.params.thinking).toEqual({ type: 'disabled' });
  });

  it('prefers Meta when a Meta key is set (the Meta hackathon requires Meta models)', () => {
    const both = loadConfig({ ...env, META_MODEL_API_KEY: 'm', ANTHROPIC_API_KEY: 'a' });
    expect(resolvePlannerKind(both)).toBe('meta');
    expect(modelConfig(both)).toMatchObject({ provider: 'meta', model: 'muse-spark-1.3' });
  });

  it('falls back to Claude, then to the rule-based planner', () => {
    expect(modelConfig(loadConfig({ ...env, ANTHROPIC_API_KEY: 'a' }))).toMatchObject({
      provider: 'anthropic',
      model: 'claude-sonnet-5-6',
    });
    const none = loadConfig(env);
    expect(resolvePlannerKind(none)).toBe('rules');
    expect(modelConfig(none)).toBeUndefined();
  });

  it('can be forced and renamed', () => {
    const c = loadConfig({
      ...env,
      PLANNER: 'anthropic',
      META_MODEL_API_KEY: 'm',
      ANTHROPIC_API_KEY: 'a',
      META_MODEL: 'muse-spark-2',
    });
    expect(modelConfig(c)?.provider).toBe('anthropic');
    const m = loadConfig({ ...env, META_MODEL_API_KEY: 'm', META_MODEL: 'muse-spark-2' });
    expect(modelConfig(m)?.model).toBe('muse-spark-2');
  });
});

describe('Meta Model API client', () => {
  it('talks to api.meta.ai with the Meta key as bearer token and never the Anthropic key', () => {
    const before = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'must-not-leak';
    try {
      const c = createClient(META);
      expect(c.baseURL).toBe('https://api.meta.ai');
      expect(c.authToken).toBe('meta-test-key');
      expect(c.apiKey).toBeNull();
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = before;
    }
  });

  it('asks for structured output through one forced tool call, without Claude-only options', async () => {
    const { client, calls } = fakeClient({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 't', name: 'submit_program', input: { code: 'print(1)' } }],
    });
    const analyst = new ModelAnalyst(new StructuredModel(META, client));
    const code = await analyst.writeCode({
      goal: 'g',
      step: {
        id: 's',
        description: 'count rows',
        agent: 'analysis-agent',
        dependsOn: [],
        status: 'pending',
      },
      dataset: {
        filename: 'd.csv',
        rowCount: 3,
        columns: [{ name: 'a', type: 'number', distinct: 3 }],
      },
    } as never);
    expect(code).toBe('print(1)');
    const p = calls[0]?.params ?? {};
    expect(calls[0]?.api).toBe('messages.create');
    expect(p.tool_choice).toEqual({ type: 'tool', name: 'submit_program' });
    const tool = (p.tools as { input_schema: { type: string; $schema?: string } }[])[0];
    expect(tool?.input_schema.type).toBe('object');
    expect(tool?.input_schema.$schema).toBeUndefined();
    for (const claudeOnly of ['thinking', 'betas', 'output_config', 'fallbacks']) {
      expect(p[claudeOnly]).toBeUndefined();
    }
  });

  it('accepts a JSON answer in text when the endpoint ignores the forced tool', async () => {
    const { client } = fakeClient({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Here you go: {"code": "print(2)"}' }],
    });
    const r = await new StructuredModel(META, client).call({
      system: 's',
      user: 'u',
      schema: (await import('zod')).z.object({ code: (await import('zod')).z.string() }),
      toolName: 'submit_program',
      toolDescription: 'd',
    });
    expect(r.value).toEqual({ code: 'print(2)' });
  });

  it('retries with "any" when the endpoint rejects a named tool_choice (the live Meta API)', async () => {
    const z = (await import('zod')).z;
    const seen: string[] = [];
    const client = {
      messages: {
        create: async (params: Record<string, unknown>) => {
          const choice = params.tool_choice as { type: string };
          seen.push(choice.type);
          if (choice.type === 'tool') {
            throw Object.assign(new Error('named `tool_choice` is not supported'), {
              status: 400,
            });
          }
          return {
            model: 'muse-spark-1.3',
            stop_reason: 'tool_use',
            usage: { input_tokens: 10, output_tokens: 20 },
            content: [
              { type: 'tool_use', id: 't', name: 'submit_program', input: { code: 'print(3)' } },
            ],
          };
        },
      },
      beta: {
        messages: {
          parse: async () => {
            throw new Error('not used for Meta');
          },
        },
      },
    } as unknown as Anthropic;
    const r = await new StructuredModel(META, client).call({
      system: 's',
      user: 'u',
      schema: z.object({ code: z.string() }),
      toolName: 'submit_program',
      toolDescription: 'd',
    });
    expect(r.value).toEqual({ code: 'print(3)' });
    expect(seen).toEqual(['tool', 'any']);
  });

  it('reports refusals and truncation honestly', async () => {
    const z = (await import('zod')).z;
    const ask = (stop: string) =>
      new StructuredModel(META, fakeClient({ stop_reason: stop, content: [] }).client).call({
        system: 's',
        user: 'u',
        schema: z.object({}),
        toolName: 't',
        toolDescription: 'd',
      });
    await expect(ask('refusal')).rejects.toMatchObject({ retryable: false });
    await expect(ask('max_tokens')).rejects.toMatchObject({ retryable: true });
    await expect(ask('max_tokens')).rejects.toBeInstanceOf(ModelCallError);
  });
});

describe('planning with Muse Spark', () => {
  it('produces a task specification the platform validates like any other', async () => {
    const draft = {
      goal: 'Which regions drive revenue?',
      constraints: [],
      requiredOutputs: ['totals per region'],
      risks: [],
      acceptanceCriteria: [
        {
          id: 'groups',
          description: 'Totals add up',
          checkType: 'recompute',
          check: 'breakdown_sums',
          checkParams: '{"step":"breakdown","group":"region","value":"revenue"}',
        },
      ],
      workflow: [
        {
          id: 'breakdown',
          description: 'Total revenue per region',
          agent: 'analysis-agent',
          dependsOn: [],
          recipe: 'breakdown',
          recipeParams: '{"group":"region","value":"revenue"}',
          capability: '',
          tool: '',
          toolArgs: '',
        },
      ],
      missingCapabilities: [],
      candidateWorkspaces: ['data-analysis'],
    };
    const { client, calls } = fakeClient({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 't', name: 'submit_task_specification', input: draft }],
    });
    const planner = new ModelPlanner(new StructuredModel(META, client));
    expect(planner.name).toBe('muse-spark-1.3');
    const out = await planner.propose({ request: 'Which regions drive revenue?', datasets: [] });
    const spec = TaskSpec.parse(out.draft);
    expect(spec.workflow[0]?.recipe).toEqual({
      name: 'breakdown',
      params: { group: 'region', value: 'revenue' },
    });
    expect(out.usage).toEqual({ inputTokens: 10, outputTokens: 20 });
    expect(calls[0]?.api).toBe('messages.create');
  });

  it('keeps the native structured-output path for Claude', async () => {
    const { client, calls } = fakeClient({
      stop_reason: 'end_turn',
      parsed_output: { tasks: [{ title: 'A', request: 'Q?', dependsOn: [], useResultOf: null }] },
      content: [],
    });
    const tasks = await new ModelProjectPlanner(new StructuredModel(CLAUDE, client)).propose('Q?', {
      files: [],
      maxTasks: 5,
    });
    expect(tasks).toEqual([{ title: 'A', request: 'Q?', dependsOn: [] }]);
    expect(calls[0]?.api).toBe('beta.messages.parse');
    expect(calls[0]?.params.betas).toEqual(['server-side-fallback-2026-07-01']);
  });
});
