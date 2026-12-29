import { projectFolder } from '../computer/computers.ts';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import {
  ContractCheck,
  type BotView,
  type ChatCard,
  type ContractStatus,
  type TeamMember,
} from '@reality/schemas';
import { ROLE_LOOK, type BotService } from '../bots/bots.ts';
import type { ChatStore, Chat } from '../chat/store.ts';
import type { BotComputers } from '../computer/computers.ts';
import type { CheckResult } from '../orchestrator/graph.ts';
import type { TaskService } from '../tasks/task-service.ts';
import type { Experience } from './forge.ts';
import type { Library } from '../bots/library.ts';
import { DOSSIER_PATH, researchCheckCommand, researchOf, type ResearchState } from './research.ts';

/**
 * The team behind the lead. The lead proposes specialists for a job; once the person hires
 * the team, every specialist gets a contract: a mission, a deliverable, a budget and a check
 * that code runs. A bot never declares its own contract met, and neither does the lead.
 * Specialists rest between jobs with their record (met and failed contracts, counted by
 * code) and the skills they saved, so the lead can hire proven bots again.
 */

export interface Contract {
  id: string;
  chatId: string;
  botId: string;
  mission: string;
  deliverable: string;
  check: ContractCheck;
  deadline: string;
  status: ContractStatus;
  evidence: string;
  cardMessageId: number | null;
  boardTaskId: number | null;
  /** Teammates (bot ids) whose contracts this work builds on: it starts once theirs are met. */
  after: string[];
  /** When it was met, failed or released; null while it is open. */
  closedAt?: string | null;
}

interface ContractRow {
  id: string;
  chat_id: string;
  bot_id: string;
  mission: string;
  deliverable: string;
  check_spec: ContractCheck;
  deadline: Date;
  status: ContractStatus;
  evidence: string;
  card_message_id: string | null;
  board_task_id: number | null;
  after_bots: string[] | null;
  closed_at: Date | null;
}

const toContract = (r: ContractRow): Contract => ({
  id: r.id,
  chatId: r.chat_id,
  botId: r.bot_id,
  mission: r.mission,
  deliverable: r.deliverable,
  check: r.check_spec,
  deadline: r.deadline.toISOString(),
  status: r.status,
  evidence: r.evidence,
  closedAt: r.closed_at?.toISOString() ?? null,
  cardMessageId: r.card_message_id === null ? null : Number(r.card_message_id),
  boardTaskId: r.board_task_id,
  after: r.after_bots ?? [],
});

/** A shell step that only shows a file is there (or prints something), not what is in it. */
const PRESENCE_ONLY =
  /^(?:test\s+-[efsdr]\s+\S+|\[\[?\s+-[efsdr]\s+\S+\s+\]\]?|ls(?:\s+\S+)*|echo(?:\s.*)?|printf(?:\s.*)?|true|:|stat\s+\S+|file\s+\S+|wc\s+-c\s+\S+|cat\s+\S+\s*>\s*\/dev\/null)$/;

/**
 * Why a contract's check proves nothing about the work, or null when it tests the work. A
 * check that only finds the file passes an empty or wrong deliverable: a board with another
 * circuit's nets was "met" that way.
 */
export function weakCheck(c: ContractCheck): string | null {
  if (c.type === 'task' || c.type === 'part' || c.type === 'research') return null;
  if (c.type === 'file') {
    return c.contains && c.contains.trim().length >= 3
      ? null
      : 'it only looks whether the file is there';
  }
  if (!c.command) return null;
  const steps = c.command
    .split(/&&|\|\|?|;|\n/)
    .map((s) => s.trim().replace(/^!\s*/, ''))
    .filter(Boolean);
  return steps.length > 0 && steps.every((s) => PRESENCE_ONLY.test(s))
    ? 'it only looks whether the file is there'
    : null;
}

export interface Skill {
  name: string;
  description: string;
  filename: string;
  createdBy: string | null;
  uses: number;
}

/** A check in words, for the contract card and the bot's brief. */
export function describeCheck(c: ContractCheck): string {
  switch (c.type) {
    case 'command':
      return `\`${c.command}\` exits 0 in the project folder`;
    case 'file':
      return `${c.path} exists on its computer${c.contains ? ` and contains "${c.contains}"` : ''}`;
    case 'task':
      return 'a lab task or bench experiment it ran passes independent verification';
    case 'part':
      return 'its parts are in the sketch: every proof passed in the lab, and they fit';
    case 'research':
      return 'its research holds: linked sources, and where each number comes from (two sources of different origin, or marked as single source)';
    case 'review':
      return c.command
        ? `\`${c.command}\` exits 0 in the project folder, and then you accept it`
        : 'you accept it';
  }
}

/**
 * The shell test behind a file check. A leading ~ has to stay outside the quotes, or the shell
 * looks for a folder literally named "~". STEP files shout their keywords, so case does not count.
 */
export function fileCheckCommand(path: string, contains?: string): string {
  const quote = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;
  const file = /^~(\/|$)/.test(path) ? `"$HOME"${quote(path.slice(1))}` : quote(path);
  const text = contains
    ? `elif ! grep -qiF -- ${quote(contains)} ${file}; then echo NO_TEXT; false; `
    : '';
  return `if ! test -s ${file}; then echo NO_FILE; false; ${text}fi`;
}

/**
 * A check command as it runs: in the chat's project folder, where the team's work is, the same
 * place a file check looks. It ran in the bot's home, so a teammate copied its finished work
 * there for the check to find it. Where the folder is missing, the home it was.
 */
export function inProjectFolder(chatId: string, cmd: string): string {
  return `cd '${projectFolder(chatId)}' 2>/dev/null || cd ~/workspace 2>/dev/null; ${cmd}`;
}

/** A string as one word for the shell. */
const quoteShell = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;

/** Code stays as it is in the blank test: only the work's data is emptied. */
const CODE_FILE =
  /\.(py|sh|bash|js|mjs|cjs|ts|rb|jl|m|r|pl|c|h|cc|cpp|hpp|rs|go|java|ipynb)$|(^|\/)Makefile$/i;
/** The blank test could not be made (no folder, too large, no work data changed): no verdict. */
export const BLANK_SKIPPED = 97;

/**
 * A shell script that runs a contract's check once more on a copy of the project folder in
 * which every data file written since the contract began is empty (code stays). A check that
 * passes there does not look at the work: a board check that prints PASS passed empty boards.
 * Exits 0 when the check passes on blank work, BLANK_SKIPPED when there was nothing to blank.
 */
export function blankCheckScript(folder: string, copy: string, since: string, cmd: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'"'"'`)}'`;
  const code = CODE_FILE.source.replace(/'/g, '');
  return [
    `src=${q(folder)}; dst=${q(copy)}; rm -rf "$dst"`,
    `[ -d "$src" ] || exit ${BLANK_SKIPPED}`,
    `[ "$(du -sm "$src" | cut -f1)" -gt 500 ] && exit ${BLANK_SKIPPED}`,
    `cp -a "$src" "$dst" || exit ${BLANK_SKIPPED}`,
    `n=0`,
    `while IFS= read -r -d '' f; do`,
    `  printf '%s' "$f" | grep -Eiq '${code}' && continue`,
    `  : > "$f"; n=$((n+1))`,
    `done < <(find "$dst" -type f -newermt ${q(since)} ! -path '*/.git/*' -print0)`,
    `[ "$n" -eq 0 ] && { rm -rf "$dst"; exit ${BLANK_SKIPPED}; }`,
    // A check that names the folder by its full path is pointed at the copy.
    `cd "$dst" && ( ${cmd.split(folder).join(copy)} ) >/dev/null 2>&1; code=$?; rm -rf "$dst"; [ "$code" -eq ${BLANK_SKIPPED} ] && code=1; exit $code`,
  ].join('\n');
}

export class TeamError extends Error {}

/** A teammate who takes over, and the line in the room that hands the work to them. */
export interface Handover {
  botId: string;
  text: string;
}

/** Shorter than this, a self-review cannot have gone through a quality bar. */
export const SELF_REVIEW_MIN = 80;

export class TeamService {
  constructor(
    private readonly deps: {
      pool: pg.Pool;
      bots: BotService;
      store: ChatStore;
      tasks: TaskService;
      computers: BotComputers | null;
      /** Where a researcher's sources go to the teammates who build on its dossier. */
      library?: Library;
      log?: { error: (obj: unknown, msg?: string) => void };
    },
  ) {}

  private get pool() {
    return this.deps.pool;
  }

  /* ---------- Hiring ---------- */

  /**
   * Hires the proposed team into the chat: resting bots come back, missing ones are created
   * with a look that fits their role. Each gets a contract (with a card and a board task),
   * its web domains and, in the background, its computer prepared.
   */
  async hire(
    chat: Chat,
    lead: BotView,
    members: TeamMember[],
    goal: string,
  ): Promise<{ bot: BotView; contract: Contract }[]> {
    const hired: { bot: BotView; contract: Contract }[] = [];
    const picked: { bot: BotView; m: TeamMember }[] = [];
    const owned = await this.deps.bots.list(
      chat.ownerId ? { id: chat.ownerId, role: 'member' } : undefined,
    );
    for (const m of members) {
      // Reuse before creating: the lead's explicit pick, else a bot it already has
      // under this name and role. Without the name match, a proposal that names an
      // existing specialist ("Mila") silently cloned her as "Mila 2".
      const again =
        (m.reuseBotId ? owned.find((b) => b.id === m.reuseBotId && !b.isMain) : undefined) ??
        owned.find(
          (b) =>
            !b.isMain &&
            b.role === m.role &&
            b.name.toLowerCase() === m.name.trim().toLowerCase() &&
            !picked.some((p) => p.bot.id === b.id),
        );
      // A rehired bot keeps the profile it has, with the lessons that belong to it; one
      // that never had a profile gets this one.
      if (again && !again.expertise && m.expertise) {
        await this.deps.bots.setExpertise(again.id, m.expertise);
        again.expertise = m.expertise;
      }
      const bot =
        again ??
        (await this.deps.bots.create(
          {
            name: uniqueName(
              m.name,
              owned.map((b) => b.name),
            ),
            role: m.role,
            // Its character; what it is to do is in its contract, not in who it is.
            persona: (m.personality ?? '').slice(0, 600),
            figure: ROLE_LOOK[m.role].figure,
            color: ROLE_LOOK[m.role].color,
            ...(m.expertise ? { expertise: m.expertise } : {}),
          },
          chat.ownerId,
        ));
      owned.push(bot);
      await this.deps.bots.setResting(bot.id, false, lead.id);
      // A ready expert comes with its field, tools and checks: it does not equip itself first.
      if (m.expert) await this.deps.bots.markOnboarded(bot.id);
      picked.push({ bot, m });
    }
    // Who builds on whom, by the names in the proposal (a hired bot may carry another name).
    const byName = new Map(picked.map((p) => [p.m.name.trim().toLowerCase(), p.bot]));
    for (const { bot, m } of picked) {
      const after = [
        ...new Set(
          (m.after ?? [])
            .map((n) => byName.get(n.trim().replace(/^@/, '').toLowerCase()))
            .filter((b): b is BotView => Boolean(b) && b?.id !== bot.id),
        ),
      ];
      const contract = await this.open(chat, bot, m, after);
      hired.push({ bot: { ...bot, resting: false }, contract });
      await this.shareResearch(chat.id, bot.id);
      if (this.deps.computers) {
        for (const d of m.domains) {
          await this.deps.computers.allow(bot.id, d, chat.ownerId).catch(() => undefined);
        }
        // A hired specialist gets its own computer at once, so its desktop is there to watch.
        void this.deps.computers
          .ensure(bot.id)
          .catch((err: unknown) => this.deps.log?.error({ err }, 'computer start at hire'));
        if (m.setup) {
          const setup = m.setup;
          // Preparing a computer can take minutes; the specialist starts meanwhile.
          void this.deps.computers
            .exec(bot.id, setup, 600)
            .catch((err: unknown) => this.deps.log?.error({ err }, 'computer setup'));
        }
      }
    }
    const ids = [...new Set([lead.id, ...chat.botIds, ...hired.map((h) => h.bot.id)])];
    await this.deps.store.setMembers(chat.id, ids, chat.kind === 'dm' ? goal : undefined);
    return hired;
  }

  private async open(
    chat: Chat,
    bot: BotView,
    m: TeamMember,
    after: BotView[] = [],
  ): Promise<Contract> {
    const id = randomUUID();
    const deadline = new Date(Date.now() + m.budgetMinutes * 60_000);
    const check = ContractCheck.parse(m.check);
    const task = await this.deps.store.createTask(chat.id, m.deliverable, bot.id);
    const card: ChatCard = {
      kind: 'contract',
      contractId: id,
      botId: bot.id,
      botName: bot.name,
      mission: m.mission,
      deliverable: m.deliverable,
      check: describeCheck(check),
      deadline: deadline.toISOString(),
      status: 'active',
      ...(after.length ? { after: after.map((b) => b.name) } : {}),
    };
    const msg = await this.deps.store.add(chat.id, { role: 'card', botId: bot.id, card });
    await this.pool.query(
      `INSERT INTO bot_contracts (id, chat_id, bot_id, mission, deliverable, check_spec,
              deadline, status, card_message_id, board_task_id, after_bots)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9, $10)`,
      [
        id,
        chat.id,
        bot.id,
        m.mission,
        m.deliverable,
        JSON.stringify(check),
        deadline,
        msg.id,
        task.id,
        after.map((b) => b.id),
      ],
    );
    const c = await this.contract(id);
    if (!c) throw new Error('contract vanished');
    return c;
  }

  /* ---------- Contracts ---------- */

  async contract(id: string): Promise<Contract | undefined> {
    const { rows } = await this.pool.query<ContractRow>(
      'SELECT * FROM bot_contracts WHERE id = $1',
      [id],
    );
    return rows[0] ? toContract(rows[0]) : undefined;
  }

  /**
   * Contracts whose turn a restart may have cut off: open, in time, in a chat that was active in
   * the last half hour, and with nothing they build on still open. What each bot was doing lived
   * in memory; these are the bots to wake.
   */
  async interrupted(): Promise<Contract[]> {
    const { rows } = await this.pool.query<ContractRow>(
      `SELECT c.* FROM bot_contracts c
        WHERE c.status = 'active' AND c.deadline > now()
          AND EXISTS (SELECT 1 FROM chat_messages m
                       WHERE m.chat_id = c.chat_id AND m.created_at > now() - interval '30 minutes')
        ORDER BY c.created_at`,
    );
    const out: Contract[] = [];
    for (const c of rows.map(toContract)) if (!(await this.waitingOn(c)).length) out.push(c);
    return out;
  }

  /** Whether the bot is equipped now: it may have finished its onboarding during this turn. */
  async onboarded(botId: string): Promise<boolean> {
    return (await this.deps.bots.get(botId))?.onboarded !== false;
  }

  /** The bot's open contract in this chat (active or waiting for review). */
  async openContract(chatId: string, botId: string): Promise<Contract | undefined> {
    const { rows } = await this.pool.query<ContractRow>(
      `SELECT * FROM bot_contracts WHERE chat_id = $1 AND bot_id = $2
          AND status IN ('active', 'review') ORDER BY created_at DESC LIMIT 1`,
      [chatId, botId],
    );
    return rows[0] ? toContract(rows[0]) : undefined;
  }

  async forChat(chatId: string): Promise<Contract[]> {
    const { rows } = await this.pool.query<ContractRow>(
      'SELECT * FROM bot_contracts WHERE chat_id = $1 ORDER BY created_at',
      [chatId],
    );
    return rows.map(toContract);
  }

  /** Where the research before the sketch stands in this room. */
  async research(chatId: string): Promise<ResearchState> {
    const c = (await this.forChat(chatId)).findLast(
      (x) => researchOf(x.deliverable)?.kind === 'dossier',
    );
    if (c?.status === 'met') return 'done';
    if (c?.status === 'active' || c?.status === 'review') return 'open';
    // Asked for and turned down: the person's word stands.
    const card = (await this.deps.store.cards(chatId, 'team')).at(-1);
    if (card?.card?.kind === 'team' && card.card.status === 'declined')
      if (card.card.members.every((m) => m.role === 'researcher')) return 'declined';
    return c ? 'failed' : 'none';
  }

  /** What the research before the sketch found goes into the library of who is hired after it. */
  private async shareResearch(chatId: string, to: string): Promise<void> {
    const found = (await this.forChat(chatId)).findLast(
      (x) => researchOf(x.deliverable)?.kind === 'dossier' && x.status === 'met',
    );
    if (found && found.botId !== to) await this.deps.library?.share(found.botId, to).catch(() => 0);
  }

  /**
   * A specialist hands in its work. Code runs the contract's check; the bot's own claim
   * counts for nothing. Returns what the bot is told.
   */
  async submit(
    chat: Chat,
    bot: BotView,
    summary: string,
    selfReview = '',
  ): Promise<{ text: string; handovers: Handover[] }> {
    const said = (text: string) => ({ text, handovers: [] as Handover[] });
    const c = await this.openContract(chat.id, bot.id);
    if (!c) return said('You have no open contract in this chat.');
    if (c.status === 'review') return said('Your work is waiting for the person to review it.');
    // Work that builds on a teammate's result counts only once that result does.
    const before = await this.waitingOn(c);
    if (before.length) {
      return said(
        `Not handed in: your work builds on ${before.map((b) => `${b.name} (${b.deliverable}, ${b.status})`).join(', ')}, which is not met yet. Prepare meanwhile; you are woken when it is met, then build on the real result in the project folder.`,
      );
    }
    // An expert looks at its own work before anyone else does: point by point against
    // its quality bar, with what is still weak. Without that, nothing is checked yet.
    const review = selfReview.trim();
    if (bot.expertise && review.length < SELF_REVIEW_MIN) {
      const bar = bot.expertise.qualityBar;
      return said(
        `Not handed in: review your work first, the way a senior ${bot.expertise.field} would. In selfReview go through ${bar.length ? `your quality bar (${bar.join('; ')})` : 'what good work in your field needs'} point by point: what you checked and how, and what is still weak. Fix what fails, then submit again.`,
      );
    }
    if (review) {
      await this.pool.query('UPDATE bot_contracts SET self_review = $2 WHERE id = $1', [
        c.id,
        review.slice(0, 2000),
      ]);
      await this.setCardReview(c, review.slice(0, 2000));
    }
    const result = await this.runCheck(c, bot).catch((err: unknown) => ({
      passed: false,
      detail: `The check could not run: ${err instanceof Error ? err.message : String(err)}`,
    }));
    // A review whose code check fails is not shown to the person: the bot fixes it first.
    if (c.check.type === 'review' && (!c.check.command || result.passed)) {
      const checked = c.check.command ? `Code check: ${result.detail}. ` : '';
      await this.close(c, 'review', `${checked}${summary}`.slice(0, 1000));
      return said('Handed in. The person reviews it now; wait for their decision.');
    }
    if (result.passed) {
      await this.close(c, 'met', result.detail);
      const met = (await this.contract(c.id)) ?? c;
      return {
        handovers: await this.handovers(met, bot),
        text: `Contract met: ${result.detail}. Before you finish, keep what this job taught you with record_lesson (one to three lessons a colleague in your field could use: a method that worked, a mistake you caught, a check worth repeating). Then tell the lead in one sentence; then you are done.`,
      };
    }
    // Not met yet: the contract stays open while there is time.
    await this.pool.query('UPDATE bot_contracts SET evidence = $2 WHERE id = $1', [
      c.id,
      `Not yet: ${result.detail}`,
    ]);
    await this.updateCard(c, 'active', `Not yet: ${result.detail}`);
    return said(
      `The check did not pass: ${result.detail}. Fix it and submit again before the deadline. Once you know why it failed, keep that with record_lesson so it does not happen again.`,
    );
  }

  /** The teammates' contracts this one builds on that are not finished (working, or under review). */
  async waitingOn(
    c: Contract,
  ): Promise<{ botId: string; name: string; deliverable: string; status: ContractStatus }[]> {
    if (!c.after.length || this.early.has(c.id)) return [];
    const { rows } = await this.pool.query<ContractRow>(
      `SELECT DISTINCT ON (bot_id) * FROM bot_contracts WHERE chat_id = $1 AND bot_id = ANY($2)
        ORDER BY bot_id, created_at DESC`,
      [c.chatId, c.after],
    );
    const open = rows.map(toContract).filter((x) => x.status === 'active' || x.status === 'review');
    const out = [];
    for (const x of open) {
      const b = await this.deps.bots.get(x.botId);
      out.push({
        botId: x.botId,
        name: b?.name ?? x.botId,
        deliverable: x.deliverable,
        status: x.status,
      });
    }
    return out;
  }

  /** Contracts that no longer wait for the work before them: only the money for the check is left. */
  private readonly early = new Set<string>();

  /** This job starts on what is there, finished or not. */
  startNow(contractId: string): void {
    this.early.add(contractId);
  }

  /** When a contract that waited for others was told to start. */
  private readonly started = new Map<string, number>();

  /**
   * Who takes over now that this contract is met: teammates whose work builds on it (once
   * nothing else they wait for is open) start on the real result, and the team's reviewer
   * looks at it. Each gets a line in the room that names them.
   */
  async handovers(c: Contract, author: BotView): Promise<Handover[]> {
    const out: Handover[] = [];
    const all = await this.forChat(c.chatId);
    // One who builds: the research serves that one part, and the part is checked as a whole.
    // Checking the dossier first cost more than writing it, and changed two footnotes.
    const building = new Set<string>();
    for (const x of all) {
      const role = (await this.deps.bots.get(x.botId))?.role;
      if (role !== 'researcher' && role !== 'reviewer') building.add(x.botId);
    }
    const small = building.size === 1;
    for (const x of all) {
      if (x.status !== 'active' || x.botId === c.botId) continue;
      const bot = await this.deps.bots.get(x.botId);
      if (!bot) continue;
      if (x.after.includes(c.botId)) {
        // What a researcher found is the team's: its sources go into the library of each
        // teammate who builds on it, so consult finds them there and they are cited.
        const shared =
          author.role === 'researcher' && this.deps.library
            ? await this.deps.library.share(c.botId, x.botId).catch(() => 0)
            : 0;
        if ((await this.waitingOn(x)).length) continue;
        // Two that finish in the same moment both find nobody left to wait for: one says so.
        if (Date.now() - (this.started.get(x.id) ?? 0) < 60_000) continue;
        this.started.set(x.id, Date.now());
        if (author.role === 'researcher') {
          if (researchOf(x.deliverable)?.kind === 'dossier') {
            out.push({
              botId: x.botId,
              text: `@${bot.name}: the notes of every field are in research/ in the project folder. Confirm their important numbers in sources they did not use, look for contradictions, and write ${DOSSIER_PATH}.`,
            });
            continue;
          }
          out.push({
            botId: x.botId,
            text: `@${bot.name}: ${author.name}'s research is done (${c.evidence}). Read ${DOSSIER_PATH} in the project folder before you design anything${shared ? `; its ${shared} sources are in your library now, look things up with consult` : ''}. Start from the reference designs and take every design value from the dossier or from a source you cite ([n] or [L…]); where you depart from it, say why.${small ? ' Nobody else checks the dossier: open the source of the few numbers your design hangs on before you use them.' : ''} Its Safety and permits section binds the design: design out each hazard it names, and build nothing its Stop if line rules out. Then do your part: ${x.deliverable}. Ask @${author.name} what the dossier does not answer.`,
          });
          continue;
        }
        out.push({
          botId: x.botId,
          text: `@${bot.name}: ${author.name}'s work you build on is met (${c.deliverable}; ${c.evidence}). Open it in the project folder and do your part on that result now: ${x.deliverable}.${small && bot.role === 'reviewer' ? ' The research behind it was not reviewed on its own: check in their sources the numbers this work hangs on.' : ''} Tell @${author.name} what does not fit.`,
        });
      } else if (bot.role === 'reviewer') {
        if (small && x.after.length && author.role === 'researcher') continue;
        out.push({
          botId: x.botId,
          text: `@${bot.name}: ${author.name}'s work passed its code check: ${c.deliverable}. Review it now as a senior of that field: open the files, rerun the numbers, try the edge cases, and tell @${author.name} every fault with where it is, or say plainly that it passes.`,
        });
      }
    }
    // Nobody is hired yet who builds on it: the lead goes on, with the sketch.
    if (researchOf(c.deliverable)?.kind === 'dossier' && !out.length) {
      const chat = await this.deps.store.get(c.chatId);
      const all = await Promise.all((chat?.botIds ?? []).map((id) => this.deps.bots.get(id)));
      const lead = all.find((b) => b?.isMain);
      if (lead) {
        await this.deps.library?.share(c.botId, lead.id).catch(() => 0);
        out.push({
          botId: lead.id,
          text: `@${lead.name}: the research is done (${c.evidence}). Read ${DOSSIER_PATH} in the project folder before you go on: size the thing from its reference designs and key numbers, say in the sketch which you took, and be careful with every number it marks as single source. What its Stop if line rules out is not built.`,
        });
      }
    }
    return out;
  }

  private async runCheck(c: Contract, bot: BotView): Promise<{ passed: boolean; detail: string }> {
    const pc = this.deps.computers;
    const command = async (cmd: string, called = `\`${cmd}\``) => {
      if (!pc) return { passed: false, detail: 'no computer available to run the check' };
      const out = await pc.exec(bot.id, inProjectFolder(c.chatId, cmd), 300);
      const tail = out.output.trim().split('\n').slice(-3).join(' ').slice(0, 300);
      const detail = `${called} exited ${out.exitCode}${tail ? ` (${tail})` : ''}`;
      if (out.exitCode !== 0) return { passed: false, detail };
      // Passing is not enough: it must fail when the work is empty, or it never looked at it.
      const { rows } = await this.pool.query<{ created_at: Date }>(
        'SELECT created_at FROM bot_contracts WHERE id = $1',
        [c.id],
      );
      const since = rows[0]?.created_at.toISOString();
      if (since) {
        const blank = await pc.exec(
          bot.id,
          `bash -c ${quoteShell(blankCheckScript(projectFolder(c.chatId), `/tmp/reality-blank-${c.id}`, since, cmd))}`,
          300,
          false,
        );
        if (blank.exitCode === 0) {
          return {
            passed: false,
            detail: `${called} passes, but it also passes when every file you wrote for this job is empty, so it does not test your work. Make it read the result and compare it with what it must be (count the parts, recompute a number, run the tests against a known answer)`,
          };
        }
      }
      return { passed: true, detail };
    };
    // Who builds a part shows what it is built on: its own research, looked up by code first.
    const own = researchOf(c.deliverable);
    if (own && (c.check.type === 'research' || own.kind === 'part') && pc) {
      const notes = await command(researchCheckCommand(own), `the check of ${own.path}`);
      if (!notes.passed || c.check.type === 'research') return notes;
    }
    switch (c.check.type) {
      case 'command':
        return command(c.check.command);
      case 'file': {
        if (!pc) return { passed: false, detail: 'no computer available to run the check' };
        // A path without a place means the chat's project folder, not the bot's own.
        const path = /^[/~]/.test(c.check.path)
          ? c.check.path
          : `${projectFolder(c.chatId)}/${c.check.path}`;
        const out = await pc.exec(bot.id, fileCheckCommand(path, c.check.contains), 60);
        return {
          passed: out.exitCode === 0,
          detail:
            out.exitCode === 0
              ? `${c.check.path} is there${c.check.contains ? ` with "${c.check.contains}"` : ''}`
              : out.output.includes('NO_TEXT')
                ? `${c.check.path} is there, but does not contain "${c.check.contains}"`
                : `${c.check.path} is missing or empty`,
        };
      }
      case 'task': {
        const { rows } = await this.pool.query<{ id: string }>(
          `SELECT id FROM tasks WHERE bot_id = $1 AND status = 'completed'
              AND created_at >= (SELECT created_at FROM bot_contracts WHERE id = $2)
            ORDER BY updated_at DESC LIMIT 5`,
          [bot.id, c.id],
        );
        for (const r of rows) {
          const checks = ((await this.deps.tasks.get(r.id))?.state?.verification ??
            []) as CheckResult[];
          const auto = checks.filter((x) => x.status !== 'unverified');
          if (auto.length > 0 && auto.every((x) => x.status === 'passed')) {
            return {
              passed: true,
              detail: `task ${r.id.slice(0, 8)} passed ${auto.length} independent checks`,
            };
          }
        }
        const bench = await this.pool.query<{ run_id: string; passed: number }>(
          `SELECT run_id, passed FROM bench_runs WHERE bot_id = $1 AND chat_id = $3 AND trusted
              AND created_at >= (SELECT created_at FROM bot_contracts WHERE id = $2)
            ORDER BY created_at DESC LIMIT 1`,
          [bot.id, c.id, c.chatId],
        );
        const b = bench.rows[0];
        if (b)
          return {
            passed: true,
            detail: `bench experiment ${b.run_id.slice(0, 8)} passed ${b.passed} checks, with two programs that agree`,
          };
        return { passed: false, detail: 'no task of yours has passed verification yet' };
      }
      case 'part': {
        const { rows } = await this.pool.query<{ slot: string; name: string; real: boolean }>(
          `WITH now AS (SELECT data FROM sketches WHERE chat_id = $1 ORDER BY version DESC LIMIT 1),
                slots AS (SELECT s FROM now, jsonb_array_elements(data->'slots') s)
           SELECT s->>'id' AS slot, COALESCE(s->>'name', s->>'id') AS name,
                  COALESCE((SELECT p.status = 'fitted' FROM sketch_parts p
                             WHERE p.chat_id = $1 AND p.slot = s->>'id' AND p.status <> 'rejected'
                             ORDER BY p.n DESC LIMIT 1), false) AS real
             FROM slots
            WHERE s->>'builder' = $2 AND NOT EXISTS (SELECT 1 FROM slots x WHERE x.s->>'in' = slots.s->>'id')`,
          [c.chatId, bot.name],
        );
        const open = rows.filter((r) => !r.real);
        if (!rows.length)
          return { passed: false, detail: 'no slot of the sketch names this bot as its builder' };
        return {
          passed: !open.length,
          detail: open.length
            ? `not in the sketch yet: ${open.map((r) => r.name).join(', ')} (submit_part)`
            : `in the sketch, all checks passed: ${rows.map((r) => r.name).join(', ')}`,
        };
      }
      case 'research':
        return { passed: false, detail: 'no file of research is named in this contract' };
      case 'review':
        return c.check.command
          ? command(c.check.command)
          : { passed: false, detail: 'waits for the person' };
    }
  }

  /** The person's decision on work handed in for review. */
  async review(c: Contract, accept: boolean): Promise<void> {
    await this.close(c, accept ? 'met' : 'failed', accept ? 'accepted by you' : 'not accepted');
  }

  private async close(c: Contract, status: ContractStatus, evidence: string): Promise<void> {
    const final = status === 'met' || status === 'failed' || status === 'released';
    await this.pool.query(
      `UPDATE bot_contracts SET status = $2, evidence = $3,
              closed_at = CASE WHEN $4 THEN now() ELSE NULL END WHERE id = $1`,
      [c.id, status, evidence, final],
    );
    await this.updateCard(c, status, evidence);
    // How a job ended goes with the bot to every later job, written by code, not by it.
    if (status === 'met' || status === 'failed') {
      await this.deps.bots
        .addLesson(
          c.botId,
          'outcome',
          `${status === 'met' ? 'Met' : 'Failed'}: ${c.deliverable} (${evidence})`,
          c.id,
        )
        .catch((err: unknown) => this.deps.log?.error({ err }, 'contract outcome'));
    }
    if (c.boardTaskId !== null) {
      await this.deps.store.updateTask(c.chatId, c.boardTaskId, {
        status: status === 'met' ? 'done' : status === 'review' ? 'waiting' : 'open',
        note: evidence.slice(0, 200),
      });
    }
  }

  /**
   * Whether the contract's code check would pass now, without handing anything in. A review
   * costs model calls; work that fails its own check is not worth one yet. A check only the
   * person can make counts as passing here.
   */
  async precheck(c: Contract, bot: BotView): Promise<boolean> {
    if (c.check.type === 'review' && !c.check.command) return true;
    return this.runCheck(c, bot)
      .then((r) => r.passed)
      .catch(() => false);
  }

  /** How often an independent reviewer has looked at this contract's work. */
  async reviews(contractId: string): Promise<number> {
    const { rows } = await this.pool.query<{ reviews: number }>(
      'SELECT reviews FROM bot_contracts WHERE id = $1',
      [contractId],
    );
    return rows[0]?.reviews ?? 0;
  }

  /** An independent reviewer's verdict: counted, and shown on the contract card. */
  async noteReview(c: Contract, faults: string[]): Promise<number> {
    const { rows } = await this.pool.query<{ reviews: number }>(
      'UPDATE bot_contracts SET reviews = reviews + 1 WHERE id = $1 RETURNING reviews',
      [c.id],
    );
    const round = rows[0]?.reviews ?? 1;
    if (c.cardMessageId !== null) {
      const m = await this.deps.store.message(c.cardMessageId);
      if (m?.card?.kind === 'contract') {
        await this.deps.store.setCard(c.cardMessageId, {
          ...m.card,
          review: { round, faults: faults.slice(0, 12), passed: faults.length === 0 },
        });
      }
    }
    return round;
  }

  private async setCardReview(c: Contract, selfReview: string) {
    if (c.cardMessageId === null) return;
    const m = await this.deps.store.message(c.cardMessageId);
    if (m?.card?.kind !== 'contract') return;
    await this.deps.store.setCard(c.cardMessageId, { ...m.card, selfReview });
  }

  private async updateCard(c: Contract, status: ContractStatus, evidence: string) {
    if (c.cardMessageId === null) return;
    const m = await this.deps.store.message(c.cardMessageId);
    if (m?.card?.kind !== 'contract') return;
    await this.deps.store.setCard(c.cardMessageId, { ...m.card, status, evidence });
  }

  /**
   * Contracts past their deadline fail; returns the chats that changed. `held` says that its time
   * ran while the specialist could do nothing about it: a lab run still computing, a question the
   * person has not answered, a colleague it builds on. Such a contract gets its time again, for a
   * day at most where only a run holds it.
   */
  async expire(
    held: (c: Contract) => Promise<'person' | 'run' | false> = async () => false,
  ): Promise<string[]> {
    const { rows } = await this.pool.query<ContractRow>(
      `SELECT * FROM bot_contracts WHERE status = 'active' AND deadline < now()`,
    );
    const changed = new Set<string>();
    for (const r of rows) {
      const c = toContract(r);
      const by = (await this.waitingOn(c)).length ? 'person' : await held(c);
      if (by) {
        const { rowCount } = await this.pool.query(
          `UPDATE bot_contracts
              SET deadline = now() + least(greatest(deadline - created_at, interval '10 minutes'), interval '2 hours')
            WHERE id = $1 AND status = 'active'
              AND ($2 = 'person' OR created_at > now() - interval '1 day')`,
          [c.id, by],
        );
        if (rowCount) continue;
      }
      await this.close(c, 'failed', 'out of time');
      changed.add(r.chat_id);
    }
    return [...changed];
  }

  /** The lead lets a specialist go: it rests, keeps its record, and leaves the chat. */
  async release(chat: Chat, botId: string): Promise<void> {
    const open = await this.openContract(chat.id, botId);
    if (open) await this.close(open, 'released', 'released by the lead');
    await this.deps.bots.setResting(botId, true);
    await this.deps.store.setMembers(
      chat.id,
      chat.botIds.filter((id) => id !== botId),
    );
    await this.deps.computers?.stop(botId).catch(() => undefined);
  }

  /** The lead's view of everyone it could hire, with their records. */
  async roster(ownerId: string | null): Promise<BotView[]> {
    return (
      await this.deps.bots.list(ownerId ? { id: ownerId, role: 'member' } : undefined)
    ).filter((b) => !b.isMain);
  }

  /**
   * How this person's earlier specialists did: their profile, what they were to deliver and how
   * the contract ended, the newest first. The forge learns from it, so a new specialist starts
   * from what the last ones got right and wrong instead of from nothing.
   */
  async experience(ownerId: string | null, limit = 40): Promise<Experience[]> {
    const { rows } = await this.pool.query<{
      expertise: Experience['expertise'];
      deliverable: string;
      status: 'met' | 'failed';
      evidence: string;
    }>(
      `SELECT b.expertise, c.deliverable, c.status, c.evidence
         FROM bot_contracts c JOIN bots b ON b.id = c.bot_id
        WHERE b.owner_id IS NOT DISTINCT FROM $1 AND b.expertise IS NOT NULL
          AND c.status IN ('met', 'failed')
        ORDER BY c.closed_at DESC NULLS LAST LIMIT $2`,
      [ownerId, limit],
    );
    return rows.map((r) => ({ ...r, field: r.expertise.field }));
  }

  /* ---------- Skills ---------- */

  async saveSkill(
    ownerId: string | null,
    bot: BotView,
    name: string,
    description: string,
    filename: string,
    code: string,
  ): Promise<void> {
    if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(name)) {
      throw new TeamError('A skill name is 2–41 lowercase letters, digits, - or _.');
    }
    if (code.length > 200_000) throw new TeamError('A skill is at most 200 KB.');
    await this.pool.query(
      `INSERT INTO bot_skills (id, owner_id, name, description, filename, code, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (COALESCE(owner_id, ''), name) DO UPDATE
         SET description = EXCLUDED.description, filename = EXCLUDED.filename,
             code = EXCLUDED.code, created_by = EXCLUDED.created_by`,
      [randomUUID(), ownerId, name, description.slice(0, 300), filename, code, bot.id],
    );
  }

  async skills(ownerId: string | null): Promise<Skill[]> {
    const { rows } = await this.pool.query<{
      name: string;
      description: string;
      filename: string;
      created_by: string | null;
      uses: number;
    }>(
      `SELECT name, description, filename, created_by, uses FROM bot_skills
        WHERE owner_id IS NOT DISTINCT FROM $1 ORDER BY uses DESC, name`,
      [ownerId],
    );
    return rows.map((r) => ({
      name: r.name,
      description: r.description,
      filename: r.filename,
      createdBy: r.created_by,
      uses: r.uses,
    }));
  }

  async skillCode(
    ownerId: string | null,
    name: string,
  ): Promise<{ filename: string; code: string } | undefined> {
    const { rows } = await this.pool.query<{ filename: string; code: string }>(
      `UPDATE bot_skills SET uses = uses + 1
        WHERE owner_id IS NOT DISTINCT FROM $1 AND name = $2 RETURNING filename, code`,
      [ownerId, name],
    );
    return rows[0];
  }
}

/** Keeps names unique on a team without ever creating "Rosa 2". */
export function uniqueName(name: string, taken: string[]): string {
  const lower = new Set(taken.map((t) => t.trim().toLowerCase()));
  const wanted = name.trim() || 'New bot';
  if (!lower.has(wanted.toLowerCase())) return wanted;
  // A taken name gets a fresh first name from the pool, not a number. The fleet is
  // the person's team, so a new specialist feels like a new colleague.
  const fresh = NAME_POOL.find((n) => !lower.has(n.toLowerCase()));
  if (fresh) return fresh;
  return `${wanted}-${randomUUID().slice(0, 4)}`;
}

/** Fresh first names for specialists; never a numbered copy of an existing bot. */
const NAME_POOL = [
  'Ada',
  'Ben',
  'Cleo',
  'Dario',
  'Elif',
  'Finn',
  'Greta',
  'Hugo',
  'Ida',
  'Jonas',
  'Kai',
  'Lena',
  'Milo',
  'Nora',
  'Omar',
  'Pia',
  'Quentin',
  'Rosa',
  'Sam',
  'Tara',
  'Ulf',
  'Vera',
  'Wim',
  'Yara',
  'Zoe',
  'Amira',
  'Bruno',
  'Clara',
  'David',
  'Elena',
  'Felix',
  'Giorgia',
  'Henrik',
  'Ines',
  'Jasper',
  'Klara',
  'Lars',
  'Maya',
  'Nils',
  'Olga',
  'Pablo',
  'Rafael',
  'Sofia',
  'Timo',
  'Uma',
  'Viktor',
  'Wanda',
  'Xenia',
  'Yusuf',
  'Zara',
] as const;
