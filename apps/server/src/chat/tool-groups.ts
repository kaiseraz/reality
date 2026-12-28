import type { ToolSpec } from './model.ts';

/**
 * Tools a bot seldom needs, by the job they are for. Every tool's description is read again on
 * every step, and all of them together are longer than most jobs: these wait behind one short
 * tool that brings a whole group, and only the groups a job needs are paid for. Nothing is taken
 * away: a tool called by its name without asking first runs as well.
 */
const GROUPS: Record<string, { about: string; tools: string[] }> = {
  experiments: {
    about:
      'plan and run an experiment that answers a question with a number, and fetch, calibrate, probe or offer the programs that measure',
    tools: [
      'plan_experiment',
      'run_experiment',
      'fetch_instrument',
      'calibrate_instrument',
      'probe_instrument',
      'offer_instrument',
      'list_instruments',
    ],
  },
  boards: {
    about: 'check a KiCad board file again, and propose, review or list the design rules of a chip',
    tools: ['recheck_board', 'propose_chip_rules', 'review_chip_rules', 'list_chip_rules'],
  },
  team: {
    about:
      'hire specialists (propose_team) or release one, and write the sketch of something made of several parts (write_sketch)',
    tools: ['propose_team', 'release_bot', 'write_sketch'],
  },
  servers: {
    about: 'get a tool server for an outside service or data source, and call its tools',
    tools: ['get_mcp_server', 'mcp_tools', 'mcp_call', 'mcp_allow'],
  },
  routines: {
    about: 'set up, list or stop work that repeats by itself',
    tools: ['create_routine', 'list_routines', 'stop_routine'],
  },
  data: {
    about:
      'have a data question planned, run and checked independently (analyze_data), run Python in the sandbox, get a Python library for it',
    tools: ['analyze_data', 'run_python', 'get_library'],
  },
  sharing: {
    about:
      'turn a script into a tool of your own, share a tool with the team, prove a skill against a source, save a written method, get a skill',
    tools: ['register_tool', 'share_tool', 'prove_skill', 'save_skill', 'get_skill'],
  },
};

export const MORE_TOOLS = 'more_tools';

/**
 * The tools of a turn with the seldom ones put off, and the one that brings them. `now` names
 * groups the turn needs from the start (a team at work, a tool server in use).
 */
export function putOff(tools: ToolSpec[], now: readonly string[] = []): ToolSpec[] {
  const here = new Set(tools.map((t) => t.name));
  const groups = Object.entries(GROUPS)
    .filter(([id]) => !now.includes(id))
    .map(([id, g]) => ({ id, about: g.about, tools: g.tools.filter((n) => here.has(n)) }))
    .filter((g) => g.tools.length);
  if (!groups.length) return tools;
  const later = new Set(groups.flatMap((g) => g.tools));
  return [
    ...tools.filter((t) => !later.has(t.name)),
    {
      name: MORE_TOOLS,
      description: `Brings more tools, by group. They are yours like all others, only not shown yet: call this as soon as a job needs one, with every group it needs at once, and use them in the next step. Never say you cannot do something these cover.\n${groups
        .map((g) => `- ${g.id}: ${g.about} (${g.tools.join(', ')})`)
        .join('\n')}`,
      input_schema: {
        type: 'object',
        properties: {
          groups: {
            type: 'array',
            items: { type: 'string', enum: groups.map((g) => g.id) },
            minItems: 1,
          },
        },
        required: ['groups'],
      },
    },
    ...tools.filter((t) => later.has(t.name)).map((t) => ({ ...t, later: true })),
  ];
}

/** The put-off tools that were asked for, by group or by a tool's own name. */
export function brought(tools: readonly ToolSpec[], asked: unknown): string[] {
  const list = (Array.isArray(asked) ? asked : [asked]).map((x) => String(x).trim().toLowerCase());
  const names = new Set(list.flatMap((x) => GROUPS[x]?.tools ?? [x]));
  return tools.filter((t) => t.later && names.has(t.name)).map((t) => t.name);
}
