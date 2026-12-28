import { readInput } from '../lab/params.ts';
import { z } from 'zod';
import { ProjectBrief, TeamMember, type BotView, type ChatCard } from '@reality/schemas';
import type { ToolOutcome } from '../chat/tools.ts';
import type { ToolSpec } from '../chat/model.ts';
import type { Chat, ChatStore } from '../chat/store.ts';
import { normalizeDomain, type BotComputers } from '../computer/computers.ts';
import { describeCheck, TeamError, weakCheck, type TeamService } from './team.ts';
import { expertByKey } from './experts.ts';
import { MAX_RESEARCHERS, withResearch, type ResearchState } from './research.ts';
import { briefLines, hiredBrief } from './brief.ts';
import type { Evidence } from '../verification/criteria.ts';
import type { ExpertForge } from './forge.ts';

/**
 * A team is as big as its job: this only stops a runaway proposal, it is no size a job should
 * aim for.
 */
export const MAX_TEAM = 30;

/**
 * A proposal with ready experts filled in: their field, character, tools and default check,
 * under the name and role the lead gives (or the expert's own).
 */
export function withExperts(input: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(input.members)) return input;
  return {
    ...input,
    members: input.members.map((raw: unknown) => {
      const m = (raw ?? {}) as Record<string, unknown>;
      if (typeof m.expert !== 'string') return m;
      const t = expertByKey(m.expert);
      // A key that names nothing is dropped: the specialist is forged for its job instead.
      if (!t) {
        const rest = { ...m };
        delete rest.expert;
        return rest;
      }
      const own = typeof m.setup === 'string' && m.setup.trim() ? m.setup.trim() : '';
      return {
        ...m,
        name: typeof m.name === 'string' && m.name.trim() ? m.name : t.name,
        role: typeof m.role === 'string' ? m.role : t.role,
        personality:
          typeof m.personality === 'string' && m.personality.trim() ? m.personality : t.personality,
        expertise: t.expertise,
        setup: own ? `${t.setup} && ${own}` : t.setup,
        domains: [
          ...new Set([...t.domains, ...(Array.isArray(m.domains) ? (m.domains as string[]) : [])]),
        ],
        check: m.check ?? t.check,
      };
    }),
  };
}

/**
 * What is wrong with who builds on whom in a proposal, or null: every name is a teammate in
 * it, nobody waits for itself, and there is no circle (that would wait forever).
 */
export function dependencyProblem(members: { name: string; after?: string[] }[]): string | null {
  const key = (n: string) => n.trim().replace(/^@/, '').toLowerCase();
  const names = new Map(members.map((m) => [key(m.name), m]));
  for (const m of members) {
    for (const a of m.after ?? []) {
      if (key(a) === key(m.name)) return `${m.name} cannot build on its own work.`;
      if (!names.has(key(a))) {
        return `${m.name} builds on "${a}", who is not in this proposal. Name teammates of this team only.`;
      }
    }
  }
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (k: string, path: string[]): string | null => {
    if (state.get(k) === 'done') return null;
    if (state.get(k) === 'visiting') return [...path, k].join(' → ');
    state.set(k, 'visiting');
    for (const a of names.get(k)?.after ?? []) {
      const loop = visit(key(a), [...path, k]);
      if (loop) return loop;
    }
    state.set(k, 'done');
    return null;
  };
  for (const k of names.keys()) {
    const loop = visit(k, []);
    if (loop)
      return `These teammates wait for each other in a circle (${loop}); nobody could start.`;
  }
  return null;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const CHECK_SCHEMA = {
  type: 'object',
  description:
    'How code decides the job is done. Prefer command or file: {"type":"command","command":"python3 test_engine.py"} (exit 0 = done), {"type":"file","path":"report.md","contains":"Thrust"}, {"type":"task"} (a lab task or bench experiment of the bot passes verification), {"type":"part"} (for whoever builds slots of the sketch: its parts went in, every proof passed), {"type":"review","command":"grep -c ^ATOM ~/workspace/1TCA.pdb"} (the user judges, but only after the command passed; for taste). Every check needs something code runs: a review without a command is refused. Make the command test the result itself from the raw file (count, parse, recompute), not only that a file exists. When it passes, Reality runs it once more with the data files written for the job emptied: a check that still passes does not test the work, and the contract is not met.',
  properties: {
    type: { type: 'string', enum: ['command', 'file', 'task', 'part', 'review'] },
    command: { type: 'string' },
    path: { type: 'string' },
    contains: { type: 'string' },
  },
  required: ['type'],
};

const points = (description: string) => ({
  type: 'array',
  items: { type: 'string' },
  maxItems: 8,
  description,
});

/** How a senior professional in the specialist's field works: its expert profile. */
export const EXPERTISE_SCHEMA = {
  ...obj(
    {
      field: {
        type: 'string',
        description:
          'The field, as specific as a job title: "power electronics engineer (motor drives)", not "engineer"',
      },
      methods: points(
        'Methods, standards and rules of thumb this field uses, by name (e.g. "IPC-2221 trace widths", "Kaplan-Meier with log-rank test", "Eurocode 3")',
      ),
      qualityBar: points(
        'What good work in this field must show; a senior reviewer checks each point (e.g. "every load case has a safety factor ≥ 1.5")',
      ),
      pitfalls: points(
        'Mistakes people in this field typically make, concrete (e.g. "forgetting thermal relief on ground pads")',
      ),
      sanityChecks: points(
        'Plausibility checks with numbers before a result is trusted (e.g. "a 10 cm steel beam deflects millimetres, not metres")',
      ),
      tools: points(
        'Programs, libraries and data sources professionals use (e.g. "KiCad", "lifelines", "PDB")',
      ),
    },
    ['field', 'methods', 'qualityBar', 'pitfalls', 'sanityChecks', 'tools'],
  ),
  description:
    "The specialist's expert profile: how a senior professional in exactly this field works. Concrete and named, never generic adjectives; it is the specialist's quality bar for its own work. A rehired bot keeps the profile it has.",
};

/** Tools only the lead has. */
export const LEAD_TOOLS: ToolSpec[] = [
  {
    name: 'propose_team',
    description:
      'Proposes specialists for a job the user gave you, with the project brief: what it is for, when it is done (values a checked lab task reports, with their ranges), its limits and your assumptions. When the person is here, ask first (ask_user) what is theirs to decide, then write the brief from their answers. The user hires the team and confirms the brief once with a card; then every specialist works under a contract that code checks. One specialist per part of the job that stands on its own: one when one is enough, ten when the job has ten parts; each with one clear deliverable on its own computer. Reality forges each specialist for its job: name the job precisely (mission, deliverable, check); a sketch of its expertise is welcome but not needed. Reuse resting bots with a good record (see team_status) via reuseBotId. A team that builds something researches first: a researcher writes the dossier (real designs of this kind with their figures, requirements, key numbers with sources, risks, safety and permits) and every engineer builds on it. For a thing that starts as a sketch that is a team of its own, before the sketch: before_sketch true, researchers only.',
    input_schema: obj(
      {
        goal: { type: 'string', description: 'The job in one sentence' },
        before_sketch: {
          type: 'boolean',
          description:
            'True for the researchers who find out what is known before you draw the sketch, as many as the thing has fields that have little to do with each other: one for a sensor in a case, about two for a drone, about four for a rocket. Each looks into one field (real things of this kind with their figures; what drives the design; what can hurt someone and what the law asks); the last, after the others, confirms their numbers in other sources and writes the dossier. Reality sets their checks.',
        },
        no_sketch: {
          type: 'string',
          description:
            'Only when several engineers work here but nothing of theirs is put together into one thing (software, separate parts, calculations): why no sketch is needed, in one sentence. The person reads it on the card. A device, machine or vehicle always needs its sketch.',
        },
        members: {
          type: 'array',
          items: obj(
            {
              name: {
                type: 'string',
                description:
                  'A short first name that is not already in the team (team_status lists everyone); never add a number to an existing name',
              },
              role: {
                type: 'string',
                enum: ['analyst', 'researcher', 'engineer', 'reviewer', 'lead'],
              },
              reuseBotId: { type: 'string' },
              mission: { type: 'string', description: 'What it does, 1–3 sentences' },
              deliverable: { type: 'string', description: 'The concrete result' },
              check: CHECK_SCHEMA,
              budgetMinutes: { type: 'integer', description: '5–1440' },
              domains: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Web sites it will read or fetch from, e.g. wikipedia.org, nasa.gov, a maker of the parts. Name all you can think of: they are allowed with this one card, and each one missing asks the person again.',
              },
              setup: {
                type: 'string',
                description: 'Shell command preparing its computer, e.g. pip install cadquery',
              },
              expertise: EXPERTISE_SCHEMA,
              personality: {
                type: 'string',
                description:
                  'Its character in one or two sentences: how it talks and works with others (dry and exact, warm and curious, blunt and fast). Every teammate a different one.',
              },
              after: {
                type: 'array',
                items: { type: 'string' },
                maxItems: 6,
                description:
                  'Names of teammates in this proposal whose results this work builds on (e.g. the mass budget after the CAD model, firmware after the board). It starts on their real result once their contracts are met, and is handed it in the room.',
              },
            },
            // The expertise is forged for the job; the lead names the job.
            ['name', 'role', 'mission', 'deliverable', 'check', 'budgetMinutes'],
          ),
        },
        brief: obj(
          {
            purpose: {
              type: 'string',
              description:
                'What the person wants it for, in their words (e.g. a rocket that flies well, for a portfolio)',
            },
            done: {
              type: 'array',
              maxItems: 10,
              description:
                'When it is done: each a value a checked lab task reports, with the range it must reach (stability_cal min 1 max 2; apogee_m target 800 tolerancePercent 10). These are what the team is judged by. Give [] when nothing here is measured in the lab (software, a text, a calculation): then the check of each contract decides, so make those checks strict.',
              items: obj(
                {
                  field: {
                    type: 'string',
                    description: 'The result value, as the lab task names it',
                  },
                  min: { type: 'number' },
                  max: { type: 'number' },
                  target: { type: 'number' },
                  tolerancePercent: { type: 'number' },
                  note: { type: 'string', description: "What it means, in the person's words" },
                },
                ['field', 'note'],
              ),
            },
            limits: {
              type: 'array',
              items: { type: 'string' },
              description: 'What the work must stay within (budget, size, rules, tools at hand)',
            },
            assumptions: {
              type: 'array',
              items: { type: 'string' },
              description: 'What you chose where the person left it open',
            },
          },
          ['purpose', 'done'],
        ),
      },
      ['goal', 'members'],
    ),
  },
  {
    name: 'team_status',
    description:
      "Shows the contracts in this chat (who, what, deadline, status as judged by code), everyone you could hire with their record, and the team's saved skills.",
    input_schema: obj({}),
  },
  {
    name: 'release_bot',
    description:
      'Lets a specialist go when its job is done or no longer needed: it rests with its record and can be hired again.',
    input_schema: obj({ name: { type: 'string' } }, ['name']),
  },
];

/** For a specialist with an open contract. */
export const SUBMIT_TOOL: ToolSpec = {
  name: 'submit_work',
  description:
    "Hands in your deliverable. Code runs your contract's check; only that decides whether you are done. Submit when you believe the check passes and you reviewed your work against your quality bar.",
  input_schema: obj(
    {
      summary: { type: 'string', description: 'What you did and where the result is' },
      selfReview: {
        type: 'string',
        description:
          'Your review as a senior in your field: each point of your quality bar, what you checked and how (with the numbers a tool gave), your plausibility checks, and what is still weak. The lead and the person read it.',
      },
    },
    ['summary', 'selfReview'],
  ),
};

/** For everyone with a computer: reusable scripts the team keeps. */
export const SKILL_TOOLS: ToolSpec[] = [
  {
    name: 'save_skill',
    description:
      'Saves a script from your computer as a team skill, so you and others can reuse what worked (e.g. a converter, a test harness).',
    input_schema: obj(
      {
        name: { type: 'string', description: 'lowercase-with-dashes' },
        description: { type: 'string', description: 'What it does and how to run it' },
        path: { type: 'string', description: 'The script on your computer' },
      },
      ['name', 'description', 'path'],
    ),
  },
  {
    name: 'use_skill',
    description:
      'Puts a saved team skill onto your computer (in ~/workspace/skills/) and tells you how to run it.',
    input_schema: obj({ name: { type: 'string' } }, ['name']),
  },
];

export const TEAM_PRESENCE: Record<string, ['working' | 'searching' | 'reading', string]> = {
  propose_team: ['working', 'puts a team together'],
  team_status: ['reading', 'checks the team'],
  release_bot: ['working', 'releases a teammate'],
  submit_work: ['working', 'hands in its work'],
  save_skill: ['working', 'saves a skill'],
  use_skill: ['working', 'loads a skill'],
};

export interface TeamToolDeps {
  team: TeamService;
  store: ChatStore;
  computers: BotComputers | null;
  /** Makes each specialist for its job; without one the lead's own sketch is used. */
  forge?: ExpertForge | null;
  /** What Reality's checks found wrong in this person's earlier work. */
  lessons?: (ownerId: string | null) => Promise<string[]>;
  /** The room's checked lab results, against which the brief is judged. */
  evidence?: (chatId: string) => Promise<Evidence[]>;
  /** Where the room's research before the sketch stands. */
  research?: (chatId: string) => Promise<ResearchState>;
  /** The room's sketch, if it has one: nobody builds to one the person has not approved. */
  sketch?: (chatId: string) => Promise<{ version: number; status: string } | null>;
}

/** Whether a mission or deliverable names work, not a placeholder ("none", "not needed", "-"). */
export const realJob = (text: string) => {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, '');
  return (
    t.length >= 4 &&
    !/^(none|n\/a|na|tbd|nothing|not needed|not required|unused|placeholder|-+)$/.test(t)
  );
};

const str = (v: unknown, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * Forges every new specialist for its job, all at once. A rehired bot keeps the profile it has
 * (with the lessons that belong to it). When the forge fails, the lead's own sketch stands: a
 * proposal is never lost to a model error.
 */
export async function forgeTeam(
  deps: TeamToolDeps,
  ownerId: string | null,
  goal: string,
  members: TeamMember[],
  roster: BotView[],
): Promise<TeamMember[]> {
  const forge = deps.forge;
  if (!forge) return members;
  const [lessons, experience] = await Promise.all([
    deps.lessons ? deps.lessons(ownerId).catch(() => []) : Promise.resolve([]),
    deps.team.experience(ownerId).catch(() => []),
  ]);
  return Promise.all(
    members.map(async (m) => {
      const kept = m.reuseBotId ? roster.find((b) => b.id === m.reuseBotId)?.expertise : undefined;
      if (kept || m.expert) return m;
      try {
        const expertise = await forge.forge({
          goal,
          member: m,
          draft: m.expertise,
          lessons,
          experience,
        });
        return { ...m, expertise };
      } catch {
        return m;
      }
    }),
  );
}

/** Runs a team tool; undefined when the name is not one. */
export async function teamTool(
  deps: TeamToolDeps,
  /** away: a mission runs and the person is not there to confirm a brief. */
  ctx: { chat: Chat; bot: BotView; team: BotView[]; away?: boolean },
  name: string,
  input: Record<string, unknown>,
): Promise<ToolOutcome | undefined> {
  const { chat, bot } = ctx;
  const card = (c: ChatCard) => deps.store.add(chat.id, { role: 'card', botId: bot.id, card: c });
  try {
    switch (name) {
      case 'propose_team': {
        if (!bot.isMain) return { text: 'Only the lead hires.', isError: true };
        const parsed = readInput(
          z.object({
            goal: z.string().trim().min(1).max(1000),
            members: z.array(TeamMember).min(1).max(MAX_TEAM),
          }),
          withExperts(input),
        );
        if (!parsed.data) {
          return {
            text: `Invalid team, nobody was hired:\n${parsed.why}`,
            isError: true,
          };
        }
        const beforeSketch = input.before_sketch === true && !!deps.computers;
        if (beforeSketch && parsed.data.members.some((m) => m.role !== 'researcher')) {
          return {
            text: 'Before the sketch only researchers work: who builds and who reviews is hired once the person has approved the sketch. Propose the researchers alone.',
            isError: true,
          };
        }
        if (beforeSketch && parsed.data.members.length > MAX_RESEARCHERS) {
          return {
            text: `At most ${MAX_RESEARCHERS} researchers: put fields that belong together into one.`,
            isError: true,
          };
        }
        const research = (await deps.research?.(chat.id)) ?? 'none';
        if (research === 'open') {
          return {
            text: 'The research is still under way. Wait for the dossier: you are woken when it is there.',
            isError: true,
          };
        }
        const sketch = await deps.sketch?.(chat.id);
        if (!beforeSketch && sketch && sketch.status !== 'approved') {
          return {
            text: `Nobody builds before the sketch is approved, and version ${sketch.version} is not: ${sketch.status === 'waiting' ? 'the person has it before them, wait for their answer.' : 'finish it and propose_sketch.'}`,
            isError: true,
          };
        }
        // Several who build make one thing: without a sketch nobody knows whose part goes where.
        // Only the lead can tell that their work is not put together, and it says so to the person.
        const apart = str(input.no_sketch, 150).trim();
        const builders = new Set(
          [...ctx.team, ...parsed.data.members]
            .filter((m) => m.role === 'engineer')
            .map((m) => m.name.trim().toLowerCase()),
        );
        if (
          deps.sketch &&
          !sketch &&
          builders.size > 1 &&
          parsed.data.members.some((m) => m.role === 'engineer') &&
          !realJob(apart)
        ) {
          return {
            text: `Several engineers build here and there is no sketch, so nobody knows whose part goes where. ${deps.computers && research === 'none' ? 'First the research (propose_team with before_sketch true, researchers only), then write_sketch and propose_sketch' : 'First write_sketch and propose_sketch'}; propose who builds once it is approved. Only when their work is never put together into one thing (software, separate parts), propose again with no_sketch and the reason.`,
            isError: true,
          };
        }
        // The person is here: nobody builds before the brief says what it is for and when it is
        // done. In a mission the person is away and its criteria are the brief.
        // The one the person confirmed with the researchers holds for those who build as well.
        const hired = (await deps.store.cards(chat.id, 'team')).findLast(
          (m) => m.card?.kind === 'team' && m.card.status === 'hired',
        )?.card;
        const agreed =
          hired?.kind === 'team' && hired.members.every((m) => m.role === 'researcher')
            ? hired.brief
            : undefined;
        const brief =
          input.brief === undefined && !agreed
            ? undefined
            : ProjectBrief.safeParse(input.brief ?? agreed);
        if (brief && !brief.success) {
          return {
            text: `The brief is not complete: ${brief.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}. Each "done" item is a value a checked lab task reports, with min, max or target.`,
            isError: true,
          };
        }
        // What the lab can measure is judged by its numbers; only other work goes without.
        if (
          brief &&
          !brief.data.done.length &&
          (beforeSketch ||
            parsed.data.members.some((m) => m.check.type === 'part' || m.check.type === 'task'))
        ) {
          return {
            text: 'The brief names nothing under done, but this work is measured in the lab. Say when it is done: values a checked lab task reports, with min, max or target.',
            isError: true,
          };
        }
        if (!brief && !ctx.away) {
          return {
            text: 'First the project brief. Ask the person what is theirs to decide (ask_user: what it is for, how big or how good, limits such as budget or rules), then propose the team again with brief: purpose, done (values a checked lab task reports, with their ranges; [] when nothing here is measured in the lab), limits and your assumptions.',
            isError: true,
          };
        }
        // A team that builds researches first: a researcher writes the dossier with sources,
        // and the engineers start on it instead of on what the model half remembers.
        // Research happens on a computer (its browser, its library); without one there is none.
        if (deps.computers) {
          parsed.data.members = withResearch(parsed.data.goal, parsed.data.members, {
            beforeSketch,
            state: research,
          });
        }
        if (parsed.data.members.length > MAX_TEAM) {
          return { text: `A team has at most ${MAX_TEAM} members.`, isError: true };
        }
        // A lead once hired a member with the mission "Not needed" and the deliverable "none":
        // a seat in the team that costs a forge, a computer and turns, and does nothing.
        const idle = parsed.data.members.filter(
          (m) => !realJob(m.mission) || !realJob(m.deliverable),
        );
        if (idle.length) {
          return {
            text: `${idle.map((m) => m.name).join(', ')} ${idle.length === 1 ? 'has' : 'have'} no real job (mission and deliverable must say what is made). Leave out who is not needed; the team is as large as the job has parts.`,
            isError: true,
          };
        }
        // Nobody's work counts on its word alone: a person may judge taste, but after code.
        // Without computers there is nowhere to run a command, and the person is all there is.
        const unchecked = deps.computers
          ? parsed.data.members.filter((m) => m.check.type === 'review' && !m.check.command)
          : [];
        if (unchecked.length) {
          return {
            text: `Every contract needs a check that code runs. Give ${unchecked.map((m) => m.name).join(', ')} a command (alone or with the review), one that tests the result from the raw file.`,
            isError: true,
          };
        }
        // A check that only finds the file passes empty or wrong work.
        const weak = parsed.data.members
          .map((m) => ({ m, why: weakCheck(m.check) }))
          .filter((x) => x.why);
        if (weak.length) {
          return {
            text: `These checks prove nothing about the work: ${weak.map((x) => `${x.m.name} (${x.why})`).join(', ')}. Give each a check that tests the result itself from the raw file: parse it, count what must be in it, recompute a number, run its tests (e.g. python3 check_board.py, grep -c "(footprint" board.kicad_pcb, pytest).`,
            isError: true,
          };
        }
        const order = dependencyProblem(parsed.data.members);
        if (order) return { text: order, isError: true };
        const roster = await deps.team.roster(chat.ownerId);
        const sketched = parsed.data.members.map((m) => ({
          ...m,
          domains: m.domains.map((d) => normalizeDomain(d)).filter((d): d is string => Boolean(d)),
          // Only a resting bot of this person can be hired again.
          ...(m.reuseBotId && roster.some((b) => b.id === m.reuseBotId && b.resting)
            ? {}
            : { reuseBotId: undefined }),
        }));
        const members = await forgeTeam(deps, chat.ownerId, parsed.data.goal, sketched, roster);
        // A new proposal replaces one still open: two Hire buttons, one of them half a team,
        // left the person to guess which was meant.
        for (const m of await deps.store.cards(chat.id, 'team')) {
          if (m.card?.kind === 'team' && m.card.status === 'open') {
            await deps.store.setCard(m.id, { ...m.card, status: 'declined' });
          }
        }
        await card({
          kind: 'team',
          goal: parsed.data.goal,
          members,
          ...(brief?.success
            ? {
                brief:
                  apart && !sketch
                    ? {
                        ...brief.data,
                        assumptions: [`No sketch: ${apart}`, ...brief.data.assumptions.slice(0, 9)],
                      }
                    : brief.data,
              }
            : {}),
          status: 'open',
        });
        return {
          text: 'Proposed. The user decides with the team card; wait for it.',
          waiting: true,
        };
      }

      case 'team_status': {
        const contracts = await deps.team.forChat(chat.id);
        const roster = await deps.team.roster(chat.ownerId);
        const skills = await deps.team.skills(chat.ownerId);
        const name = (id: string) => roster.find((b) => b.id === id)?.name ?? id;
        const brief = hiredBrief(await deps.store.cards(chat.id, 'team'));
        const evidence = brief && deps.evidence ? await deps.evidence(chat.id).catch(() => []) : [];
        return {
          text: [
            ...(brief ? briefLines(brief, evidence) : []),
            'Contracts here:',
            ...(contracts.length
              ? contracts.map(
                  (c) =>
                    `- ${name(c.botId)}: ${c.deliverable} — ${c.status}${c.evidence ? ` (${c.evidence})` : ''}${c.after.length ? `; builds on ${c.after.map(name).join(', ')}` : ''}; check: ${describeCheck(c.check)}; deadline ${c.deadline}`,
                )
              : ['- none']),
            'People you could hire (id, role and field, record met/failed, state). Rehire the expert whose field fits: it brings its lessons from earlier jobs.',
            ...(roster.length
              ? roster.map(
                  (b) =>
                    `- ${b.name} (${b.id}, ${b.role}${b.expertise ? `: ${b.expertise.field}` : ''}, ${b.record.met}/${b.record.failed}, ${b.resting ? 'resting' : 'on a job'})`,
                )
              : ['- nobody yet']),
            'Team skills:',
            ...(skills.length
              ? skills.map((s) => `- ${s.name}: ${s.description} (used ${s.uses}×)`)
              : ['- none yet']),
          ].join('\n'),
        };
      }

      case 'release_bot': {
        if (!bot.isMain) return { text: 'Only the lead releases teammates.', isError: true };
        const target = ctx.team.find(
          (b) =>
            b.name.toLowerCase() === str(input.name, 60).trim().toLowerCase().replace(/^@/, ''),
        );
        if (!target || target.isMain) return { text: 'No such teammate here.', isError: true };
        await deps.team.release(chat, target.id);
        return { text: `${target.name} is resting now.` };
      }

      case 'submit_work':
        // A specialist hands in work done with the equipment of its field, not before it has any.
        // Read again: a bot that finished its onboarding in this turn was still refused.
        if (bot.onboarded === false && !(await deps.team.onboarded(bot.id))) {
          return {
            text: 'Equip yourself first: get what your field needs, then finish_onboarding, then do the job and submit it.',
            isError: true,
          };
        }
        {
          const out = await deps.team.submit(
            chat,
            bot,
            str(input.summary, 2000),
            str(input.selfReview, 4000),
          );
          // The work goes on in the room: whoever builds on it, and the reviewer, are named there.
          for (const h of out.handovers) {
            await deps.store.add(chat.id, { role: 'system', text: h.text });
          }
          return {
            text: out.text,
            ...(out.handovers.length ? { handoff: out.handovers.map((h) => h.botId) } : {}),
          };
        }

      case 'save_skill': {
        if (!deps.computers) return { text: 'No computer here.', isError: true };
        const path = str(input.path, 500);
        const code = await deps.computers.readFile(bot.id, path);
        const filename = path.split('/').pop() || 'skill.sh';
        await deps.team.saveSkill(
          chat.ownerId,
          bot,
          str(input.name, 60),
          str(input.description, 300),
          filename,
          code,
        );
        return { text: `Saved skill "${str(input.name, 60)}" for the whole team.` };
      }

      case 'use_skill': {
        if (!deps.computers) return { text: 'No computer here.', isError: true };
        const skill = await deps.team.skillCode(chat.ownerId, str(input.name, 60));
        if (!skill) return { text: 'No such skill. Use team_status to list them.', isError: true };
        const path = `skills/${skill.filename}`;
        await deps.computers.writeFile(bot.id, path, skill.code);
        return { text: `Put it at ~/workspace/${path}. Read it, then run it.` };
      }
    }
  } catch (err) {
    if (err instanceof TeamError) return { text: err.message, isError: true };
    throw err;
  }
  return undefined;
}
