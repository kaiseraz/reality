import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { BotComputers } from '../computer/computers.ts';

/**
 * Tools a bot built that every bot of the same person can use. A bot's own tool counts once it
 * exits 0; a shared tool must carry a check that says whether a result is right, and Reality
 * proves the check itself: it must pass the tool's real result and reject results that were
 * made wrong on purpose (empty, other numbers, cut short). A check that passes anything proves
 * nothing, so such a tool is not shared. Every later run is checked the same way, and a tool
 * whose check keeps failing for others is withdrawn: what spreads is what keeps holding.
 */

export const SHARED_PREFIX = 'lab_';
const NAME = /^[a-z][a-z0-9_]{1,30}$/;
const FILE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,60}(\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,60}){0,3}$/;
const MAX_FILES = 12;
const MAX_BYTES = 200_000;
/** A tool whose check failed this often for its users is no longer offered. */
export const WITHDRAW_AFTER = 3;
/** Places only the author's computer has: a shared tool brings what it needs in its files. */
const OUTSIDE = /(^|[\s'"=:(])(~\/|\$HOME\b|\$\{HOME\}|\/home\/|\/workspace\b)/;

export interface SharedTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  authorBot: string;
  uses: number;
  checkFails: number;
  status: 'active' | 'withdrawn';
  lastFailure: string;
}

export interface SharedToolInput {
  name: string;
  description: string;
  inputSchema: unknown;
  /** Its files, by path inside the tool's own folder. */
  files: Record<string, string>;
  /** Run once per computer before the first use, e.g. a pip install. */
  setup: string;
  command: string;
  /** Reads the result from $TOOL_OUTPUT_FILE (and the arguments from $TOOL_ARGS): exit 0 = right. */
  check: string;
  testArgs: unknown;
}

interface Row {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  author_bot: string;
  files: Record<string, string>;
  setup: string;
  command: string;
  check_cmd: string;
  hash: string;
  uses: number;
  check_fails: number;
  status: SharedTool['status'];
  last_failure: string;
}

const tail = (s: string, n = 600) => (s.length > n ? `…${s.slice(-n)}` : s).trim();
const dirOf = (name: string) => `$HOME/lab-tools/${name}`;

/**
 * Results made wrong on purpose, for proving a check: what a broken tool would print. Numbers
 * are moved by a third and a bit, so a check that compares with a known answer sees it.
 */
export function mutations(output: string): { what: string; text: string; required: boolean }[] {
  const out: { what: string; text: string; required: boolean }[] = [
    { what: 'an empty result', text: '', required: true },
  ];
  // A minus after a letter is a hyphen (IPC-2221), not a sign.
  const moved = output.replace(/(?<![A-Za-z0-9])-?\d+(\.\d+)?/g, (n) => {
    const v = Number(n);
    const w = v === 0 ? 7 : v * 1.37 + 1;
    return n.includes('.')
      ? w.toFixed(Math.min(6, (n.split('.')[1] ?? '').length))
      : String(Math.round(w));
  });
  if (moved !== output)
    out.push({ what: 'the result with other numbers', text: moved, required: true });
  const lines = output.trimEnd().split('\n');
  const cut =
    lines.length > 1
      ? lines.slice(0, Math.ceil(lines.length / 2)).join('\n')
      : output.slice(0, Math.ceil(output.length / 2));
  // Without numbers, cutting it short is the one change a check of content must see.
  if (cut.trim() && cut !== output) {
    out.push({ what: 'the result cut in half', text: cut, required: moved === output });
  }
  return out;
}

export class SharedTools {
  constructor(
    private readonly deps: {
      pool: pg.Pool;
      computers: BotComputers | null;
      /** Why a setup command may not run (a package that fails the equipment check), or null. */
      refuseInstalls?: (command: string) => Promise<string | null>;
    },
  ) {}

  /** Every caller checked that there is a computer before it got here. */
  private get pc(): BotComputers {
    if (!this.deps.computers) throw new Error('no computer');
    return this.deps.computers;
  }

  async forOwner(ownerId: string | null): Promise<SharedTool[]> {
    const { rows } = await this.deps.pool.query<Row>(
      `SELECT * FROM shared_tools WHERE owner_key = $1 AND status = 'active' ORDER BY uses DESC, created_at LIMIT 20`,
      [ownerId ?? ''],
    );
    return rows.map(view);
  }

  /** Every tool of the person, withdrawn ones too: what spread, how often it ran, what failed. */
  async all(ownerId: string | null): Promise<SharedTool[]> {
    const { rows } = await this.deps.pool.query<Row>(
      `SELECT * FROM shared_tools WHERE owner_key = $1 ORDER BY status, uses DESC, created_at LIMIT 100`,
      [ownerId ?? ''],
    );
    return rows.map(view);
  }

  /** The person withdraws a tool for every bot; a bot can share it again, checked anew. */
  async withdraw(ownerId: string | null, name: string): Promise<boolean> {
    const { rowCount } = await this.deps.pool.query(
      `UPDATE shared_tools SET status = 'withdrawn', updated_at = now(),
         last_failure = CASE WHEN last_failure = '' THEN 'Withdrawn by the person.' ELSE last_failure END
       WHERE owner_key = $1 AND name = $2 AND status = 'active'`,
      [ownerId ?? '', name],
    );
    return (rowCount ?? 0) > 0;
  }

  async get(ownerId: string | null, name: string): Promise<SharedTool | null> {
    const row = await this.row(ownerId, name);
    return row ? view(row) : null;
  }

  private async row(ownerId: string | null, name: string): Promise<Row | null> {
    const { rows } = await this.deps.pool.query<Row>(
      'SELECT * FROM shared_tools WHERE owner_key = $1 AND name = $2',
      [ownerId ?? '', name],
    );
    return rows[0] ?? null;
  }

  /** Puts the tool's files in its folder on this computer and runs its setup, once per version. */
  private async install(botId: string, name: string, t: Pick<Row, 'files' | 'setup' | 'hash'>) {
    const pc = this.pc;
    const dir = dirOf(name);
    const have = await pc.exec(botId, `cat ${dir}/.reality-hash 2>/dev/null`, 30, false);
    if (have.output.trim() === t.hash) return { ok: true, text: '' };
    await pc.exec(botId, `rm -rf ${dir} && mkdir -p ${dir}`, 30, false);
    for (const [path, content] of Object.entries(t.files)) {
      await pc.writeFile(botId, `~/lab-tools/${name}/${path}`, content);
    }
    if (t.setup.trim()) {
      const set = await pc.exec(
        botId,
        `cd ${dir} && (${t.setup})`,
        600,
        `sets up the tool ${name}`,
      );
      if (set.exitCode !== 0) {
        return { ok: false, text: `its setup exited ${set.exitCode}:\n${tail(set.output)}` };
      }
    }
    await pc.exec(botId, `echo ${t.hash} > ${dir}/.reality-hash`, 30, false);
    return { ok: true, text: '' };
  }

  /** Runs the tool in its folder: its result is what it prints, its errors come after a failure. */
  private async invoke(botId: string, name: string, command: string, args: unknown, label: string) {
    const pc = this.pc;
    const id = randomUUID();
    const argsFile = `/tmp/reality-lab-args-${id}.json`;
    const err = `/tmp/reality-lab-err-${id}`;
    await pc.writeFile(botId, argsFile, JSON.stringify(args ?? {}));
    return pc.exec(
      botId,
      `cd ${dirOf(name)} && export TOOL_ARGS_FILE=${argsFile} TOOL_ARGS="$(cat ${argsFile})"; (${command}) 2>${err}; code=$?; if [ $code -ne 0 ]; then echo "--- stderr ---"; tail -c 2000 ${err}; fi; rm -f ${argsFile} ${err}; exit $code`,
      300,
      label,
    );
  }

  /** Whether the check takes this result as right. */
  private async judge(botId: string, name: string, check: string, args: unknown, output: string) {
    const pc = this.pc;
    const id = randomUUID();
    const outFile = `/tmp/reality-lab-out-${id}`;
    const argsFile = `/tmp/reality-lab-args-${id}.json`;
    await pc.writeFile(botId, outFile, output);
    await pc.writeFile(botId, argsFile, JSON.stringify(args ?? {}));
    const r = await pc.exec(
      botId,
      `cd ${dirOf(name)} && export TOOL_OUTPUT_FILE=${outFile} TOOL_ARGS_FILE=${argsFile} TOOL_ARGS="$(cat ${argsFile})"; (${check}) </dev/null 2>&1; code=$?; rm -f ${outFile} ${argsFile}; exit $code`,
      120,
      false,
    );
    return { passed: r.exitCode === 0, text: tail(r.output, 300) };
  }

  /**
   * Shares a tool with every bot of the person, after proving it: its files alone run it, its
   * check passes its real result, and the check rejects results made wrong on purpose.
   */
  async publish(
    bot: { id: string; name: string },
    ownerId: string | null,
    t: SharedToolInput,
  ): Promise<{ ok: boolean; text: string }> {
    if (!this.deps.computers) return { ok: false, text: 'You have no computer to build tools on.' };
    const no = (text: string) => ({ ok: false, text: `Not shared: ${text}` });
    if (!NAME.test(t.name)) return no('a tool name is 2–31 lowercase letters, digits and _.');
    const schema = t.inputSchema as { type?: unknown; properties?: unknown } | null;
    if (!schema || schema.type !== 'object' || typeof schema.properties !== 'object') {
      return no('input_schema must be a JSON schema of type "object" with properties.');
    }
    if (t.description.trim().length < 30) {
      return no('describe in a sentence or two what it does, what it returns and in which units.');
    }
    const files = Object.entries(t.files ?? {});
    if (files.length === 0 || files.length > MAX_FILES) {
      return no(`give its files (1–${MAX_FILES}): a shared tool brings everything it runs.`);
    }
    const bad = files.find(([p, c]) => !FILE.test(p) || p.includes('..') || typeof c !== 'string');
    if (bad)
      return no(
        `"${bad[0]}" is not a file path inside the tool's folder (e.g. main.py, lib/units.py).`,
      );
    if (files.reduce((n, [, c]) => n + c.length, 0) > MAX_BYTES) {
      return no(`its files are larger than ${MAX_BYTES / 1000} kB.`);
    }
    for (const [what, cmd] of [
      ['command', t.command],
      ['check', t.check],
      ['setup', t.setup],
    ] as const) {
      if (OUTSIDE.test(cmd)) {
        return no(
          `its ${what} reaches outside its folder (~/, $HOME, /home, /workspace). It runs in its own folder on every computer: refer to its files by relative path.`,
        );
      }
    }
    if (!t.command.trim() || !t.check.trim()) return no('it needs a command and a check.');
    if (t.setup.trim() && this.deps.refuseInstalls) {
      const refused = await this.deps.refuseInstalls(t.setup);
      if (refused) return no(refused);
    }
    const existing = await this.row(ownerId, t.name);
    if (existing && existing.author_bot !== bot.id && existing.status === 'active') {
      return no(
        `a teammate's tool is already called ${SHARED_PREFIX}${t.name}; pick another name.`,
      );
    }
    const hash = createHash('sha256')
      .update(JSON.stringify([files.sort(), t.setup]))
      .digest('hex')
      .slice(0, 16);
    // From a clean folder: whatever only the author's computer has would show here.
    await this.deps.computers.exec(bot.id, `rm -rf ${dirOf(t.name)}`, 30, false);
    const setup = await this.install(bot.id, t.name, { files: t.files, setup: t.setup, hash });
    if (!setup.ok) return no(setup.text);
    const run = await this.invoke(
      bot.id,
      t.name,
      t.command,
      t.testArgs,
      `tests the tool ${t.name}`,
    );
    if (run.exitCode !== 0) return no(`its test run exited ${run.exitCode}.\n${tail(run.output)}`);
    if (!run.output.trim()) return no('its test run printed nothing: a tool prints its result.');
    const real = await this.judge(bot.id, t.name, t.check, t.testArgs, run.output);
    if (!real.passed) {
      return no(
        `its check rejects its own test result.\nResult: ${tail(run.output, 300)}\nCheck: ${real.text}`,
      );
    }
    const missed: string[] = [];
    const caught: string[] = [];
    for (const m of mutations(run.output)) {
      const j = await this.judge(bot.id, t.name, t.check, t.testArgs, m.text);
      if (!j.passed) caught.push(m.what);
      else if (m.required) missed.push(m.what);
    }
    if (missed.length) {
      return no(
        `its check also passes ${missed.join(' and ')}, so it does not tell a right result from a wrong one. Make the check compare the result for test_args with an answer you know (a hand calculation, a datasheet value, a textbook case), within a tolerance.`,
      );
    }
    await this.deps.pool.query(
      `INSERT INTO shared_tools (owner_key, name, author_bot, description, input_schema, files, setup,
         command, check_cmd, test_args, hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (owner_key, name) DO UPDATE SET author_bot = $3, description = $4,
         input_schema = $5, files = $6, setup = $7, command = $8, check_cmd = $9, test_args = $10,
         hash = $11, status = 'active', check_fails = 0, last_failure = '', updated_at = now()`,
      [
        ownerId ?? '',
        t.name,
        bot.id,
        t.description.slice(0, 600),
        JSON.stringify(schema),
        JSON.stringify(t.files),
        t.setup,
        t.command,
        t.check,
        JSON.stringify(t.testArgs ?? {}),
        hash,
      ],
    );
    return {
      ok: true,
      text: `Shared: every bot of this person now has ${SHARED_PREFIX}${t.name}. Its check passed the real result and rejected ${caught.join(', ')}. Every run is checked the same way; after ${WITHDRAW_AFTER} failed checks it is withdrawn.\nTest result:\n${tail(run.output, 400)}`,
    };
  }

  /** Runs a shared tool on this bot's computer and checks its result. */
  async run(
    bot: { id: string },
    ownerId: string | null,
    name: string,
    args: unknown,
  ): Promise<{ ok: boolean; text: string }> {
    if (!this.deps.computers) return { ok: false, text: 'You have no computer to run it on.' };
    const t = await this.row(ownerId, name);
    if (!t || t.status !== 'active') {
      return {
        ok: false,
        text: `There is no shared tool ${SHARED_PREFIX}${name}${t ? ' any more: it was withdrawn' : ''}.`,
      };
    }
    const setup = await this.install(bot.id, name, t);
    if (!setup.ok) return this.failed(t, ownerId, `On this computer ${setup.text}`);
    const out = await this.invoke(bot.id, name, t.command, args, `uses the tool ${name}`);
    await this.deps.pool.query(
      'UPDATE shared_tools SET uses = uses + 1 WHERE owner_key = $1 AND name = $2',
      [ownerId ?? '', name],
    );
    if (out.exitCode !== 0) {
      return {
        ok: false,
        text: `Exit code ${out.exitCode}.\n${out.output.slice(-6000) || '(no output)'}`,
      };
    }
    const j = await this.judge(bot.id, name, t.check_cmd, args, out.output);
    if (!j.passed) {
      return this.failed(
        t,
        ownerId,
        `${out.output.slice(-4000)}\n\nIts check REJECTED this result, so do not rely on it: ${j.text}`,
      );
    }
    return { ok: true, text: `${out.output.slice(-8000)}\n\n(Its check passed this result.)` };
  }

  private async failed(t: Row, ownerId: string | null, text: string) {
    const { rows } = await this.deps.pool.query<{ check_fails: number }>(
      `UPDATE shared_tools SET check_fails = check_fails + 1, last_failure = $3, updated_at = now(),
         status = CASE WHEN check_fails + 1 >= $4 THEN 'withdrawn' ELSE status END
       WHERE owner_key = $1 AND name = $2 RETURNING check_fails`,
      [ownerId ?? '', t.name, text.slice(-500), WITHDRAW_AFTER],
    );
    const gone = (rows[0]?.check_fails ?? 0) >= WITHDRAW_AFTER;
    return {
      ok: false,
      text: `${text}${gone ? `\n\n${SHARED_PREFIX}${t.name} failed its check ${WITHDRAW_AFTER} times and is withdrawn for everyone. Do the work another way, or fix it and share it again.` : ''}`,
    };
  }
}

const view = (r: Row): SharedTool => ({
  name: r.name,
  description: r.description,
  inputSchema: r.input_schema,
  authorBot: r.author_bot,
  uses: r.uses,
  checkFails: r.check_fails,
  status: r.status,
  lastFailure: r.last_failure,
});
