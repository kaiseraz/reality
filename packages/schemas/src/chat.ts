import { z } from 'zod';
import { Expertise } from './bots.ts';

/**
 * Chats with bots (adapted from Astra, in the spirit of Grok Bot): you talk to a bot like a
 * colleague, it works with tools until it is done, and in a group the bots hand work to
 * each other. Every number a bot reports must come from a tool result; Reality marks the
 * ones that do not.
 */

export const ChatKind = z.enum(['dm', 'group']);
export type ChatKind = z.infer<typeof ChatKind>;

export const CreateGroupRequest = z.object({
  title: z.string().trim().min(1).max(80),
  botIds: z.array(z.uuid()).min(2).max(6),
});
export type CreateGroupRequest = z.infer<typeof CreateGroupRequest>;

/**
 * A new conversation: a group of bots, or a direct chat with one bot. The direct form is
 * how a user opens another chat with the lead; the older singleton DM (dmFor) stays as
 * the first of them.
 */
export const CreateChatRequest = z
  .object({
    title: z.string().trim().min(1).max(80),
    botIds: z.array(z.uuid()).min(1).max(6),
    kind: ChatKind.default('group'),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'dm' && v.botIds.length !== 1) {
      ctx.addIssue({ code: 'custom', message: 'A direct chat has exactly one bot.' });
    }
    if (v.kind === 'group' && v.botIds.length < 2) {
      ctx.addIssue({ code: 'custom', message: 'A group chat needs at least two bots.' });
    }
  });
export type CreateChatRequest = z.infer<typeof CreateChatRequest>;

export const SendMessageRequest = z.object({
  text: z.string().trim().min(1).max(20_000),
  /** An example dataset to attach to the conversation (sample id). */
  sample: z.string().max(40).optional(),
});
export type SendMessageRequest = z.infer<typeof SendMessageRequest>;

export const AnswerRequest = z.object({ answer: z.string().trim().min(1).max(4000) });

/** Renaming a conversation from its menu. */
export const RenameChatRequest = z.object({ title: z.string().trim().min(1).max(80) });
export type RenameChatRequest = z.infer<typeof RenameChatRequest>;

/** Everything allowed in a chat, up to this many dollars; null: the bots ask first again. */
export const FreeHandRequest = z.object({ limitUsd: z.number().min(0.1).max(1000).nullable() });
export type FreeHandRequest = z.infer<typeof FreeHandRequest>;

export const BoardTaskStatus = z.enum(['open', 'doing', 'waiting', 'done']);
export type BoardTaskStatus = z.infer<typeof BoardTaskStatus>;

export const UpdateBoardTaskRequest = z.object({
  status: BoardTaskStatus.optional(),
  ownerBot: z.uuid().optional(),
  title: z.string().trim().min(1).max(200).optional(),
});

/** What a bot is doing right now; drives its animated figure. */
export const Presence = z.enum([
  'idle',
  'thinking',
  'talking',
  'working',
  'searching',
  'reading',
  'waiting',
  'celebrate',
]);
export type Presence = z.infer<typeof Presence>;

/**
 * How code decides that a contract is met. command: a check command on the bot's computer
 * must exit 0; file: a file on its computer exists (and contains a pattern); task: a Reality
 * task of the bot passed independent verification; review: the person decides.
 */
export const ContractCheck = z.discriminatedUnion('type', [
  z.object({ type: z.literal('command'), command: z.string().min(1).max(2000) }),
  z.object({
    type: z.literal('file'),
    path: z.string().min(1).max(500),
    contains: z.string().max(200).optional(),
  }),
  z.object({ type: z.literal('task') }),
  // Every slot of the sketch that names this bot as its builder holds its real part.
  z.object({ type: z.literal('part') }),
  // The file of research its deliverable names: sections, linked sources, two behind a number.
  z.object({ type: z.literal('research') }),
  // A person decides, after code: the command runs first, and only work that passes it is shown.
  z.object({ type: z.literal('review'), command: z.string().min(1).max(2000).optional() }),
]);
export type ContractCheck = z.infer<typeof ContractCheck>;

export type ContractStatus = 'active' | 'review' | 'met' | 'failed' | 'released';

/**
 * One thing that must hold when the work is done, as a value a checked lab task reports: "the
 * stability margin is 1 to 2 calibres" is stability_cal with min 1 and max 2.
 */
export const BriefCriterion = z
  .object({
    /** The result value, as the lab task names it (e.g. apogee_m, stability_cal). */
    field: z.string().trim().min(1).max(80),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    target: z.number().finite().optional(),
    tolerancePercent: z.number().nonnegative().max(1000).optional(),
    /** What it means, in the person's words ("flies stable"). */
    note: z.string().trim().min(1).max(200),
  })
  .strict()
  .refine((c) => c.min !== undefined || c.max !== undefined || c.target !== undefined, {
    message: 'a criterion needs min, max or target: something a number can meet',
  });
export type BriefCriterion = z.infer<typeof BriefCriterion>;

/**
 * The project brief: what the person and the lead agreed before anyone builds. What it is for,
 * what counts as done (as values a checked lab task reports), the limits, and what the lead
 * assumed. The person confirms it with the team; the team is judged against it.
 */
export const ProjectBrief = z.object({
  purpose: z.string().trim().min(1).max(500),
  /** Empty for work the lab measures nothing of (software, a text, a calculation): the contracts' own checks decide. */
  done: z.array(BriefCriterion).max(10),
  limits: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
  assumptions: z.array(z.string().trim().min(1).max(200)).max(10).default([]),
});
export type ProjectBrief = z.infer<typeof ProjectBrief>;

/** One specialist in a team proposal (a new bot, or a resting one hired again). */
export const TeamMember = z.object({
  name: z.string().trim().min(1).max(40),
  role: z.enum(['analyst', 'researcher', 'engineer', 'reviewer', 'lead']),
  /** Hire a resting bot again instead of a new one. */
  reuseBotId: z.string().optional(),
  /** A ready expert from the catalog: it comes equipped, so it starts on the job at once. */
  expert: z.string().trim().max(40).optional(),
  mission: z.string().trim().min(1).max(2000),
  deliverable: z.string().trim().min(1).max(500),
  check: ContractCheck,
  budgetMinutes: z
    .number()
    .int()
    .min(5)
    .max(24 * 60),
  /** Web domains its computer may reach (granted when the team is hired). */
  domains: z.array(z.string().max(200)).max(10).default([]),
  /** Shell command that prepares its computer (e.g. pip install …), run once at hiring. */
  setup: z.string().max(2000).optional(),
  /** Its field and how a professional there works; kept by a rehired bot that has one. */
  expertise: Expertise.optional(),
  /** Its character: how it talks and works with others, in a sentence or two. */
  personality: z.string().trim().max(400).optional(),
  /** Teammates in the same proposal whose results this work builds on: it starts once theirs is met. */
  after: z.array(z.string().trim().min(1).max(40)).max(6).default([]),
});
export type TeamMember = z.infer<typeof TeamMember>;

/** One program chosen for one part of a job. */
export interface ToolChoice {
  need: string;
  chosen: string;
  via: 'lab' | 'instrument' | 'computer' | 'library';
  why: string;
  others: { name: string; weak: string }[];
}

export type ChatCard =
  | {
      kind: 'plan';
      taskId: string;
      request: string;
      steps: string[];
      status: 'waiting' | 'approved' | 'denied' | 'running';
    }
  | {
      kind: 'result';
      taskId: string;
      request: string;
      status: string;
      lines: string[];
      answer?: string;
      /** Machine checks: passed of total; review: criteria only a person can judge. */
      verified: { passed: number; total: number; review: number };
    }
  | {
      kind: 'sources';
      query: string;
      items: {
        ref: string;
        title: string;
        year: number | null;
        authors: string;
        url: string | null;
        citedBy: number;
      }[];
    }
  | { kind: 'knowledge'; query: string; items: { source: string; line: number; text: string }[] }
  | {
      /** A bot asks for its computer to reach a domain; the person allows or denies. */
      kind: 'access';
      domain: string;
      /** The tool server this is for; without it, the bot's computer. */
      server?: string;
      reason: string;
      status: 'open' | 'allowed' | 'denied';
    }
  | {
      kind: 'question';
      question: string;
      options: string[];
      status: 'open' | 'answered';
      answer?: string;
    }
  | {
      kind: 'widget';
      style: 'checklist' | 'metrics' | 'links';
      title: string;
      items: { label: string; value?: string; done?: boolean; url?: string }[];
    }
  | {
      kind: 'page';
      pageId: string;
      title: string;
      version: number;
      change: string;
      /** The start of the document, shown in the chat; older cards have none. */
      preview?: string;
      author?: string;
    }
  | { kind: 'code'; purpose: string; code: string; status: string; stdout: string; stderr: string }
  /** The lead proposes specialists for a job; the person hires the team once. */
  | {
      kind: 'team';
      goal: string;
      members: TeamMember[];
      /** What the work is for and when it is done; confirmed by hiring the team. */
      brief?: ProjectBrief;
      status: 'open' | 'hired' | 'declined';
    }
  /** A specialist's contract: what to deliver and how code decides that it is done. */
  | {
      kind: 'contract';
      contractId: string;
      botId: string;
      botName: string;
      mission: string;
      deliverable: string;
      check: string;
      deadline: string;
      status: ContractStatus;
      evidence?: string;
      /** The specialist's own review of its work against its field's quality bar. */
      selfReview?: string;
      /** What an independent senior of the field found, in a fresh look, before hand-in. */
      review?: { round: number; faults: string[]; passed: boolean };
      /** Whose results this work builds on (names). */
      after?: string[];
    }
  /** What a bot asks for at once after equipping itself: domains and tool servers, with why. */
  | {
      kind: 'equipment';
      botId: string;
      botName: string;
      items: { id: string; kind: 'domain' | 'server'; name: string; why: string }[];
      status: 'open' | 'decided';
      /** The ids the person approved. */
      approved?: string[];
    }
  | { kind: 'task'; taskId: number; title: string; owner: string | null }
  /** Know-how from GitHub: read, not run; usable once the person approved what it says. */
  | {
      kind: 'skill';
      skillId: string;
      name: string;
      description: string;
      repo: string;
      path: string;
      commit: string;
      license: string;
      stars: number;
      preview: string;
      scripts: string[];
      hosts: string[];
      flags: string[];
      alternatives: string[];
      status: 'open' | 'approved' | 'denied';
    }
  /** A file a bot made on its computer and hands over. */
  | {
      kind: 'file';
      fileId: string;
      name: string;
      sizeBytes: number;
      note?: string;
      /** The person put it here, rather than a bot. */
      fromPerson?: boolean;
    }
  /** Something a bot draws for the person, shown beside the chat. Not a checked result. */
  | {
      kind: 'visual';
      fileId: string;
      title: string;
      media: 'html' | 'image';
      version: number;
    }
  /** A library a task needs: inspected offline, installed only if the user approves. */
  | {
      kind: 'install';
      taskId: string;
      package: string;
      version: string;
      license: string;
      summary: string;
      wheels: string[];
      blocking: string[];
      test: string;
      /** From the reviewed catalog, or found by search (then nobody reviewed it beforehand). */
      source?: 'catalog' | 'search';
      /** How many names the search looked at, when it was a search. */
      considered?: number;
      /** An MCP server (tools to call) rather than a library to import. */
      mcp?: boolean;
      capabilityId?: string;
      /** Known vulnerabilities left in it: the person decides with these in front of them. */
      warnings?: string[];
      /** What inspection found worth knowing, that did not stop it. */
      flags?: string[];
      /** Keys it needs; the person types them on this card. Names only: values never come back. */
      secrets?: { name: string; description?: string }[];
      /** The only domains it may reach. */
      domains?: string[];
      /** Runs on someone else's machine: what a bot sends goes to this host. */
      hostedAt?: string;
      runtime?: 'python' | 'node' | 'remote';
      /** Other candidates that passed the same checks, best first: the person may prefer one. */
      alternatives?: string[];
      status: 'waiting' | 'approved' | 'denied';
    }
  /** A mission closed by the system, with the verdict computed from checked evidence. */
  | {
      kind: 'mission';
      missionId: string;
      goal: string;
      status: string;
      verdict: string | null;
      reportPageId: string | null;
      criteria: { field: string; expected: string; actual: unknown; status: string }[];
    }
  /** A simulation from the lab: its claims and the tables its view is drawn from. */
  | {
      kind: 'lab';
      taskId: string;
      engine: string;
      domain:
        | 'photonics'
        | 'quantum'
        | 'chemistry'
        | 'materials'
        | 'cad'
        | 'aerospace'
        | 'electronics'
        | 'mechanics'
        | 'thermal'
        | 'fluids'
        | 'instruments';
      /** Downloadable results (STEP assembly, meshes). */
      files?: { id: string; name: string; sizeBytes: number }[];
      title: string;
      params: Record<string, unknown>;
      summary: Record<string, unknown>;
      artifacts: { id: string; name: string }[];
      verified: boolean | null;
    }
  /** The sketch of what the team will build, waiting for the person or decided by them. */
  | {
      kind: 'sketch';
      version: number;
      title: string;
      note: string;
      slots: number;
      interfaces: number;
      massG: number;
      sizeMm: number[];
      checks: number;
      status: 'open' | 'approved' | 'changes' | 'replaced';
    }
  /** The programs a bot chose for this job, each against what it compared it with. */
  | { kind: 'tools'; choices: ToolChoice[] }
  /** Values a bot collected from many pages, each with the place it stands at. */
  | {
      kind: 'collected';
      about: string;
      columns: string[];
      /** How many pages were read for it. */
      pages: number;
      rows: {
        title: string;
        url: string;
        values: ({
          value: string;
          quote: string;
          link: string;
          /** The page does not use the whole name that was looked for. */
          unsure?: boolean;
        } | null)[];
      }[];
    }
  /** What a team knows about what it builds, part by part; the folder itself is in the workbench. */
  | {
      kind: 'folder';
      about: string;
      pages: number;
      parts: { name: string; shapes: [number, number][][]; found: number; gaps: number }[];
    }
  /** An experiment a bot ran on the bench: what was compared, who computed it, what counts. */
  | {
      kind: 'experiment';
      runId: string;
      title: string;
      question: string;
      measures: string;
      unit: string;
      leader: string | null;
      clearLead: boolean;
      variants: { name: string; value: number | null; err: number | null }[];
      /** The programs that computed it, each past its exam. */
      programs: string[];
      passed: number;
      checks: number;
      /** Why it does not count as evidence; empty when it does. */
      problem: string;
    }
  /** Attached to a bot message: numbers in it that no tool result in this turn contains. */
  | { kind: 'unbacked'; numbers: string[] };

export interface ChatMessage {
  id: number;
  role: 'user' | 'bot' | 'system' | 'action' | 'card';
  botId: string | null;
  text: string;
  card: ChatCard | null;
  createdAt: string;
}

export interface BoardTask {
  id: number;
  title: string;
  ownerBot: string | null;
  status: BoardTaskStatus;
  note: string;
  updatedAt: string;
}

export interface ChatSummary {
  id: string;
  kind: ChatKind;
  title: string;
  botIds: string[];
  /** The bot whose own chat this is (it stays so when a team joins). */
  homeBot?: string | null;
  updatedAt: string;
  last: string;
  /** The project folder on the person's computer this chat works in, if any. */
  folder?: string | null;
}

/** A project folder the person worked in, newest first. */
export interface RecentFolder {
  path: string;
  name: string;
  chats: number;
  usedAt: string;
  /** Still there on this computer. */
  exists: boolean;
}

/**
 * Whether an action line of a bot is work the person can watch: on its computer or on the lab bench.
 * The chat shows the screens when the first one of a job arrives.
 */
export const isScreenWork = (text: string): boolean =>
  /^(works on its computer|reads a file on its computer|writes a file on its computer|browses the web|opens it on its desktop|shows the result on its desktop|looks at its screen|operates its desktop|on its desktop: |checks the edited board|sets up a simulation|runs an experiment on the bench)/.test(
    text,
  );

export interface ChatState extends ChatSummary {
  messages: ChatMessage[];
  tasks: BoardTask[];
  /** Per bot in this chat: what it is doing now. */
  presence: Record<string, { state: Presence; activity: string }>;
  /** True while bots are taking turns in this chat. */
  running: boolean;
  /** Which brain the bots use: a model, or the built-in rules (no free conversation). */
  engine: 'model' | 'rules';
  /** The folder on the person's computer that this chat's work is copied to. */
  hostFolder: string | null;
  /** Everything is allowed here, up to the limit: what it is and what was spent since. */
  free?: { limitUsd: number; spentUsd: number } | null;
  /** Whether this Reality can copy to folders at all. */
  folders: boolean;
  /** The lab benches bots started in this chat, oldest first: each gets a window in the lab. */
  benches?: ChatBench[];
}

/** What a find in the knowledge folder of a project is good for. */
export const KNOWLEDGE_KINDS = [
  'drawing',
  'cad',
  'rule',
  'formula',
  'value',
  'lesson',
  'basics',
] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

export interface KnowledgeFinding {
  kind: KnowledgeKind;
  title: string;
  /** The words of the page it was taken from. */
  text: string;
  url: string;
  /** Opens the page at the place. */
  link: string;
  /** What the page is called. */
  source: string;
  page?: number;
  /** A drawing kept with the folder, by its file name. */
  picture?: string;
}

/** What is known about one part of what a team builds, and what is not. */
export interface KnowledgePart {
  name: string;
  /** Its outline in the plan all parts share, as polygons; empty when nobody drew one. */
  shapes: [number, number][][];
  findings: KnowledgeFinding[];
  gaps: string[];
}

export interface KnowledgeFolder {
  title: string;
  parts: KnowledgePart[];
  /** How many pages were read for it. */
  pages: number;
  updatedAt: string;
}

/** A lab bench run: the bot at work, its title, and its task (whose files are the bundle). */
export interface ChatBench {
  taskId: string;
  botId: string | null;
  title: string;
  /** The task's status: running while the bot works, then completed or failed. */
  status: string;
  createdAt: string;
}

/** A file a bench wrote, to download: its build plan, model, parts list. */
export interface LabFile {
  id: string;
  name: string;
  mediaType: string;
  sizeBytes: number;
}

/** A bench on the lab page: every bench of every chat of the person, with where it came from. */
export interface LabBench extends ChatBench {
  chatId: string;
  chatTitle: string;
  botName: string | null;
  /** The files to take away; drawing pages and the viewer's own data are left out. */
  files: LabFile[];
  /**
   * Set for a result of another lab engine (a board, an assembly, a simulation): the card its chat
   * shows, drawn the same way here. Without it the bench is a provebench bundle.
   */
  card?: LabCard;
}

export type SketchStatus = 'draft' | 'waiting' | 'approved' | 'changes';

/** The newest version of a room's sketch: what it comes to and whether it may be built. */
export interface SketchState {
  version: number;
  status: SketchStatus;
  title: string;
  slots: number;
  interfaces: number;
  massG: number;
  sizeMm: number[];
  passed: number;
  failed: number;
  why: string;
  /** Slots whose real part is in place. */
  real: number;
  /** Slots that need one: those others are inside of do not. */
  toBuild: number;
  updatedAt: string;
}

export interface LabSketch extends SketchState {
  chatId: string;
  chatTitle: string;
}

/** A finished bundle that ships with the app, to look at before a bot has built anything. */
export interface LabExample {
  id: string;
  /** The subject it is listed under on the lab page. */
  kind: string;
  title: string;
  description: string;
  /** What to know before taking it at face value; empty when there is nothing to add. */
  note: string;
  /** How many of its checks passed: all of them, or it is not an example. */
  checks: number;
  files: Omit<LabFile, 'id' | 'mediaType'>[];
}

/**
 * An experiment a person started from the lab page: the bench ran one of its own recipes on the
 * values they typed, and kept the bundle. Its files are served one by one, like an example's.
 */
export interface LabExperiment {
  id: string;
  title: string;
  question: string;
  /** Which recipe of the bench answered it. */
  recipe: string;
  createdAt: string;
  files: string[];
  /** What the bench concluded: leader, candidates, how many checks passed. */
  summary: ExperimentSummary;
}

export interface ExperimentSummary {
  title?: string;
  question?: string;
  leader?: string;
  clear_lead?: boolean;
  supported?: boolean | null;
  /** Whether every number rested on two different things, and not one looked at twice. */
  independent?: boolean;
  /** Whether anything of this run was held against a published or measured value. */
  calibrated?: boolean;
  candidates?: string[];
  disagreements?: string[];
  checks_passed?: number;
  checks_failed?: number;
  variants?: { name: string; value: number; err: number; status: string }[];
}

/**
 * What the bench's own validation page adds up to: how many of its comparisons were held
 * against a measured or published value, and how many of those landed inside both error ranges.
 */
export interface LabValidation {
  generated: string;
  generator: string;
  /** The page in one sentence, in the words the bench is allowed to use. */
  verdict: string;
  headline: {
    cases: number;
    /** Comparisons against a measurement or a published value: a second program is not one. */
    against_world: number;
    agree: number;
    elsewhere: number;
    elsewhere_agree: number;
    /** Comparisons whose source cannot be looked up, left out of the counts above. */
    incomplete: number;
    /** The largest gap, as a share of the value it was held against. */
    widest: number | null;
    widest_on: string;
    widest_against: string;
  };
  notes: string[];
  runs: { run: string; title: string; question: string; cases: unknown[] }[];
}

/** One case of the exam a second program sat: what it said against what was known. */
export interface ExamCase {
  name: string;
  source: string;
  expected: number;
  got: number | null;
  off_pct: number | null;
  tolerance_pct: number;
  ok: boolean;
}

/** Who may speak on the bench besides its own solvers, and what nobody can answer yet. */
export interface LabPrograms {
  /** Whether a model may search for programs by itself. */
  buying: boolean;
  needs: {
    quantity: string;
    asks: string;
    unit: string;
    status: 'open' | 'looking' | 'met';
    note: string;
    asked: number;
  }[];
  offers: {
    id: string;
    name: string;
    quantity: string;
    basis: string;
    fittedTo: string;
    source: string;
    status: 'new' | 'passed' | 'failed';
    note: string;
    cases: ExamCase[];
    runs: number;
  }[];
}

/** One field of a recipe's form, as the bench itself declares it. */
export interface RecipeField {
  key: string;
  label: string;
  type: 'text' | 'number';
  unit?: string;
  required?: boolean;
  min?: number;
  max?: number;
}

/** A question the bench can be asked from the app, and the values it needs to answer it. */
export interface RecipeSpec {
  id: string;
  title: string;
  field: string;
  about: string;
  measures: string;
  unit: string;
  best: 'max' | 'min';
  question: string;
  hypothesis: string;
  variant_label: string;
  fields: RecipeField[];
  /** Variant names the bench already has values for, offered as one click each. */
  /**
   * What the bench already knows to offer: a name on its own, or a whole variant with its
   * fields filled in, for a recipe that asks for more than a name.
   */
  suggest?: (string | Record<string, string | number>)[];
  note?: string;
  from_table?: string;
  /** What programs have to compute before the bench can judge. That costs minutes. */
  computes?: { quantity: string; unit: string; asks: string };
  /** Made for a question somebody asked, rather than shipped with the bench. */
  asked?: boolean;
  /** The known cases a program has to get right before it is heard, and where they come from. */
  exam?: { name: string; expect: number; source: string }[];
  /** How many variants this recipe takes at once, when it is fewer than the bench's own limit. */
  max_variants?: number;
}

/** A simulation's card in a chat, as the lab page draws it too. */
export type LabCard = Extract<ChatCard, { kind: 'lab' }>;
