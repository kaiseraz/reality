import { join } from 'node:path';
import { SharedTools } from './bots/shared-tools.ts';
import { EquipmentService } from './bots/equipment.ts';
import { Notebook } from './chat/notebook.ts';
import { Library } from './bots/library.ts';
import { TeamMemory } from './bots/memory.ts';
import { LocalHand } from './hand/local-hand.ts';
import { KeepAwake } from './keep-awake.ts';
import { ProjectFolders } from './projects/folders.ts';
import { createHash } from 'node:crypto';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import pg from 'pg';
import { ModelAnalyst } from './analysis/model-analyst.ts';
import { StructuredModel, type ModelConfig } from './llm/structured.ts';
import { ModelForge } from './team/forge.ts';
import { pricingOf, UsageLedger } from './llm/usage.ts';
import { ClaudeSearch } from './llm/web-search.ts';
import { AuthService } from './auth/auth-service.ts';
import {
  ModelProjectPlanner,
  RuleProjectPlanner,
  type ProjectPlanner,
} from './projects/project-planner.ts';
import { ProjectService } from './projects/project-service.ts';
import { CriteriaStore } from './verification/criteria-routes.ts';
import { BotService } from './bots/bots.ts';
import { fetchPage, htmlToText, KnowledgeStore } from './research/knowledge.ts';
import { PageStore } from './pages/pages.ts';
import { RoutineService } from './routines/routines.ts';
import { ChatEngine } from './chat/engine.ts';
import { SdkAgentModel, type AgentModel } from './chat/model.ts';
import { ReadPages } from './chat/read-pages.ts';
import { ChatStore } from './chat/store.ts';
import { CheckLessons } from './lab/check-lessons.ts';
import { ChipPacks } from './lab/chip-packs.ts';
import { BenchRuns } from './lab/bench-runs.ts';
import { Buyer } from './lab/buyer.ts';
import { ModelSupplier } from './lab/buyer-model.ts';
import { JobTools } from './lab/job-tools.ts';
import { Bench } from './lab/experiment.ts';
import { QuestionDesk } from './lab/question.ts';
import { QuestionModel } from './lab/question-model.ts';
import { Instruments } from './lab/instruments.ts';
import { LabAwarePlanner, LabPresets } from './lab/plan.ts';
import { MissionService } from './missions/missions.ts';
import { TeamSheet } from './team/sheet.ts';
import { KnowledgeFolders } from './chat/folder.ts';
import { SketchBoard } from './team/sketch.ts';
import { SketchDesk } from './team/sketch-desk.ts';
import { ModelSynthesizer, type Synthesizer } from './research/research-step.ts';
import { findSample, readSample } from './samples.ts';
import { BotComputers } from './computer/computers.ts';
import { TeamService } from './team/team.ts';
import { resolveDockerBin } from './sandbox/docker-runner.ts';
import {
  createExecutor,
  primaryDataset,
  type Analyst,
  type CapabilityResolver,
} from './analysis/executor.ts';
import { RunStore } from './analysis/run-store.ts';
import { SandboxService } from './analysis/sandbox-service.ts';
import { ArtifactStore } from './artifacts/artifact-store.ts';
import { FileStore } from './artifacts/file-store.ts';
import { availableModels, modelConfig, resolvePlannerKind, type Config } from './config.ts';
import { migrate } from './db/migrate.ts';
import { EventLog } from './events/event-log.ts';
import { buildGraph, type CapabilityAgent, type Verifier } from './orchestrator/graph.ts';
import { ModelPlanner } from './planner/model-planner.ts';
import { FakePlanner } from './planner/fake-planner.ts';
import type { Planner } from './planner/planner.ts';
import { RuleBasedPlanner } from './planner/rule-planner.ts';
import { validatePlan } from './planner/semantics.ts';
import { DockerRunner, SandboxUnavailableError } from './sandbox/docker-runner.ts';
import { sweepVolumes } from './sandbox/volume-sweep.ts';
import { TaskRepo } from './tasks/task-repo.ts';
import { TaskService } from './tasks/task-service.ts';
import { CapabilityEngine, type ToolAccess } from './capabilities/engine.ts';
import { SecretStore } from './capabilities/secrets.ts';
import { SkillService } from './capabilities/skills.ts';
import { ModelProposer } from './capabilities/search.ts';
import { CapabilityStore } from './capabilities/store.ts';
import { createVerifier } from './verification/verifier.ts';
import { WorkspaceService } from './workspaces/workspace-service.ts';

export interface Runtime {
  planner: Planner;
  events: EventLog;
  tasks: TaskService;
  workspaces: WorkspaceService;
  artifacts: ArtifactStore;
  runs: RunStore;
  sandbox: SandboxService;
  capabilities: CapabilityStore;
  /** The engine that finds, inspects, installs and mounts capabilities. */
  capabilityEngine: CapabilityAgent & CapabilityResolver;
  auth: AuthService;
  /** Binary step results (STEP, STL). */
  files: FileStore;
  /** Persistent team members (bots). */
  bots: BotService;
  /** Success criteria a person set for tasks. */
  criteria: CriteriaStore;
  /** A person's own knowledge sources, searched by research steps. */
  knowledge: KnowledgeStore;
  /** Versioned pages people and bots write together. */
  pages: PageStore;
  /** Scheduled tasks (call routines.start() to run the scheduler in the background). */
  routines: RoutineService;
  /** Chats with bots (call chats.engine.start() to report task results in the background). */
  chats: { store: ChatStore; engine: ChatEngine };
  /** Programs fetched from Debian into lab images and calibrated before they count. */
  instruments: Instruments;
  /** Finds second programs for the bench; null when there is no sandbox to run them in. */
  buyer: Buyer | null;
  /** Questions the bench ships no recipe for, made into experiments. */
  questions: QuestionDesk;
  /** The bench itself, one for the lab page and the bots. */
  bench: Bench;
  /** The programs chosen for each part of a chat's job. */
  jobTools: JobTools;
  folders: ProjectFolders | null;
  /** Research missions worked on by a team in a chat, judged by code. */
  missions: MissionService;
  /** Every model call and what it cost. */
  usage: UsageLedger;
  /** The numbers each team room's parts hang on. */
  sheet: TeamSheet;
  sketches: SketchBoard;
  knowledgeFolders: KnowledgeFolders;
  /** Projects and their scheduler (call projects.start() to run it in the background). */
  projects: ProjectService;
  /** What each bot fetched for its work and the tools it built. */
  equipment: EquipmentService;
  /** Each expert's sources and the skills it proved on them. */
  library: Library;
  /** What goes with the team into every chat: about the person, team knowledge, bots' notes. */
  teamMemory: TeamMemory;
  /** What the team learned by itself: lessons from the checks and the tools bots shared. */
  learning: { lessons: CheckLessons; tools: SharedTools; instruments: Instruments };
  /** The models a bot can be put on (id and label), from the configured keys. */
  models: { id: string; label: string }[];
  /** The lead's team: hiring, contracts judged by code, resting bots, skills. */
  team: TeamService;
  /** Each bot's own computer; null when switched off or Docker is missing. */
  computers: BotComputers | null;
  /** The little model on this machine that clicks for the bots; null: not offered. */
  localHand: LocalHand | null;
  /** The lab engine and parameters each lab task runs with. */
  presets: LabPresets;
  /** null when Docker/the image is available; otherwise why runs will fail. */
  sandboxProblem: string | null;
  close(): Promise<void>;
}

export function createPlanner(config: Config, metered: Metered = (m) => m): Planner {
  const kind = resolvePlannerKind(config);
  if (kind === 'fake') return new FakePlanner();
  if (kind === 'rules') return new RuleBasedPlanner();
  const model = metered(modelConfig(config));
  if (!model) {
    throw new Error(
      kind === 'kimi'
        ? 'PLANNER=kimi requires KIMI_API_KEY.'
        : kind === 'deepseek'
          ? 'PLANNER=deepseek requires DEEPSEEK_API_KEY.'
          : kind === 'meta'
            ? 'PLANNER=meta requires META_MODEL_API_KEY.'
            : 'PLANNER=anthropic requires ANTHROPIC_API_KEY.',
    );
  }
  return new ModelPlanner(new StructuredModel(model));
}

export interface RuntimeOverrides {
  planner?: Planner;
  log?: { error: (obj: unknown, msg?: string) => void };
  /** Wire the M5 capability engine and M4 verifier (factories receive the runtime parts). */
  capabilities?: (parts: Parts) => CapabilityAgent & CapabilityResolver;
  verifier?: (parts: Parts) => Verifier;
  /** Decomposes project goals. Default: the configured model, else one task per line. */
  projectPlanner?: ProjectPlanner;
  /** Writes code for steps without a recipe. Default: the configured model (Meta or Claude). */
  analyst?: Analyst | null;
  /** Writes cited answers in research steps. Default: the configured model. */
  synthesizer?: Synthesizer | null;
  /** Lets tests serve knowledge pages from localhost. */
  allowPrivateUrls?: boolean;
  /** The model bots converse with. Default: the configured model; null: built-in rules. */
  chatModel?: AgentModel | null;
  /** The model that clicks on desktops after a bot's plan (tests). */
  handModel?: AgentModel;
  /** The little local model that clicks (tests). */
  localHand?: LocalHand;
  /** Keeps the computer awake while a mission runs. Only the real server asks for it. */
  keepAwake?: boolean;
  /** How long a mission waits after an error before it tries again (tests: none). */
  missionRetryMs?: number;
  turnRetryMs?: number;
}

/** A model configuration whose calls are counted (for mission budgets). */
type Metered = (m: ModelConfig | undefined) => ModelConfig | undefined;

function createAnalyst(config: Config, metered: Metered): Analyst | undefined {
  const model = metered(modelConfig(config));
  return model ? new ModelAnalyst(new StructuredModel(model)) : undefined;
}

export interface Parts {
  pool: pg.Pool;
  config: Config;
  events: EventLog;
  artifacts: ArtifactStore;
  runs: RunStore;
  sandbox: SandboxService;
  capabilities: CapabilityStore;
  files: FileStore;
}

/** Wires the trusted core: database, checkpointer, orchestrator, sandbox, workspaces. */
export async function createRuntime(
  config: Config,
  overrides: RuntimeOverrides = {},
): Promise<Runtime> {
  if (!config.DATABASE_URL) throw new Error('DATABASE_URL is required.');

  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });
  await migrate(pool);
  const usage = new UsageLedger(pool, pricingOf(config), overrides.log);
  const metered: Metered = (m) => m && { ...m, onUsage: (name, u) => void usage.record(name, u) };

  const checkpointer = new PostgresSaver(pool, undefined, { schema: 'langgraph' });
  await pool.query('CREATE SCHEMA IF NOT EXISTS langgraph');
  await checkpointer.setup();

  const labPresets = new LabPresets(pool);
  // Lab simulations started by bots get their fixed plan; everything else goes to the planner.
  const planner = new LabAwarePlanner(
    overrides.planner ?? createPlanner(config, metered),
    labPresets,
  );
  const events = new EventLog(pool);
  const artifacts = new ArtifactStore(pool, config.ARTIFACT_DIR);
  const files = new FileStore(pool, config.ARTIFACT_DIR);
  const runs = new RunStore(pool);
  // Volumes carry the database they belong to, so each instance cleans up only its own.
  const owner = createHash('sha256')
    .update(config.DATABASE_URL ?? 'default')
    .digest('hex')
    .slice(0, 8);
  const runner = new DockerRunner(config.SANDBOX_IMAGE, {
    owner,
    ...(config.DOCKER_BIN ? { dockerBin: config.DOCKER_BIN } : {}),
    ...(config.RUN_DIR ? { workRoot: config.RUN_DIR } : {}),
    ...(config.SANDBOX_RUNTIME ? { runtime: config.SANDBOX_RUNTIME } : {}),
  });
  let sandboxProblem: string | null = null;
  try {
    await runner.check();
  } catch (err) {
    if (!(err instanceof SandboxUnavailableError)) throw err;
    sandboxProblem = err.message;
  }
  const sandbox = new SandboxService(runner, runs, events);
  const instruments = new Instruments({
    pool,
    sandbox: sandboxProblem ? null : sandbox,
    dockerBin: runner.bin,
    budgetBytes: config.LAB_DISK_GB * 1e9,
  });
  const buyingModel = config.LAB_BUYING === 'on' ? metered(modelConfig(config)) : undefined;
  const buyer = sandboxProblem
    ? null
    : new Buyer({
        pool,
        instruments,
        runner,
        ...(buyingModel ? { live: new ModelSupplier(new StructuredModel(buyingModel)) } : {}),
      });
  const questions = new QuestionDesk({
    pool,
    readPage: async (url) => htmlToText(await fetchPage(url)),
    ...(buyingModel ? { planner: new QuestionModel(new StructuredModel(buyingModel)) } : {}),
  });
  const bench = new Bench({
    runner,
    dir: join(config.ARTIFACT_DIR, 'experiments'),
    ...(buyer ? { buyer } : {}),
    questions,
  });
  const capabilityStore = new CapabilityStore(pool);
  const parts: Parts = {
    pool,
    config,
    events,
    artifacts,
    runs,
    sandbox,
    capabilities: capabilityStore,
    files,
  };
  // Computers come up after the engine; tool servers ask for the gateway when they start.
  let toolAccess: ToolAccess | null = null;
  const capabilityEngine =
    overrides.capabilities?.(parts) ??
    new CapabilityEngine({
      store: capabilityStore,
      sandbox,
      events,
      runs,
      dir: config.CAPABILITY_DIR,
      secrets: new SecretStore(pool, join(config.CAPABILITY_DIR, '.secret-key'), config.SECRET_KEY),
      toolAccess: () => toolAccess,
      // What the reviewed catalog does not know is searched for; a model, if there is one,
      // proposes names that code then verifies. Without a model the search still runs.
      search: (() => {
        const searchModel = metered(modelConfig(config));
        if (!searchModel) return {};
        const proposer = new ModelProposer(new StructuredModel(searchModel));
        return {
          propose: (need: string, want?: 'library' | 'mcp-server') => proposer.propose(need, want),
          ruleOut: (need: string, servers: { package: string; says: string }[]) =>
            proposer.ruleOut(need, servers),
        };
      })(),
    });
  const verifier = overrides.verifier?.(parts) ?? createVerifier(parts);

  // Late-bound: the workspace service needs the task service, which needs the graph.
  const late: { workspaces?: WorkspaceService } = {};
  const analyst =
    overrides.analyst === null ? undefined : (overrides.analyst ?? createAnalyst(config, metered));
  const model = metered(modelConfig(config));
  const synthesizer =
    overrides.synthesizer === null
      ? undefined
      : (overrides.synthesizer ??
        (model ? new ModelSynthesizer(new StructuredModel(model)) : undefined));
  const knowledge = new KnowledgeStore(pool, {
    ...(overrides.allowPrivateUrls ? { allowPrivateUrls: true } : {}),
  });
  const executeStep = createExecutor({
    sandbox,
    artifacts,
    runs,
    files,
    capabilities: capabilityEngine,
    research: {
      knowledge,
      ...(synthesizer ? { synthesizer } : {}),
      ...(config.OPENALEX_URL ? { openAlexUrl: config.OPENALEX_URL } : {}),
      ...(config.OPENALEX_MAILTO ? { mailto: config.OPENALEX_MAILTO } : {}),
      ownerOf: async (taskId: string) =>
        (
          await pool.query<{ owner_id: string | null }>(
            'SELECT owner_id FROM tasks WHERE id = $1',
            [taskId],
          )
        ).rows[0]?.owner_id ?? null,
    },
    ...(analyst
      ? {
          analyst,
          goalOf: async (taskId: string) =>
            (
              await pool.query<{ request: string }>('SELECT request FROM tasks WHERE id = $1', [
                taskId,
              ])
            ).rows[0]?.request ?? '',
        }
      : {}),
    chipPacks: new ChipPacks(pool),
    instruments,
    onArtifact: async (taskId, meta) => {
      await events.append(taskId, 'artifact.added', 'analysis-agent', {
        artifactId: meta.ref.id,
        filename: meta.filename,
        rows: meta.rowCount,
        provenance: meta.provenance,
      });
      await late.workspaces?.onDatasetAdded(taskId, meta);
    },
  });

  const graph = buildGraph({
    planner,
    events,
    checkpointer,
    executeStep,
    context: async (taskId) => {
      const dataset = await primaryDataset(artifacts, taskId);
      return {
        datasets: dataset
          ? [
              {
                filename: dataset.filename,
                rowCount: dataset.rowCount,
                columns: dataset.columns,
                ...(dataset.provenance.kind === 'prepared'
                  ? { notes: dataset.provenance.notes }
                  : {}),
              },
            ]
          : [],
        availableCapabilities: (await capabilityEngine.enabledIds?.()) ?? [],
      };
    },
    validateSpec: validatePlan,
    capabilities: {
      prepare: async (need, taskId) => {
        await late.workspaces?.onCapabilityActivity(taskId);
        return capabilityEngine.prepare(need, taskId);
      },
      install: (proposal, taskId) => capabilityEngine.install(proposal, taskId),
      reject: (proposal, taskId, note) => capabilityEngine.reject(proposal, taskId, note),
    },
    verifier,
    ...(config.FAKE_STEP_DELAY_MS ? { stepDelayMs: config.FAKE_STEP_DELAY_MS } : {}),
  });
  const tasks = new TaskService(graph, new TaskRepo(pool), events, overrides.log);
  const ws = new WorkspaceService(pool, events, artifacts, tasks);
  late.workspaces = ws;
  tasks.onCreate((taskId) => ws.createForTask(taskId));
  const projectPlanner =
    overrides.projectPlanner ??
    (() => {
      const model = metered(modelConfig(config));
      return model ? new ModelProjectPlanner(new StructuredModel(model)) : new RuleProjectPlanner();
    })();
  const sampleFile = async (id: string) => {
    const sample = findSample(id);
    if (!sample) return undefined;
    return {
      filename: sample.file.split('/').pop() ?? sample.file,
      text: await readSample(config.SAMPLES_DIR, sample),
    };
  };
  const projects = new ProjectService({
    pool,
    tasks,
    artifacts,
    events,
    workspaces: ws,
    planner: projectPlanner,
    dataDir: config.ARTIFACT_DIR,
    readSample: sampleFile,
    ...(overrides.log ? { log: overrides.log } : {}),
  });
  const pages = new PageStore(pool);
  const chatStore = new ChatStore(pool);
  const bots = new BotService(pool);
  const chatModel =
    overrides.chatModel === null
      ? null
      : (overrides.chatModel ?? (model ? new SdkAgentModel(model) : null));
  // A bot put on a model of its own runs on that; the models come from the configured keys.
  const choices = availableModels(config);
  const ownModels = new Map<string, AgentModel>();
  const modelFor = (bot: { model?: string | null | undefined }): AgentModel | null => {
    const choice = bot.model ? choices.find((c) => c.id === bot.model) : undefined;
    // A scripted model (tests) and a missing key leave every bot on the common one.
    if (!choice || overrides.chatModel !== undefined) return chatModel;
    let own = ownModels.get(choice.id);
    if (!own) {
      own = new SdkAgentModel(choice.config);
      ownModels.set(choice.id, own);
    }
    return own;
  };
  // Clicking after a plan needs no big model. Only bots on Claude have one that is known to see.
  const HAND = 'claude-haiku-5-5';
  const handChoice = choices.find((c) => c.config.model === HAND);
  const helper =
    overrides.handModel ??
    (config.DESKTOP_HELPER === 'on' && handChoice && overrides.chatModel === undefined
      ? new SdkAgentModel(handChoice.config)
      : null);
  const handFor = (bot: { model?: string | null | undefined }): AgentModel | null => {
    if (!helper || overrides.handModel) return helper;
    const own = modelFor(bot)?.name ?? '';
    return own.startsWith('claude-') && own !== HAND ? helper : null;
  };
  const localHand =
    overrides.localHand ??
    // A scripted model (tests) has no use for the one this machine happens to have.
    (config.LOCAL_HAND === 'app' && (overrides.chatModel === undefined || config.LOCAL_HAND_URL)
      ? new LocalHand({ dir: config.LOCAL_HAND_DIR, url: config.LOCAL_HAND_URL })
      : null);
  // Only a real run searches with it: a scripted model (tests) must never spend money.
  const claudeSearch =
    model?.provider === 'anthropic' && overrides.chatModel === undefined
      ? new ClaudeSearch(model)
      : null;
  const checkLessons = new CheckLessons(pool);
  const missions = new MissionService({
    pool,
    store: chatStore,
    tasks,
    pages,
    bots,
    usage,
    checkLessons,
  });
  // The bots' turns are counted by the chat engine (it knows the chat and bot of each).
  const computers =
    config.COMPUTERS === 'on' && !sandboxProblem
      ? new BotComputers(pool, {
          namespace: owner,
          owner,
          dockerBin: resolveDockerBin(config.DOCKER_BIN),
          image: config.COMPUTER_IMAGE,
          gatewayImage: config.SANDBOX_IMAGE,
          readable: () => localHand?.isReady() ?? false,
        })
      : null;
  toolAccess = computers;
  // Adopt computers that survived a server restart, in the background: the gateway
  // comes up and re-registers them instead of the next bot turn wiping their session.
  // One retry: at boot the Docker daemon can still be busy, and a failed first pass
  // must not silently leave every computer "off" until someone starts one by hand.
  if (computers) {
    void computers.warmUp().catch(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(
            () =>
              void computers
                .warmUp()
                .catch(() => undefined)
                .then(resolve),
            5_000,
          ),
        ),
    );
  }
  const library = new Library(pool);
  const team = new TeamService({
    pool,
    library,
    bots,
    store: chatStore,
    tasks,
    computers,
    ...(overrides.log ? { log: overrides.log } : {}),
  });
  const folders =
    computers && config.PROJECT_FOLDERS === 'on'
      ? new ProjectFolders({
          pool,
          store: chatStore,
          computers,
          files,
          dataDir: config.ARTIFACT_DIR,
          ...(config.PROJECTS_DIR ? { root: config.PROJECTS_DIR } : {}),
          ...(overrides.log ? { log: overrides.log } : {}),
        })
      : null;
  const routines = new RoutineService({
    pool,
    tasks,
    artifacts,
    events,
    workspaces: ws,
    pages,
    readSample: sampleFile,
    ...(overrides.log ? { log: overrides.log } : {}),
  });

  const equipment = new EquipmentService({ pool, computers });
  const sharedTools = new SharedTools({
    pool,
    computers,
    refuseInstalls: (c) => equipment.refuseInstalls(c),
  });
  const notebook = new Notebook(pool);
  const teamMemory = new TeamMemory(pool);
  const sheet = new TeamSheet({
    pool,
    evidence: async (chatId) => (await missions.evidence(chatId)).evidence,
  });
  const knowledgeFolders = new KnowledgeFolders(pool, join(config.ARTIFACT_DIR, 'knowledge'));
  const sketches = new SketchBoard({
    pool,
    runner: sandboxProblem ? null : runner,
    dir: join(config.ARTIFACT_DIR, 'sketches'),
  });
  const forgeModel = overrides.chatModel === null ? undefined : metered(modelConfig(config));
  const jobTools = new JobTools({
    pool,
    hasLibrary: async (id) => (await capabilityEngine.mountsFor([id])).ok,
  });
  const chatEngine = new ChatEngine({
    ...(forgeModel ? { forge: new ModelForge(new StructuredModel(forgeModel)) } : {}),
    reviewRounds: config.REVIEW_ROUNDS,
    checkLessons,
    ...(overrides.keepAwake && config.KEEP_AWAKE === 'on'
      ? { keepAwake: new KeepAwake(overrides.log) }
      : {}),
    ...(overrides.missionRetryMs !== undefined ? { missionRetryMs: overrides.missionRetryMs } : {}),
    ...(overrides.turnRetryMs !== undefined ? { turnRetryMs: overrides.turnRetryMs } : {}),
    teamMemory,
    readPages: new ReadPages(pool),
    knowledgeFolders,
    modelFor,
    handFor,
    localHand,
    notebook,
    library,
    equipment,
    team,
    routines,
    computers,
    folders,
    missions,
    sheet,
    sketches,
    store: chatStore,
    files,
    tasks,
    artifacts,
    events,
    workspaces: ws,
    pages,
    knowledge,
    sandbox: sandboxProblem ? null : sandbox,
    presets: labPresets,
    chipPacks: new ChipPacks(pool),
    instruments,
    ...(buyer ? { buyer, bench } : {}),
    benchRuns: new BenchRuns(pool),
    jobTools,
    questions,
    sharedTools,
    libraries: capabilityEngine,
    skills: new SkillService(pool, {
      ...(config.GITHUB_TOKEN ? { githubToken: config.GITHUB_TOKEN } : {}),
      ...(() => {
        const skillModel = metered(modelConfig(config));
        if (!skillModel) return {};
        const proposer = new ModelProposer(new StructuredModel(skillModel));
        return {
          ruleOut: (need: string, skills: { package: string; says: string }[]) =>
            proposer.ruleOut(need, skills),
          best: (need: string, skills: { package: string; says: string }[]) =>
            proposer.best(need, skills),
        };
      })(),
    }),
    readSample: sampleFile,
    ...(claudeSearch ? { webSearch: (query: string) => claudeSearch.ask(query) } : {}),
    ...(config.OPENALEX_URL ? { openAlexUrl: config.OPENALEX_URL } : {}),
    bots,
    model: chatModel,
    usage,
    ...(overrides.log ? { log: overrides.log } : {}),
  });
  const sketchDesk = computers
    ? new SketchDesk({
        board: sketches,
        screen: computers,
        dir: join(config.ARTIFACT_DIR, 'sketches', 'desk'),
        busy: (botId) => chatEngine.busy(botId),
        rooms: (botId) => chatEngine.roomsOf(botId),
      })
    : null;
  if (computers && sketchDesk) {
    sketches.onChange = (chatId, news, by) => void sketchDesk.changed(chatId, news, by);
    computers.onStarted = (botId) => void sketchDesk.started(botId).catch(() => undefined);
  }
  return {
    planner,
    events,
    tasks,
    workspaces: ws,
    artifacts,
    runs,
    sandbox,
    capabilities: capabilityStore,
    capabilityEngine,
    auth: new AuthService(pool),
    criteria: new CriteriaStore(pool),
    knowledge,
    files,
    bots,
    chats: { store: chatStore, engine: chatEngine },
    instruments,
    buyer,
    questions,
    bench,
    jobTools,
    folders,
    missions,
    usage,
    sheet,
    knowledgeFolders,
    sketches,
    projects,
    pages,
    routines,
    sandboxProblem,
    equipment,
    library,
    models: choices.map(({ id, label }) => ({ id, label })),
    teamMemory,
    learning: { lessons: checkLessons, tools: sharedTools, instruments },
    computers,
    localHand,
    presets: labPresets,
    team,
    async close() {
      sketchDesk?.close();
      projects.stop();
      routines.stop();
      chatEngine.stopTimer();
      await chatEngine.shutdown();
      await tasks.settleAll();
      localHand?.close();
      await buyer?.settled();
      await computers?.close();
      // What this database no longer uses (removed bots, replaced layers) goes with it.
      if (!sandboxProblem) await sweepVolumes(runner, pool).catch(() => undefined);
      await pool.end();
    },
  };
}
