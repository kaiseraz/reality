import { z } from 'zod';
import { Id, Timestamp } from './common.ts';
import { TaskStatus } from './events.ts';

/**
 * Bots: named, persistent team members (in the spirit of Grok Bot, adapted from Astra).
 * Each bot works on one task at a time. Its status follows from its tasks; nothing about a
 * bot can approve or run anything by itself. The role describes what it is for.
 */
export const BotRole = z.enum(['analyst', 'researcher', 'engineer', 'reviewer', 'lead']);
export type BotRole = z.infer<typeof BotRole>;

/** The shape of a bot's animated figure. */
export const BotFigure = z.enum(['orb', 'cube', 'pill', 'cloud']);
export type BotFigure = z.infer<typeof BotFigure>;

const Points = z.array(z.string().trim().min(1).max(300)).max(8).default([]);

/**
 * What makes a specialist an expert rather than a name: how a senior professional in its
 * field works. The lead writes it when it hires; it stays with the bot from job to job and
 * is its quality bar when it reviews its own work.
 */
export const Expertise = z.object({
  /** The field, as specific as a job title: "structural engineer for steel frames". */
  field: z.string().trim().min(1).max(120),
  /** Methods, standards and rules of thumb the field uses (name them: "Eurocode 3", "ANOVA"). */
  methods: Points,
  /** What good work in this field looks like: the quality bar a reviewer applies. */
  qualityBar: Points,
  /** Mistakes people in this field make, and that this bot watches for. */
  pitfalls: Points,
  /** Plausibility checks before a number is trusted (orders of magnitude, units, limits). */
  sanityChecks: Points,
  /** Programs, libraries and data sources professionals in this field use. */
  tools: Points,
});
export type Expertise = z.infer<typeof Expertise>;

/** Something a bot learned in a job, kept across all its later jobs. */
export const BotLesson = z.object({
  id: z.number().int(),
  /** lesson: written by the bot; outcome: how a contract ended, written by code. */
  kind: z.enum(['lesson', 'outcome']),
  text: z.string(),
  createdAt: Timestamp,
});
export type BotLesson = z.infer<typeof BotLesson>;

/**
 * How much a bot fetches on its own. balanced: whatever runs only on its own computer and
 * passes the checks; new domains and tool servers ask the person once. autonomous: those too;
 * keys, costs and anything that failed a check still ask.
 */
export const BotAutonomy = z.enum(['balanced', 'autonomous']);
export type BotAutonomy = z.infer<typeof BotAutonomy>;

/** Something a bot fetched for its work, and what a test showed. */
export const EquipmentItem = z.object({
  kind: z.enum(['package', 'server', 'domain']),
  /** apt, pip, npm, conda, git; mcp for a tool server; web for a domain. */
  manager: z.string(),
  name: z.string(),
  version: z.string().nullable(),
  /** What it is for, in the bot's words. */
  need: z.string(),
  /** ready: tested and working. failed: installed or tested without success. refused: a check
   * stopped it. waiting: for the person. denied: the person said no. */
  status: z.enum(['ready', 'failed', 'refused', 'waiting', 'denied']),
  detail: z.string(),
  updatedAt: Timestamp,
});
export type EquipmentItem = z.infer<typeof EquipmentItem>;

/** A tool a bot built for itself and tested: a command on its computer with a schema. */
export const OwnTool = z.object({
  name: z.string(),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  command: z.string(),
  uses: z.number().int(),
});
export type OwnTool = z.infer<typeof OwnTool>;

export const CreateBotRequest = z.object({
  name: z.string().trim().min(1).max(40),
  role: BotRole,
  /** How the bot talks and works, in a few sentences. */
  persona: z.string().trim().max(600).optional(),
  /** Its job title in your own words ("Head of research"); the role sets its tools. */
  title: z.string().trim().max(60).optional(),
  figure: BotFigure.optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  expertise: Expertise.optional(),
  /** Standing instructions it follows in every chat. */
  instructions: z.string().trim().max(4000).optional(),
  /** Its own model as provider:model (see /api/models). */
  model: z.string().trim().max(120).optional(),
  autonomy: BotAutonomy.optional(),
});
export type CreateBotRequest = z.infer<typeof CreateBotRequest>;

/** Changing how a bot presents itself (its figure or colour), from the chat menu. */
export const UpdateBotRequest = z.object({
  /** Set by the person only: how much the bot may fetch without asking. */
  autonomy: BotAutonomy.optional(),
  /** Its own model as provider:model (see /api/models); null: the model all bots run on. */
  model: z.string().trim().max(120).nullable().optional(),
  title: z.string().trim().max(60).nullable().optional(),
  persona: z.string().trim().max(600).optional(),
  /** How you want this bot to work: standing instructions it follows in every chat. */
  instructions: z.string().trim().max(4000).optional(),
  /** Its field and how a professional there works, written by the person; null takes it away. */
  expertise: Expertise.nullable().optional(),
  figure: BotFigure.optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
});
export type UpdateBotRequest = z.infer<typeof UpdateBotRequest>;

export const BotView = z.object({
  id: Id,
  name: z.string(),
  role: BotRole,
  color: z.string(),
  persona: z.string(),
  figure: BotFigure,
  createdAt: Timestamp,
  /** working: a task of it is planning or running; waiting: one waits for a person. */
  status: z.enum(['working', 'waiting', 'idle']),
  current: z.object({ taskId: Id, request: z.string(), status: TaskStatus }).nullable(),
  done: z.number().int(),
  /** The lead every person has from the start; it hires the specialists. */
  isMain: z.boolean(),
  /** Not on a job: kept with its record and skills until the lead hires it again. */
  resting: z.boolean(),
  /** Contracts this bot fulfilled or failed, as judged by code, never by a bot. */
  record: z.object({ met: z.number().int(), failed: z.number().int() }),
  /** Its field and how it works; none for the lead and for bots made before profiles. */
  expertise: Expertise.nullable().optional(),
  autonomy: BotAutonomy.optional(),
  /** Its own model (provider:model), or null for the one all bots run on. */
  model: z.string().nullable().optional(),
  /** Its job title in the person's words. */
  title: z.string().nullable().optional(),
  /** Standing instructions the person gave it. */
  instructions: z.string().optional(),
  /** Whether it has equipped itself for its field yet (the lead needs no onboarding). */
  onboarded: z.boolean().optional(),
});
export type BotView = z.infer<typeof BotView>;
