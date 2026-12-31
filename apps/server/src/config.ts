import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { ModelConfig } from './llm/structured.ts';

/** <repo>/.data/artifacts — git-ignored, outside any package directory. */
const DEFAULT_ARTIFACT_DIR = fileURLToPath(new URL('../../../.data/artifacts', import.meta.url));
/** <repo>/.data/capabilities — staged wheels and isolated capability layers. */
const DEFAULT_CAPABILITY_DIR = fileURLToPath(
  new URL('../../../.data/capabilities', import.meta.url),
);
/**
 * ~/.reality/local-hand: the little model that operates desktops, 3.4 GB once fetched. Not beside
 * the other data: a project folder is often synchronised with a cloud, and an installed app's own
 * folder cannot be written to.
 */
const DEFAULT_LOCAL_HAND_DIR = join(homedir(), '.reality', 'local-hand');

/** <repo>/samples — example datasets offered on the start screen. */
const DEFAULT_SAMPLES_DIR = fileURLToPath(new URL('../../../samples', import.meta.url));

/** Optional setting; an empty value (e.g. `VAR=` in compose) counts as unset. */
const optionalString = () =>
  z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).optional());

const ConfigSchema = z.object({
  SAMPLES_DIR: z.string().min(1).default(DEFAULT_SAMPLES_DIR),
  /**
   * on = accounts and login (the first account created becomes admin); each task belongs
   * to its creator. off = single-user mode without login, for local development and tests.
   */
  AUTH: z.enum(['on', 'off']).default('on'),
  /** Built web app to serve (production); unset in development, where Vite serves it. */
  WEB_DIST: optionalString(),
  /** Mark the session cookie Secure (set when serving over HTTPS). */
  COOKIE_SECURE: z.enum(['true', 'false']).default('false'),
  ARTIFACT_DIR: z.string().min(1).default(DEFAULT_ARTIFACT_DIR),
  CAPABILITY_DIR: z.string().min(1).default(DEFAULT_CAPABILITY_DIR),
  /** Optional: raises GitHub's limit when bots look for skills. Sent to api.github.com only. */
  GITHUB_TOKEN: z.string().min(1).optional(),
  /** Encrypts API keys people give tool servers. Without it, a key file in CAPABILITY_DIR is used. */
  SECRET_KEY: z.string().min(16).optional(),
  SERVER_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  SERVER_HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.url().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  /**
   * auto = Claude when an API key is configured, otherwise the built-in rule-based
   * planner. fake = a trivial planner for tests.
   */
  PLANNER: z
    .enum(['auto', 'kimi', 'deepseek', 'anthropic', 'meta', 'rules', 'fake'])
    .default('auto'),
  /** DeepSeek (Anthropic-compatible endpoint): bearer token, sent only to DEEPSEEK_BASE_URL. */
  DEEPSEEK_API_KEY: optionalString(),
  /** deepseek-v4-pro or deepseek-flash (cheaper, faster). */
  DEEPSEEK_MODEL: z.string().min(1).default('deepseek-v4-pro'),
  DEEPSEEK_BASE_URL: optionalString(),
  /** Moonshot's Kimi (K3): bearer token, sent only to KIMI_BASE_URL. Also read as MOONSHOT_API_KEY. */
  KIMI_API_KEY: optionalString(),
  MOONSHOT_API_KEY: optionalString(),
  /** kimi-k3.1-pro or kimi-k3; GET /v1/models with your key lists what your account has. */
  KIMI_MODEL: z.string().min(1).default('kimi-k3.1-pro'),
  KIMI_BASE_URL: optionalString(),
  /** Meta Model API (Muse Spark): bearer token, sent only to META_BASE_URL. */
  META_MODEL_API_KEY: optionalString(),
  META_MODEL: z.string().min(1).default('muse-spark-1.3'),
  META_BASE_URL: optionalString(),
  /**
   * What model use costs, per million tokens in and out, in MODEL_PRICE_UNIT (for example
   * credits or €). Mission budgets are counted in this unit. Without prices, a call costs
   * its tokens in thousands ("k tokens").
   */
  MODEL_PRICE_INPUT: z.coerce.number().nonnegative().optional(),
  MODEL_PRICE_OUTPUT: z.coerce.number().nonnegative().optional(),
  /** Per million tokens read from the provider's prompt cache; default: a tenth of input. */
  MODEL_PRICE_CACHED: z.coerce.number().nonnegative().optional(),
  /**
   * How often an independent senior reviews a specialist's work before it is handed in.
   * Each round is several model calls: 0 switches reviews off, 1 is the default.
   */
  REVIEW_ROUNDS: z.coerce.number().int().min(0).max(3).default(1),
  /** Keeps this computer from sleeping while a mission runs. off: it may sleep. */
  KEEP_AWAKE: z.enum(['on', 'off']).default('on'),
  MODEL_PRICE_UNIT: optionalString(),
  /** Literature search endpoint (default: the public OpenAlex API). */
  OPENALEX_URL: optionalString(),
  /** Optional contact address for OpenAlex's polite pool. */
  OPENALEX_MAILTO: optionalString(),
  SANDBOX_IMAGE: z.string().min(1).default('reality-sandbox-python:dev'),
  DOCKER_BIN: optionalString(),
  /** Each bot's own computer (open-source sandbox image, see README); off disables the feature. */
  COMPUTERS: z.enum(['on', 'off']).default('on'),
  /**
   * Whether a small model (Claude Haiku) does the routine clicking on a bot's desktop after the
   * bot's plan. Cheaper; off until a real run has shown that the work is as good.
   */
  DESKTOP_HELPER: z.enum(['on', 'off']).default('off'),
  /**
   * A little model on this machine can do the routine clicking on a bot's desktop: free, after the
   * bot's plan, and the bot judges the result. app: the person switches it on under Costs, which
   * fetches it once (3.4 GB); until then nothing changes. off: it is not offered at all.
   */
  LOCAL_HAND: z.enum(['app', 'off']).default('app'),
  LOCAL_HAND_DIR: z.string().min(1).default(DEFAULT_LOCAL_HAND_DIR),
  /** A llama.cpp server that already runs with the model and its add-on, instead of an own one. */
  LOCAL_HAND_URL: optionalString(),
  COMPUTER_IMAGE: z.string().min(1).default('ghcr.io/agent-infra/sandbox:1.11.0'),
  /**
   * Whether the bench may look for programs it is missing by itself: a model searches Debian and
   * writes the script that drives what it found. Costs model calls and downloads, so it is off
   * until a person turns it on; off, the bench uses what is on this machine and says what it lacks.
   */
  LAB_BUYING: z.enum(['on', 'off']).default('off'),
  /** How much disk the fetched programs may take together, in GB; the longest unused go first. */
  LAB_DISK_GB: z.coerce.number().positive().default(20),
  /** Copies a chat's work to a folder on this machine; off on a server, where people are elsewhere. */
  PROJECT_FOLDERS: z.enum(['on', 'off']).default('on'),
  /** Where new project folders go (default: Reality in the person's documents). */
  PROJECTS_DIR: optionalString(),
  /**
   * Per-run working directories, bind-mounted into sandboxes (default: OS temp dir).
   * When the server itself runs in a container, this and CAPABILITY_DIR must be the
   * same paths inside the container and on the Docker host.
   */
  RUN_DIR: optionalString(),
  /**
   * OCI runtime for sandboxes. "runsc" (gVisor) puts a user-space kernel between untrusted
   * code and the host kernel; recommended for multi-user servers. Unset = Docker's default.
   */
  SANDBOX_RUNTIME: optionalString(),
  PLANNER_MODEL: z.string().default('claude-sonnet-5-6'),
  /** Test hook: artificial delay per executed step, to make crash/resume observable. */
  FAKE_STEP_DELAY_MS: z.coerce.number().int().nonnegative().default(0),
});

export type Config = z.infer<typeof ConfigSchema>;

/** Fails fast on malformed configuration instead of discovering it mid-task. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = ConfigSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export type PlannerKind = 'kimi' | 'deepseek' | 'anthropic' | 'meta' | 'rules' | 'fake';

/** The Kimi key, under either of its names. */
export const kimiKey = (config: Config) => config.KIMI_API_KEY ?? config.MOONSHOT_API_KEY;

/**
 * auto: Kimi when a Kimi key is configured (what Reality's bots run on), else DeepSeek with a
 * DeepSeek key, else Meta's models with a Meta key, else Claude with an Anthropic key, else the
 * built-in rule-based planner. PLANNER=deepseek picks DeepSeek even when other keys are there.
 */
export function resolvePlannerKind(config: Config): PlannerKind {
  if (config.PLANNER !== 'auto') return config.PLANNER;
  if (kimiKey(config)) return 'kimi';
  if (config.DEEPSEEK_API_KEY) return 'deepseek';
  if (config.META_MODEL_API_KEY) return 'meta';
  return config.ANTHROPIC_API_KEY ? 'anthropic' : 'rules';
}

const deepseekConfig = (config: Config, key: string, model = config.DEEPSEEK_MODEL) => ({
  provider: 'deepseek' as const,
  model,
  apiKey: key,
  ...(config.DEEPSEEK_BASE_URL ? { baseURL: config.DEEPSEEK_BASE_URL } : {}),
});

/** The model behind the bots, the planner, analyst and project planner, or undefined without one. */
export function modelConfig(config: Config): ModelConfig | undefined {
  const kind = resolvePlannerKind(config);
  const kimi = kimiKey(config);
  if (kind === 'kimi' && kimi) {
    return {
      provider: 'kimi',
      model: config.KIMI_MODEL,
      apiKey: kimi,
      ...(config.KIMI_BASE_URL ? { baseURL: config.KIMI_BASE_URL } : {}),
    };
  }
  if (kind === 'deepseek' && config.DEEPSEEK_API_KEY) {
    return deepseekConfig(config, config.DEEPSEEK_API_KEY);
  }
  if (kind === 'meta' && config.META_MODEL_API_KEY) {
    return {
      provider: 'meta',
      model: config.META_MODEL,
      apiKey: config.META_MODEL_API_KEY,
      ...(config.META_BASE_URL ? { baseURL: config.META_BASE_URL } : {}),
    };
  }
  if (kind === 'anthropic' && config.ANTHROPIC_API_KEY) {
    return { provider: 'anthropic', model: config.PLANNER_MODEL, apiKey: config.ANTHROPIC_API_KEY };
  }
  return undefined;
}

/** A model a bot can be put on: one per configured key and known model of that provider. */
export interface ModelChoice {
  /** provider:model, as a bot stores it. */
  id: string;
  label: string;
  config: ModelConfig;
}

/**
 * The models bots can run on, from the keys that are configured: nothing is offered that could
 * not answer. Each key brings its configured model and the provider's other current ones.
 */
export function availableModels(config: Config): ModelChoice[] {
  const out: ModelChoice[] = [];
  const add = (c: ModelConfig, label: string) => {
    const id = `${c.provider}:${c.model}`;
    if (!out.some((o) => o.id === id)) out.push({ id, label, config: c });
  };
  const kimi = kimiKey(config);
  if (kimi) {
    for (const model of [config.KIMI_MODEL, 'kimi-k3.1-pro', 'kimi-k3']) {
      add(
        {
          provider: 'kimi',
          model,
          apiKey: kimi,
          ...(config.KIMI_BASE_URL ? { baseURL: config.KIMI_BASE_URL } : {}),
        },
        `Kimi · ${model}`,
      );
    }
  }
  if (config.DEEPSEEK_API_KEY) {
    for (const model of [config.DEEPSEEK_MODEL, 'deepseek-v4-pro', 'deepseek-flash']) {
      add(deepseekConfig(config, config.DEEPSEEK_API_KEY, model), `DeepSeek · ${model}`);
    }
  }
  if (config.ANTHROPIC_API_KEY) {
    for (const model of [
      config.PLANNER_MODEL,
      'claude-sonnet-5-6',
      'claude-opus-5-6',
      'claude-haiku-5-5',
    ]) {
      add({ provider: 'anthropic', model, apiKey: config.ANTHROPIC_API_KEY }, `Claude · ${model}`);
    }
  }
  if (config.META_MODEL_API_KEY) {
    add(
      {
        provider: 'meta',
        model: config.META_MODEL,
        apiKey: config.META_MODEL_API_KEY,
        ...(config.META_BASE_URL ? { baseURL: config.META_BASE_URL } : {}),
      },
      `Meta · ${config.META_MODEL}`,
    );
  }
  return out;
}
