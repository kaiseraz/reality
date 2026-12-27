import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { BotView, EquipmentItem, OwnTool } from '@reality/schemas';
import { factsFromPyPi, type PyPiJson } from '../capabilities/catalog.ts';
import { queryOsv } from '../capabilities/engine.ts';
import {
  fetchDownloads,
  fetchNpmDownloads,
  fetchNpmFacts,
  MIN_AGE_DAYS,
  MIN_MONTHLY_DOWNLOADS,
} from '../capabilities/search.ts';
import type { BotComputers } from '../computer/computers.ts';
import { CONDA } from '../computer/toolbelt.ts';
import { installsIn } from '../computer/learned.ts';

/**
 * A bot's equipment. There is no list of what a field may use: a bot fetches what its work
 * needs, from wherever such things are published, and code decides what may run. What runs
 * only on the bot's own computer (no access to the person's machine, egress only to allowed
 * domains) it may install by itself once a check passes. A package counts as equipment only
 * after a test the bot chose has shown that it works.
 */

export type PackageManager = 'apt' | 'pip' | 'npm' | 'conda' | 'git';
export const PACKAGE_MANAGERS: PackageManager[] = ['apt', 'pip', 'npm', 'conda', 'git'];

const NAME: Record<PackageManager, RegExp> = {
  apt: /^[a-z0-9][a-z0-9.+-]{0,99}$/,
  pip: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
  npm: /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]{0,213}$/,
  conda: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
  git: /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/,
};

/** A repository with fewer stars than this is hardly used: too easy to plant, too little seen. */
export const MIN_REPO_STARS = 20;

export interface Vetting {
  ok: boolean;
  /** The version that was checked, and that is installed. */
  version: string | null;
  /** Why it may not be installed, in plain words. */
  reasons: string[];
  summary: string;
  /** Where its documentation is. */
  docs: string;
}

/**
 * A version as it may stand in a shell command: what a registry sends is somebody else's text,
 * and a version is installed by name. Anything that is not plainly a version is dropped, and
 * the package is then installed without one.
 */
export const safeVersion = (v: unknown): string | null =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+!-]{0,63}$/.test(v) ? v : null;

const parts = (v: string) => v.split('.').map((x) => Number.parseInt(x, 10) || 0);
const compare = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

/** Whether a Python version satisfies what a release asks for (">=3.9,!=3.9.7,<4"). */
export function runsOn(requires: string | null | undefined, python: string): boolean {
  const have = parts(python);
  return (requires ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .every((clause) => {
      const m = /^(>=|<=|==|!=|~=|>|<)\s*([0-9][0-9.]*?)(\.\*)?$/.exec(clause);
      if (!m) return true;
      const want = parts(m[2] ?? '');
      const c = compare(m[3] ? have.slice(0, want.length) : have, want);
      switch (m[1]) {
        case '>=':
          return c >= 0;
        case '<=':
          return c <= 0;
        case '>':
          return c > 0;
        case '<':
          return c < 0;
        case '!=':
          return c !== 0;
        case '~=':
          return c >= 0 && compare(have.slice(0, want.length - 1), want.slice(0, -1)) === 0;
        default:
          return c === 0;
      }
    });
}

/**
 * The newest finished release that runs on this computer's Python: the newest of all is often
 * made for a newer Python, and pip then says it does not exist. Null when none runs.
 */
export function releaseFor(doc: PyPiJson, python: string | undefined): string | null {
  if (!python || runsOn(doc.info.requires_python, python)) return doc.info.version;
  return (
    Object.entries(doc.releases ?? {})
      .filter(([v]) => /^\d+(\.\d+)*(\.post\d+)?$/.test(v))
      .filter(([, files]) => files.some((f) => !f.yanked && runsOn(f.requires_python, python)))
      .map(([v]) => v)
      .sort((a, b) => compare(parts(a), parts(b)))
      .at(-1) ?? null
  );
}

const days = (since: string | null | undefined, now: number) => {
  const t = since ? Date.parse(since) : NaN;
  return Number.isFinite(t) ? (now - t) / 86_400_000 : Infinity;
};

async function getJson(url: string, fetchImpl: typeof fetch): Promise<unknown> {
  try {
    const res = await fetchImpl(url, {
      headers: { accept: 'application/json', 'user-agent': 'reality-equipment-check' },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) return undefined;
    return await res.json();
  } catch {
    return undefined;
  }
}

/** Known vulnerabilities of exactly this version; null when the database cannot say. */
async function advisories(
  name: string,
  version: string,
  ecosystem: 'PyPI' | 'npm',
  fetchImpl: typeof fetch,
): Promise<string[] | null> {
  const found = await queryOsv(
    [{ name, version, in_base: false } as Parameters<typeof queryOsv>[0][number]],
    fetchImpl,
    ecosystem,
  );
  return found ? found.flatMap((v) => v.ids) : null;
}

/**
 * Whether a package may go on a bot's computer, from facts only code can see. The same rules
 * Reality uses for its own capabilities: it exists, it is not brand new, many people use it
 * (a look-alike of a known name is used by few), and its version has no known vulnerabilities.
 * A copyleft licence is fine here: nothing is redistributed from a bot's computer.
 */
export async function vetPackage(
  manager: PackageManager,
  name: string,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
  /** The Python the package is for. */
  python?: string,
): Promise<Vetting> {
  const no = (reason: string): Vetting => ({
    ok: false,
    version: null,
    reasons: [reason],
    summary: '',
    docs: '',
  });
  if (!NAME[manager].test(name)) return no(`"${name}" is not a valid ${manager} name`);
  // "Not there" and "could not ask" are different answers: a registry that is down must not
  // read as a package that does not exist, and must not let an unchecked package through.
  const unreachable = (what: string) =>
    no(
      `${what} could not be reached, so ${name} cannot be checked right now. Try again in a moment; do not install it another way meanwhile`,
    );
  const unchecked =
    'the vulnerability database could not be reached, so this version cannot be checked right now; try again in a moment';
  const reasons: string[] = [];
  switch (manager) {
    case 'apt':
      // The distribution's own archive: built and signed by Ubuntu, nothing to check from here.
      return { ok: true, version: null, reasons, summary: '', docs: `man ${name}` };
    case 'pip': {
      const doc = await getJson(
        `https://pypi.org/pypi/${encodeURIComponent(name)}/json`,
        fetchImpl,
      );
      if (doc === null) return no(`${name} is not on PyPI`);
      if (doc === undefined) return unreachable('PyPI');
      const facts = factsFromPyPi(name, doc as PyPiJson);
      const release = releaseFor(doc as PyPiJson, python);
      if (!release) return no(`no release of ${name} runs on this computer's Python ${python}`);
      facts.version = release;
      if (days(facts.firstReleased, now) < MIN_AGE_DAYS) {
        reasons.push(`first published less than ${MIN_AGE_DAYS} days ago`);
      }
      const downloads = await fetchDownloads(name, fetchImpl);
      if (downloads !== null && downloads < MIN_MONTHLY_DOWNLOADS) {
        reasons.push(
          `used by few people (${downloads} downloads last month, at least ${MIN_MONTHLY_DOWNLOADS} needed); it may be a look-alike of a known package`,
        );
      }
      const vulns = await advisories(name, facts.version, 'PyPI', fetchImpl);
      if (vulns === null) reasons.push(unchecked);
      if (vulns?.length) {
        reasons.push(`version ${facts.version} has known vulnerabilities (${vulns.join(', ')})`);
      }
      return {
        ok: reasons.length === 0,
        version: safeVersion(facts.version),
        reasons,
        summary: facts.summary,
        docs: `https://pypi.org/project/${name}/`,
      };
    }
    case 'npm': {
      const listed = await getJson(
        `https://registry.npmjs.org/${name.replace('/', '%2F')}`,
        fetchImpl,
      );
      if (listed === null) return no(`${name} is not on npm`);
      if (listed === undefined) return unreachable('The npm registry');
      const facts = await fetchNpmFacts(name, fetchImpl);
      if (!facts) return unreachable('The npm registry');
      if (days(facts.firstReleased, now) < MIN_AGE_DAYS) {
        reasons.push(`first published less than ${MIN_AGE_DAYS} days ago`);
      }
      const downloads = await fetchNpmDownloads(name, fetchImpl);
      if (downloads !== null && downloads < MIN_MONTHLY_DOWNLOADS) {
        reasons.push(
          `used by few people (${downloads} downloads last month, at least ${MIN_MONTHLY_DOWNLOADS} needed); it may be a look-alike of a known package`,
        );
      }
      const vulns = await advisories(name, facts.version, 'npm', fetchImpl);
      if (vulns === null) reasons.push(unchecked);
      if (vulns?.length) {
        reasons.push(`version ${facts.version} has known vulnerabilities (${vulns.join(', ')})`);
      }
      return {
        ok: reasons.length === 0,
        version: safeVersion(facts.version),
        reasons,
        summary: facts.summary,
        docs: `https://www.npmjs.com/package/${name}`,
      };
    }
    case 'conda': {
      const doc = (await getJson(
        `https://api.anaconda.org/package/conda-forge/${encodeURIComponent(name)}`,
        fetchImpl,
      )) as { latest_version?: string; summary?: string; created_at?: string } | null | undefined;
      if (doc === null) return no(`${name} is not on conda-forge`);
      if (doc === undefined) return unreachable('conda-forge');
      if (days(doc.created_at, now) < MIN_AGE_DAYS) {
        reasons.push(`on conda-forge for less than ${MIN_AGE_DAYS} days`);
      }
      return {
        ok: reasons.length === 0,
        version: safeVersion(doc.latest_version),
        reasons,
        summary: typeof doc.summary === 'string' ? doc.summary : '',
        docs: `https://anaconda.org/conda-forge/${name}`,
      };
    }
    case 'git': {
      const repo = (await getJson(`https://api.github.com/repos/${name}`, fetchImpl)) as
        | {
            created_at?: string;
            stargazers_count?: number;
            archived?: boolean;
            description?: string | null;
            html_url?: string;
            default_branch?: string;
          }
        | null
        | undefined;
      if (repo === null) return no(`github.com/${name} does not exist`);
      if (repo === undefined) return unreachable('GitHub');
      {
        if (days(repo.created_at, now) < MIN_AGE_DAYS) {
          reasons.push(`the repository is less than ${MIN_AGE_DAYS} days old`);
        }
        if ((repo.stargazers_count ?? 0) < MIN_REPO_STARS) {
          reasons.push(
            `few people use it (${repo.stargazers_count ?? 0} stars, at least ${MIN_REPO_STARS} needed)`,
          );
        }
      }
      return {
        ok: reasons.length === 0,
        version: safeVersion(repo.default_branch),
        reasons,
        summary: `${repo.description ?? ''}${repo.archived ? ' (archived: no longer maintained)' : ''}`,
        docs: `https://github.com/${name}`,
      };
    }
  }
}

/** The command that installs a vetted package, pinned to the version that was checked. */
export function installCommand(manager: PackageManager, name: string, version: string | null) {
  switch (manager) {
    case 'apt':
      return `sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ${name} || (sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ${name})`;
    case 'pip':
      return `python3 -m pip install -q ${version ? `'${name}==${version}'` : name}`;
    case 'npm':
      return `npm install -g --no-fund --no-audit ${version ? `${name}@${version}` : name}`;
    case 'conda':
      return `conda install -y -c conda-forge ${version ? `'${name}=${version}'` : name}`;
    case 'git': {
      const dir = `~/tools/${name.split('/')[1]}`;
      return `mkdir -p ~/tools && (test -d ${dir}/.git && git -C ${dir} pull -q || git clone -q --depth 1 https://github.com/${name}.git ${dir}) && echo ${dir}`;
    }
  }
}

const NPM_INSTALL = /\bnpm\s+(?:install|i|add)\s+(?:-\S+\s+)*([^;&|\n]*)/g;

/** The pip and npm packages a shell command installs: those come from public registries. */
export function registryInstalls(command: string): { manager: 'pip' | 'npm'; name: string }[] {
  const pip = installsIn(command)
    .filter((i) => i.manager === 'pip')
    .map((i) => ({ manager: 'pip' as const, name: i.package }));
  const npm: { manager: 'npm'; name: string }[] = [];
  for (const m of command.matchAll(NPM_INSTALL)) {
    for (const w of (m[1] ?? '').trim().split(/\s+/).filter(Boolean)) {
      if (w.startsWith('-')) continue;
      if (w.startsWith('>') || w.startsWith('2>') || w.startsWith('.') || w.startsWith('/')) break;
      // name@1.2.3 and @scope/name@1: the package is the name in front of the version.
      const name = w.replace(/^['"]|['"]$/g, '').replace(/(?!^)@[^/]*$/, '');
      if (NAME.npm.test(name)) npm.push({ manager: 'npm', name });
    }
  }
  return [...pip, ...npm];
}

const TOOL_NAME = /^[a-z][a-z0-9_]{1,30}$/;

interface EquipmentRow {
  kind: EquipmentItem['kind'];
  manager: string;
  name: string;
  version: string | null;
  need: string;
  status: EquipmentItem['status'];
  detail: string;
  docs: string;
  updated_at: Date;
}

interface ToolRow {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  command: string;
  uses: number;
}

const tail = (s: string, n = 600) => (s.length > n ? `…${s.slice(-n)}` : s).trim();

export class EquipmentService {
  constructor(
    private readonly deps: {
      pool: pg.Pool;
      computers: BotComputers | null;
      fetchImpl?: typeof fetch;
    },
  ) {}

  private get pool() {
    return this.deps.pool;
  }

  async list(botId: string): Promise<EquipmentItem[]> {
    const { rows } = await this.pool.query<EquipmentRow>(
      'SELECT * FROM bot_equipment WHERE bot_id = $1 ORDER BY kind, updated_at',
      [botId],
    );
    return rows.map((r) => ({
      kind: r.kind,
      manager: r.manager,
      name: r.name,
      version: r.version,
      need: r.need,
      status: r.status,
      detail: r.detail,
      updatedAt: r.updated_at.toISOString(),
    }));
  }

  async record(
    botId: string,
    item: Omit<EquipmentItem, 'updatedAt'> & { docs?: string },
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO bot_equipment (bot_id, kind, manager, name, version, need, status, detail, docs)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (bot_id, kind, manager, name) DO UPDATE SET version = $5,
         need = CASE WHEN $6 = '' THEN bot_equipment.need ELSE $6 END, status = $7, detail = $8,
         docs = CASE WHEN $9 = '' THEN bot_equipment.docs ELSE $9 END, updated_at = now()`,
      [
        botId,
        item.kind,
        item.manager,
        item.name,
        item.version,
        item.need.slice(0, 300),
        item.status,
        item.detail.slice(0, 1000),
        item.docs ?? '',
      ],
    );
  }

  /** What a tool server asked for on the card must be: kept until the person decides. */
  async specOf(
    botId: string,
    name: string,
  ): Promise<{ need: string; package?: string; domains: string[]; secrets: string[] } | null> {
    const { rows } = await this.pool.query<{ docs: string }>(
      `SELECT docs FROM bot_equipment WHERE bot_id = $1 AND kind = 'server' AND name = $2`,
      [botId, name],
    );
    try {
      const s = JSON.parse(rows[0]?.docs ?? '') as {
        need?: unknown;
        package?: unknown;
        domains?: unknown;
        secrets?: unknown;
      };
      const strings = (v: unknown) =>
        Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
      if (typeof s.need !== 'string') return null;
      return {
        need: s.need,
        ...(typeof s.package === 'string' ? { package: s.package } : {}),
        domains: strings(s.domains),
        secrets: strings(s.secrets),
      };
    } catch {
      return null;
    }
  }

  /** Those waiting for the person, for the card after onboarding. */
  async waiting(botId: string): Promise<EquipmentItem[]> {
    return (await this.list(botId)).filter((i) => i.status === 'waiting');
  }

  /**
   * Fetches a package onto the bot's own computer: checks it, installs exactly the checked
   * version, and runs the bot's test. Only a passed test makes it equipment.
   */
  async equip(
    bot: BotView,
    req: { manager: PackageManager; name: string; need: string; test: string },
  ): Promise<{ ok: boolean; text: string }> {
    const pc = this.deps.computers;
    if (!pc) return { ok: false, text: 'You have no computer here to equip.' };
    const base = { kind: 'package' as const, manager: req.manager, name: req.name, need: req.need };
    const vet = await vetPackage(
      req.manager,
      req.name,
      this.deps.fetchImpl,
      Date.now(),
      req.manager === 'pip' ? await this.pythonOf(bot.id) : undefined,
    );
    if (!vet.ok) {
      await this.record(bot.id, {
        ...base,
        version: vet.version,
        status: 'refused',
        detail: vet.reasons.join('; '),
      });
      return {
        ok: false,
        text: `Not installed: ${vet.reasons.join('; ')}. Take another package that does the same job, or build what you need yourself with register_tool.`,
      };
    }
    const install = await pc.exec(
      bot.id,
      installCommand(req.manager, req.name, vet.version),
      600,
      `installs ${req.name}`,
    );
    if (install.exitCode !== 0) {
      await this.record(bot.id, {
        ...base,
        version: vet.version,
        status: 'failed',
        detail: `install failed: ${tail(install.output, 400)}`,
      });
      return {
        ok: false,
        text: `Installing ${req.name} failed (exit ${install.exitCode}):\n${tail(install.output)}`,
      };
    }
    const version =
      req.manager === 'apt'
        ? (
            await pc.exec(bot.id, `dpkg-query -W -f='\${Version}' ${req.name}`, 30, false)
          ).output.trim() || null
        : vet.version;
    const test = await pc.exec(bot.id, req.test, 300, `tests ${req.name}`);
    const passed = test.exitCode === 0;
    await this.record(bot.id, {
      ...base,
      version,
      status: passed ? 'ready' : 'failed',
      detail: `test \`${req.test.slice(0, 200)}\` exited ${test.exitCode}: ${tail(test.output, 300)}`,
      docs: [vet.summary, vet.docs].filter(Boolean).join(' — '),
    });
    if (!passed) {
      return {
        ok: false,
        text: `${req.name} is installed, but your test failed (exit ${test.exitCode}):\n${tail(test.output)}\nFix the test or the setup, or take another package.${req.manager === 'conda' ? ` A Python library from conda belongs to conda's own Python: ${CONDA}/bin/python3.` : ''}`,
      };
    }
    return {
      ok: true,
      text: `${req.name}${version ? ` ${version}` : ''} is part of your equipment: your test passed.\n${tail(test.output, 400)}${vet.docs ? `\nIts documentation: ${vet.docs}. Your knowledge of its API may be out of date: read the docs of exactly this version before you rely on it.` : ''}`,
    };
  }

  /** The Python on a bot's computer; undefined when it does not say. */
  private async pythonOf(botId: string): Promise<string | undefined> {
    const out = await this.deps.computers?.exec(
      botId,
      'python3 -c "import sys; print(\'.\'.join(map(str, sys.version_info[:3])))"',
      30,
      false,
    );
    return /^\d+\.\d+\.\d+$/.exec(out?.output.trim() ?? '')?.[0];
  }

  /**
   * A command a bot runs on its computer installs from PyPI or npm: each package must pass the
   * same check as equip. The Ubuntu archive and conda-forge are the distributions' own.
   * Returns why the command may not run, or null.
   */
  async refuseInstalls(command: string, botId?: string): Promise<string | null> {
    const found = registryInstalls(command);
    if (found.length === 0) return null;
    const python =
      botId && found.some((f) => f.manager === 'pip') ? await this.pythonOf(botId) : undefined;
    const refused: string[] = [];
    for (const f of found.slice(0, 12)) {
      const vet = await vetPackage(f.manager, f.name, this.deps.fetchImpl, Date.now(), python);
      if (!vet.ok) refused.push(`${f.name}: ${vet.reasons.join('; ')}`);
    }
    return refused.length
      ? `Not run: ${refused.join(' | ')}. Take another package that does the job, or build it yourself.`
      : null;
  }

  /* ---------- Tools a bot builds for itself ---------- */

  async tools(botId: string): Promise<OwnTool[]> {
    const { rows } = await this.pool.query<ToolRow>(
      'SELECT * FROM bot_tools WHERE bot_id = $1 ORDER BY created_at',
      [botId],
    );
    return rows.map((r) => ({
      name: r.name,
      description: r.description,
      inputSchema: r.input_schema,
      command: r.command,
      uses: r.uses,
    }));
  }

  /** Runs a command on the bot's computer with the call's arguments as JSON in $TOOL_ARGS. */
  private async invoke(botId: string, command: string, args: unknown, label: string) {
    const pc = this.deps.computers;
    if (!pc) throw new Error('no computer');
    const file = `/tmp/reality-tool-args-${randomUUID()}.json`;
    await pc.writeFile(botId, file, JSON.stringify(args ?? {}));
    return pc.exec(
      botId,
      `export TOOL_ARGS_FILE=${file}; export TOOL_ARGS="$(cat ${file})"; ${command}; code=$?; rm -f ${file}; exit $code`,
      300,
      label,
    );
  }

  /**
   * Registers a tool the bot built: a command on its computer that reads its arguments as JSON
   * from $TOOL_ARGS. It is run once with the test arguments; only a passing run registers it.
   */
  async register(
    bot: BotView,
    t: {
      name: string;
      description: string;
      inputSchema: unknown;
      command: string;
      testArgs: unknown;
    },
  ): Promise<{ ok: boolean; text: string }> {
    if (!this.deps.computers) return { ok: false, text: 'You have no computer to build tools on.' };
    if (!TOOL_NAME.test(t.name)) {
      return { ok: false, text: 'A tool name is 2–31 lowercase letters, digits and _.' };
    }
    const schema = t.inputSchema as { type?: unknown; properties?: unknown } | null;
    if (!schema || schema.type !== 'object' || typeof schema.properties !== 'object') {
      return {
        ok: false,
        text: 'input_schema must be a JSON schema of type "object" with properties.',
      };
    }
    if (t.description.trim().length < 20) {
      return { ok: false, text: 'Describe in a sentence what the tool does and returns.' };
    }
    const run = await this.invoke(bot.id, t.command, t.testArgs, `tests its tool ${t.name}`);
    if (run.exitCode !== 0) {
      return {
        ok: false,
        text: `Not registered: the test run exited ${run.exitCode}.\n${tail(run.output)}`,
      };
    }
    const { rows } = await this.pool.query<{ n: string }>(
      'SELECT COUNT(*) AS n FROM bot_tools WHERE bot_id = $1 AND name <> $2',
      [bot.id, t.name],
    );
    if (Number(rows[0]?.n ?? 0) >= MAX_OWN_TOOLS) {
      return { ok: false, text: `You have ${MAX_OWN_TOOLS} tools; replace one by its name.` };
    }
    await this.pool.query(
      `INSERT INTO bot_tools (bot_id, name, description, input_schema, command)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (bot_id, name) DO UPDATE SET description = $3, input_schema = $4, command = $5`,
      [bot.id, t.name, t.description.slice(0, 600), JSON.stringify(schema), t.command],
    );
    return {
      ok: true,
      text: `Registered: you can now call ${OWN_PREFIX}${t.name} directly. Its test run printed:\n${tail(run.output, 400)}`,
    };
  }

  async runOwn(botId: string, name: string, args: unknown): Promise<{ ok: boolean; text: string }> {
    const tool = (await this.tools(botId)).find((t) => t.name === name);
    if (!tool) return { ok: false, text: `You have no tool ${name}.` };
    const out = await this.invoke(botId, tool.command, args, `uses its tool ${name}`);
    await this.pool.query('UPDATE bot_tools SET uses = uses + 1 WHERE bot_id = $1 AND name = $2', [
      botId,
      name,
    ]);
    return {
      ok: out.exitCode === 0,
      text: `Exit code ${out.exitCode}.\n${out.output.slice(-8000) || '(no output)'}`,
    };
  }
}

/** The names a bot's own tools have among its other tools. */
export const OWN_PREFIX = 'my_';
export const MAX_OWN_TOOLS = 20;
