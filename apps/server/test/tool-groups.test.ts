import { describe, expect, it } from 'vitest';
import { SdkAgentModel, type AgentMessage, type ToolSpec } from '../src/chat/model.ts';
import { brought, MORE_TOOLS, putOff } from '../src/chat/tool-groups.ts';
import { TOOLS } from '../src/chat/tools.ts';
import { LEAD_TOOLS, SKILL_TOOLS } from '../src/team/tools.ts';

const ALL = [...TOOLS, ...LEAD_TOOLS, ...SKILL_TOOLS];
const names = (tools: ToolSpec[]) => tools.map((t) => t.name);
const shownSize = (tools: ToolSpec[]) => JSON.stringify(tools.filter((t) => !t.later)).length;

describe('tools a job seldom needs', () => {
  it('wait behind one short tool; none is lost, and what every job needs is there', () => {
    const tools = putOff(ALL);
    expect(
      names(tools)
        .filter((n) => n !== MORE_TOOLS)
        .sort(),
    ).toEqual(names(ALL).sort());
    const now = names(tools.filter((t) => !t.later));
    expect(now).toEqual(
      expect.arrayContaining([
        MORE_TOOLS,
        'computer_run',
        'computer_browse',
        'search_web',
        'computer_input',
        'choose_tools',
        'run_simulation',
        'check_work',
        'equip',
      ]),
    );
    expect(now).not.toContain('plan_experiment');
    expect(shownSize(tools)).toBeLessThan(0.65 * shownSize(ALL));
    // Every one that waits is named where the bot looks.
    const said = tools.find((t) => t.name === MORE_TOOLS)?.description ?? '';
    for (const t of tools) if (t.later) expect(said).toContain(t.name);
  });

  it('come by group or by name, and only those that are there', () => {
    const tools = putOff(ALL);
    expect(brought(tools, ['routines'])).toEqual([
      'create_routine',
      'list_routines',
      'stop_routine',
    ]);
    expect(brought(tools, 'plan_experiment')).toEqual(['plan_experiment']);
    expect(brought(tools, ['nothing'])).toEqual([]);
    expect(brought(tools, undefined)).toEqual([]);
    expect(names(putOff(ALL, ['team']).filter((t) => !t.later))).toContain('propose_team');
  });

  const talk = (): AgentMessage[] => [
    { role: 'user', content: 'Go' },
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 't1', name: MORE_TOOLS, input: { groups: ['data'] } }],
    },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 't1',
          content: [{ type: 'tool_reference', tool_name: 'run_python' }],
        },
      ],
    },
  ];
  type Sent = { tools: Record<string, unknown>[]; messages: unknown };
  const claude = (provider: 'anthropic' | 'kimi', refuse?: (r: Sent) => boolean) => {
    const sent: Sent[] = [];
    const model = new SdkAgentModel({ provider, model: 'claude-sonnet-5-6', apiKey: 'k' });
    (model as unknown as { client: unknown }).client = {
      messages: {
        create: async (req: Sent) => {
          sent.push(structuredClone(req));
          if (refuse?.(req)) throw new Error('400 tools.3: defer_loading is not supported');
          return {
            model: 'm',
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
            content: [{ type: 'text', text: 'ok' }],
          };
        },
      },
    };
    return { model, sent };
  };

  it('go to Claude marked as put off, and the cache marker sits on the last one shown', async () => {
    const { model, sent } = claude('anthropic');
    await model.turn({ system: 's', messages: talk(), tools: putOff(ALL) });
    const tools = sent[0]!.tools;
    expect(tools.filter((t) => t.defer_loading && t.cache_control)).toEqual([]);
    expect(tools.filter((t) => t.cache_control).map((t) => t.name)).toEqual([MORE_TOOLS]);
    expect(tools.some((t) => 'later' in t)).toBe(false);
    expect(JSON.stringify(sent[0]!.messages)).toContain('tool_reference');
  });

  it('are all shown at once where putting off is refused, and the step still goes through', async () => {
    const { model, sent } = claude('anthropic', (r) => r.tools.some((t) => t.defer_loading));
    const res = await model.turn({ system: 's', messages: talk(), tools: putOff(ALL) });
    expect(res.stop).toBe('end');
    expect(model.putsOff).toBe(false);
    expect(JSON.stringify(sent[1])).not.toMatch(/defer_loading|tool_reference|"later"/);
    expect(JSON.stringify(sent[1]!.messages)).toContain('Ready to use: run_python.');
    expect(claude('kimi').model.putsOff).toBe(false);
  });
});
