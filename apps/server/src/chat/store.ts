import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type {
  BoardTask,
  BoardTaskStatus,
  ChatBench,
  LabBench,
  LabCard,
  LabFile,
  ChatCard,
  ChatKind,
  ChatMessage,
  ChatSummary,
} from '@reality/schemas';

const MAX_MEMORY = 50;

interface ChatRow {
  id: string;
  owner_id: string | null;
  kind: ChatKind;
  title: string;
  bot_ids: string[];
  home_bot: string | null;
  host_folder: string | null;
  free_limit_usd: string | null;
  free_since_usd: string;
  created_at: Date;
  updated_at: Date;
}

export interface Chat {
  id: string;
  ownerId: string | null;
  kind: ChatKind;
  title: string;
  botIds: string[];
  /** The folder on the person's computer that this chat's work is copied to. */
  hostFolder: string | null;
  /** Everything is allowed: up to how many dollars, counted from what the chat had cost then. */
  free?: { limitUsd: number; sinceUsd: number } | null;
  updatedAt: string;
}

const toChat = (r: ChatRow): Chat => ({
  id: r.id,
  ownerId: r.owner_id,
  kind: r.kind,
  title: r.title,
  botIds: r.bot_ids,
  hostFolder: r.host_folder,
  free:
    r.free_limit_usd === null
      ? null
      : { limitUsd: Number(r.free_limit_usd), sinceUsd: Number(r.free_since_usd) },
  updatedAt: r.updated_at.toISOString(),
});

interface MessageRow {
  id: string;
  role: ChatMessage['role'];
  bot_id: string | null;
  text: string;
  card: ChatCard | null;
  created_at: Date;
}

const toMessage = (r: MessageRow): ChatMessage => ({
  id: Number(r.id),
  role: r.role,
  botId: r.bot_id,
  text: r.text,
  card: r.card,
  createdAt: r.created_at.toISOString(),
});

/** Persistence for chats, their messages, task boards, started Reality tasks and bot memory. */
/** What a person takes from a bench: plans, models, tables, pictures, boards; not its own data. */
const LAB_DOWNLOAD = /\.(pdf|step|stp|glb|stl|csv|png|svg|kicad_pcb|kicad_sch|zip|txt|md)$/i;

export class ChatStore {
  constructor(readonly pool: pg.Pool) {}

  /**
   * The direct chat with a bot, created on first use. Only a chat that is still a DM
   * counts: handing a hired group back as "the DM" would send every new message into
   * the old team. A group that grew out of a DM stays reachable by its own chat id
   * (sidebar), never through this lookup.
   */
  async dmFor(botId: string, ownerId: string | null, botName: string): Promise<Chat> {
    const dm = await this.pool.query<ChatRow>(
      `SELECT * FROM chats WHERE home_bot = $1 AND owner_id IS NOT DISTINCT FROM $2 AND kind = 'dm'
        ORDER BY created_at DESC LIMIT 1`,
      [botId, ownerId],
    );
    if (dm.rows[0]) return toChat(dm.rows[0]);
    return this.create(ownerId, 'dm', botName, [botId]);
  }

  async create(
    ownerId: string | null,
    kind: ChatKind,
    title: string,
    botIds: string[],
  ): Promise<Chat> {
    const id = randomUUID();
    const { rows } = await this.pool.query<ChatRow>(
      `INSERT INTO chats (id, owner_id, kind, title, bot_ids, home_bot)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        id,
        ownerId,
        kind,
        title.slice(0, 80),
        JSON.stringify(botIds),
        kind === 'dm' ? (botIds[0] ?? null) : null,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error('chat not stored');
    return toChat(row);
  }

  async get(id: string, ownerId?: string | null): Promise<Chat | undefined> {
    const { rows } = await this.pool.query<ChatRow>(
      ownerId === undefined
        ? 'SELECT * FROM chats WHERE id = $1'
        : 'SELECT * FROM chats WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2',
      ownerId === undefined ? [id] : [id, ownerId],
    );
    return rows[0] ? toChat(rows[0]) : undefined;
  }

  async list(ownerId: string | null): Promise<ChatSummary[]> {
    const { rows } = await this.pool.query<
      ChatRow & { last: string | null; first_user: string | null; home_name: string | null }
    >(
      `SELECT c.*, (SELECT m.text FROM chat_messages m
                     WHERE m.chat_id = c.id AND m.role IN ('user', 'bot')
                     ORDER BY m.id DESC LIMIT 1) AS last,
                   (SELECT m.text FROM chat_messages m
                     WHERE m.chat_id = c.id AND m.role = 'user'
                     ORDER BY m.id ASC LIMIT 1) AS first_user,
                   (SELECT b.name FROM bots b WHERE b.id = c.home_bot) AS home_name
         FROM chats c WHERE c.owner_id IS NOT DISTINCT FROM $1 ORDER BY c.updated_at DESC`,
      [ownerId],
    );
    return rows.map((r) => {
      // A chat still carrying a placeholder title (the bot's name, or "New chat") is
      // shown under its job: the first thing the user asked in it.
      const placeholder =
        r.title === 'New chat' || (r.home_name !== null && r.title === r.home_name);
      const title =
        placeholder && r.first_user ? r.first_user.replace(/\s+/g, ' ').slice(0, 80) : r.title;
      return {
        id: r.id,
        kind: r.kind,
        title,
        botIds: r.bot_ids,
        homeBot: r.home_bot,
        updatedAt: r.updated_at.toISOString(),
        last: (r.last ?? '').slice(0, 140),
        folder: r.host_folder,
      };
    });
  }

  /** The folders this person's chats worked in, the most recently used first. */
  async recentFolders(
    ownerId: string | null,
    limit = 12,
  ): Promise<{ path: string; chats: number; usedAt: string }[]> {
    const { rows } = await this.pool.query<{ path: string; chats: string; used: Date }>(
      `SELECT host_folder AS path, count(*) AS chats, max(updated_at) AS used
         FROM chats WHERE owner_id IS NOT DISTINCT FROM $1 AND host_folder IS NOT NULL
        GROUP BY host_folder ORDER BY used DESC LIMIT $2`,
      [ownerId, limit],
    );
    return rows.map((r) => ({
      path: r.path,
      chats: Number(r.chats),
      usedAt: r.used.toISOString(),
    }));
  }

  /** Who takes part: hiring a team turns a direct chat with the lead into a group. */
  async setMembers(id: string, botIds: string[], title?: string): Promise<void> {
    await this.pool.query(
      `UPDATE chats SET bot_ids = $2, kind = CASE WHEN jsonb_array_length($2::jsonb) > 1
              THEN 'group' ELSE kind END, title = COALESCE($3, title), updated_at = now()
        WHERE id = $1`,
      [id, JSON.stringify(botIds), title ? title.slice(0, 80) : null],
    );
  }

  async setHostFolder(id: string, path: string): Promise<void> {
    await this.pool.query('UPDATE chats SET host_folder = $2 WHERE id = $1', [id, path]);
  }

  /** What a chat is about: its title, or its first message while the title is a placeholder. */
  async subject(chat: Chat): Promise<string> {
    if (chat.kind !== 'dm' && chat.title !== 'New chat') return chat.title;
    const { rows } = await this.pool.query<{ text: string }>(
      `SELECT text FROM chat_messages WHERE chat_id = $1 AND role = 'user' ORDER BY id LIMIT 1`,
      [chat.id],
    );
    return rows[0]?.text ?? chat.title;
  }

  /** Names a conversation after what it is about (its first user message). */
  async rename(id: string, title: string): Promise<void> {
    await this.pool.query('UPDATE chats SET title = $2 WHERE id = $1', [id, title.slice(0, 80)]);
  }

  /** Switches "everything allowed" on, changes its limit, or switches it off (null). */
  async setFree(id: string, free: { limitUsd: number; sinceUsd: number } | null): Promise<void> {
    await this.pool.query(
      'UPDATE chats SET free_limit_usd = $2, free_since_usd = $3 WHERE id = $1',
      [id, free?.limitUsd ?? null, free?.sinceUsd ?? 0],
    );
  }

  /** The chats in which everything is allowed. */
  async freeChats(): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      'SELECT id FROM chats WHERE free_limit_usd IS NOT NULL',
    );
    return rows.map((r) => r.id);
  }

  async remove(id: string, ownerId: string | null): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      'DELETE FROM chats WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2',
      [id, ownerId],
    );
    return (rowCount ?? 0) > 0;
  }

  // ---- Messages ---------------------------------------------------------------------------

  async messages(chatId: string, limit = 200): Promise<ChatMessage[]> {
    const { rows } = await this.pool.query<MessageRow>(
      `SELECT * FROM (SELECT * FROM chat_messages WHERE chat_id = $1 ORDER BY id DESC LIMIT $2) m
        ORDER BY id`,
      [chatId, limit],
    );
    return rows.map(toMessage);
  }

  /**
   * What the person sees of a room: the newest messages, and of everything before them what was
   * said, asked, agreed and made. A team of eight leaves hundreds of cards of commands and runs;
   * those push the request itself out of a window that only counts.
   */
  async history(chatId: string): Promise<ChatMessage[]> {
    const { rows } = await this.pool.query<MessageRow>(
      `SELECT * FROM (
         SELECT * FROM chat_messages
          WHERE chat_id = $1
            AND (role <> 'card' OR card->>'kind' <> ALL($2) OR card->>'status' = 'open'
                 OR id >= coalesce((SELECT id FROM chat_messages WHERE chat_id = $1
                                     ORDER BY id DESC OFFSET 199 LIMIT 1), 0))
          ORDER BY id DESC LIMIT 1000) m
        ORDER BY id`,
      [chatId, ['code', 'plan', 'result', 'lab']],
    );
    return rows.map(toMessage);
  }

  /**
   * What one bot reads of a room before its turn: the newest messages without the commands the
   * others ran, and always what the person said. Counting every card, the room of a busy team
   * showed a bot forty lines of its colleagues' terminals and neither the request nor its own
   * results. `ownRunsOnly`: a specialist on a job of its own is not shown the others' lab runs.
   */
  async readBy(
    chatId: string,
    botId: string,
    limit: number,
    ownRunsOnly = false,
  ): Promise<ChatMessage[]> {
    const noise = ['code', 'plan', 'tools', ...(ownRunsOnly ? ['lab', 'result'] : [])];
    const { rows } = await this.pool.query<MessageRow>(
      `(SELECT * FROM chat_messages
          WHERE chat_id = $1
            AND (role <> 'card' OR bot_id IS NOT DISTINCT FROM $2 OR card->>'kind' <> ALL($4))
          ORDER BY id DESC LIMIT $3)
       UNION
       (SELECT * FROM chat_messages WHERE chat_id = $1 AND role = 'user' ORDER BY id LIMIT 1)
       UNION
       (SELECT * FROM chat_messages WHERE chat_id = $1 AND role = 'user' ORDER BY id DESC LIMIT 8)
       ORDER BY id`,
      [chatId, botId, limit, noise],
    );
    return rows.map(toMessage);
  }

  /** Every card of these kinds in a room, oldest first, however much was written since. */
  async cards(chatId: string, ...kinds: ChatCard['kind'][]): Promise<ChatMessage[]> {
    const { rows } = await this.pool.query<MessageRow>(
      `SELECT * FROM chat_messages WHERE chat_id = $1 AND card->>'kind' = ANY($2) ORDER BY id`,
      [chatId, kinds],
    );
    return rows.map(toMessage);
  }

  /** The bots with a card the person has not answered yet, however long ago they asked. */
  async openCardBots(chatId: string): Promise<Set<string | null>> {
    const { rows } = await this.pool.query<{ bot_id: string | null }>(
      `SELECT DISTINCT bot_id FROM chat_messages WHERE chat_id = $1 AND card->>'status' = 'open'`,
      [chatId],
    );
    return new Set(rows.map((r) => r.bot_id));
  }

  async message(id: number): Promise<(ChatMessage & { chatId: string }) | undefined> {
    const { rows } = await this.pool.query<MessageRow & { chat_id: string }>(
      'SELECT * FROM chat_messages WHERE id = $1',
      [id],
    );
    return rows[0] ? { ...toMessage(rows[0]), chatId: rows[0].chat_id } : undefined;
  }

  async add(
    chatId: string,
    m: { role: ChatMessage['role']; botId?: string | null; text?: string; card?: ChatCard | null },
  ): Promise<ChatMessage> {
    const { rows } = await this.pool.query<MessageRow>(
      `INSERT INTO chat_messages (chat_id, role, bot_id, text, card) VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [chatId, m.role, m.botId ?? null, (m.text ?? '').slice(0, 20_000), m.card ?? null],
    );
    await this.pool.query('UPDATE chats SET updated_at = now() WHERE id = $1', [chatId]);
    const row = rows[0];
    if (!row) throw new Error('message not stored');
    return toMessage(row);
  }

  /**
   * Chats whose last entry, in the last `minutes`, is a bot's work step or a lab result rather
   * than its reply: a turn that a restart cut off. A card that waits for the person (a plan or an
   * install to approve) is not one: that turn ended on purpose.
   */
  async cutOffTurns(minutes: number): Promise<{ chatId: string; botId: string }[]> {
    const { rows } = await this.pool.query<{ chat_id: string; bot_id: string }>(
      `SELECT chat_id, bot_id FROM (
         SELECT DISTINCT ON (chat_id) chat_id, role, bot_id, card, text FROM chat_messages
          WHERE created_at > now() - make_interval(mins => $1) ORDER BY chat_id, id DESC) last
        WHERE bot_id IS NOT NULL
          AND (role = 'action' OR (role = 'card' AND card->>'kind' IN ('result', 'lab'))
               OR (role = 'system' AND text LIKE 'Reality was restarted during your turn%'))`,
      [minutes],
    );
    return rows.map((r) => ({ chatId: r.chat_id, botId: r.bot_id }));
  }

  /**
   * How many sources this chat has numbered so far. A new search goes on from there, so that
   * [S7] means one study in the whole chat, not one per search.
   */
  async sourceCount(chatId: string): Promise<number> {
    const { rows } = await this.pool.query<{ n: string }>(
      `SELECT coalesce(sum(jsonb_array_length(card->'items')), 0) AS n FROM chat_messages
        WHERE chat_id = $1 AND card->>'kind' = 'sources' AND jsonb_typeof(card->'items') = 'array'`,
      [chatId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async setCard(messageId: number, card: ChatCard): Promise<void> {
    await this.pool.query('UPDATE chat_messages SET card = $2 WHERE id = $1', [messageId, card]);
  }

  // ---- Task board -------------------------------------------------------------------------

  async tasks(chatId: string): Promise<BoardTask[]> {
    const { rows } = await this.pool.query<{
      id: number;
      title: string;
      owner_bot: string | null;
      status: BoardTaskStatus;
      note: string;
      updated_at: Date;
    }>('SELECT * FROM chat_tasks WHERE chat_id = $1 ORDER BY id', [chatId]);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      ownerBot: r.owner_bot,
      status: r.status,
      note: r.note,
      updatedAt: r.updated_at.toISOString(),
    }));
  }

  async createTask(chatId: string, title: string, ownerBot: string | null): Promise<BoardTask> {
    const { rows } = await this.pool.query<{ id: number }>(
      `INSERT INTO chat_tasks (chat_id, id, title, owner_bot, status)
       VALUES ($1, (SELECT COALESCE(MAX(id), 0) + 1 FROM chat_tasks WHERE chat_id = $1), $2, $3, 'open')
       RETURNING id`,
      [chatId, title.slice(0, 200), ownerBot],
    );
    const id = rows[0]?.id ?? 0;
    const task = (await this.tasks(chatId)).find((t) => t.id === id);
    if (!task) throw new Error('task not stored');
    return task;
  }

  async updateTask(
    chatId: string,
    id: number,
    patch: { status?: BoardTaskStatus; ownerBot?: string; title?: string; note?: string },
  ): Promise<BoardTask | undefined> {
    await this.pool.query(
      `UPDATE chat_tasks SET status = COALESCE($3, status), owner_bot = COALESCE($4, owner_bot),
              title = COALESCE($5, title), note = COALESCE($6, note), updated_at = now()
        WHERE chat_id = $1 AND id = $2`,
      [
        chatId,
        id,
        patch.status ?? null,
        patch.ownerBot ?? null,
        patch.title ?? null,
        patch.note ?? null,
      ],
    );
    return (await this.tasks(chatId)).find((t) => t.id === id);
  }

  // ---- Reality tasks started from chats -----------------------------------------------------

  async addRun(chatId: string, taskId: string, botId: string | null): Promise<void> {
    await this.pool.query(
      'INSERT INTO chat_runs (chat_id, task_id, bot_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [chatId, taskId, botId],
    );
  }

  /** Runs whose final result has not been reported yet, with the task's current status. */
  async openRuns(): Promise<
    {
      chatId: string;
      taskId: string;
      botId: string | null;
      reported: string | null;
      status: string;
    }[]
  > {
    const { rows } = await this.pool.query<{
      chat_id: string;
      task_id: string;
      bot_id: string | null;
      reported: string | null;
      status: string;
    }>(
      `SELECT r.chat_id, r.task_id, r.bot_id, r.reported, t.status
         FROM chat_runs r JOIN tasks t ON t.id = r.task_id
        WHERE r.reported IS DISTINCT FROM 'final'`,
    );
    return rows.map((r) => ({
      chatId: r.chat_id,
      taskId: r.task_id,
      botId: r.bot_id,
      reported: r.reported,
      status: r.status,
    }));
  }

  /** The lab benches started in a chat, oldest first, with their task's status. */
  async benches(chatId: string): Promise<ChatBench[]> {
    const { rows } = await this.pool.query<{
      task_id: string;
      bot_id: string | null;
      title: string | null;
      status: string;
      created_at: Date;
    }>(
      `SELECT r.task_id, r.bot_id, p.params->>'title' AS title, t.status, t.created_at
         FROM chat_runs r
         JOIN tasks t ON t.id = r.task_id
         JOIN task_presets p ON p.task_id = r.task_id
        WHERE r.chat_id = $1 AND p.engine = 'provebench'
        ORDER BY t.created_at`,
      [chatId],
    );
    return rows.map((r) => ({
      taskId: r.task_id,
      botId: r.bot_id,
      title: r.title ?? 'Lab bench',
      status: r.status,
      createdAt: r.created_at.toISOString(),
    }));
  }

  /**
   * The person's lab: every bench of every chat they own, newest first, with the chat it is in,
   * its bot, and the files it stored to download (not the drawing pages or the viewer's data).
   */
  async labBenches(ownerId: string | null): Promise<LabBench[]> {
    const { rows } = await this.pool.query<{
      task_id: string;
      bot_id: string | null;
      bot_name: string | null;
      title: string | null;
      status: string;
      created_at: Date;
      chat_id: string;
      chat_title: string;
    }>(
      `SELECT r.task_id, r.bot_id, b.name AS bot_name, p.params->>'title' AS title, t.status,
              t.created_at, c.id AS chat_id, c.title AS chat_title
         FROM chat_runs r
         JOIN chats c ON c.id = r.chat_id
         JOIN tasks t ON t.id = r.task_id
         JOIN task_presets p ON p.task_id = r.task_id
         LEFT JOIN bots b ON b.id = r.bot_id
        WHERE c.owner_id IS NOT DISTINCT FROM $1 AND p.engine = 'provebench'
        ORDER BY t.created_at DESC`,
      [ownerId],
    );
    const results = await this.labResults(ownerId, new Set(rows.map((r) => r.task_id)));
    const files = await this.pool.query<{
      id: string;
      task_id: string;
      name: string;
      media_type: string;
      size_bytes: string;
    }>(
      `SELECT DISTINCT ON (task_id, name) id, task_id, name, media_type, size_bytes
         FROM task_files WHERE task_id = ANY($1) AND step_id = 'simulate'
        ORDER BY task_id, name, created_at DESC`,
      [rows.map((r) => r.task_id)],
    );
    const byTask = new Map<string, LabFile[]>();
    for (const f of files.rows) {
      if (!LAB_DOWNLOAD.test(f.name) || /^buildplan_\d+\.svg$/.test(f.name)) continue;
      const list = byTask.get(f.task_id) ?? [];
      list.push({
        id: f.id,
        name: f.name,
        mediaType: f.media_type,
        sizeBytes: Number(f.size_bytes),
      });
      byTask.set(f.task_id, list);
    }
    const benches: LabBench[] = rows.map((r) => ({
      taskId: r.task_id,
      botId: r.bot_id,
      botName: r.bot_name,
      title: r.title ?? 'Lab bench',
      status: r.status,
      createdAt: r.created_at.toISOString(),
      chatId: r.chat_id,
      chatTitle: r.chat_title,
      files: byTask.get(r.task_id) ?? [],
    }));
    return [...benches, ...results].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * The results of the other lab engines (boards, assemblies, simulations) in the person's chats:
   * the newest card of each task, as its chat shows it, in no order. A failed check reads as stopped.
   */
  private async labResults(ownerId: string | null, skip: Set<string>): Promise<LabBench[]> {
    const { rows } = await this.pool.query<{
      card: LabCard;
      bot_id: string | null;
      bot_name: string | null;
      created_at: Date;
      chat_id: string;
      chat_title: string;
    }>(
      `SELECT DISTINCT ON (m.card->>'taskId') m.card, m.bot_id, b.name AS bot_name, m.created_at,
              c.id AS chat_id, c.title AS chat_title
         FROM chat_messages m
         JOIN chats c ON c.id = m.chat_id
         LEFT JOIN bots b ON b.id = m.bot_id
        WHERE c.owner_id IS NOT DISTINCT FROM $1 AND m.card->>'kind' = 'lab'
        ORDER BY m.card->>'taskId', m.id DESC`,
      [ownerId],
    );
    return rows
      .filter((r) => !skip.has(r.card.taskId))
      .map((r) => ({
        taskId: r.card.taskId,
        botId: r.bot_id,
        botName: r.bot_name,
        title: r.card.title,
        status: r.card.verified === false ? 'failed' : 'completed',
        createdAt: r.created_at.toISOString(),
        chatId: r.chat_id,
        chatTitle: r.chat_title,
        files: (r.card.files ?? []).map((f) => ({ ...f, mediaType: '' })),
        card: r.card,
      }));
  }

  async markRun(chatId: string, taskId: string, reported: string): Promise<void> {
    await this.pool.query(
      'UPDATE chat_runs SET reported = $3 WHERE chat_id = $1 AND task_id = $2',
      [chatId, taskId, reported],
    );
  }

  /** The message that shows a task's plan card, to update it in place. */
  async planCard(chatId: string, taskId: string): Promise<ChatMessage | undefined> {
    const { rows } = await this.pool.query<MessageRow>(
      `SELECT * FROM chat_messages WHERE chat_id = $1 AND card->>'kind' = 'plan'
          AND card->>'taskId' = $2 ORDER BY id DESC LIMIT 1`,
      [chatId, taskId],
    );
    return rows[0] ? toMessage(rows[0]) : undefined;
  }

  /** The card waiting for a decision on a task (its plan or a library to install). */
  async decisionCard(chatId: string, taskId: string): Promise<ChatMessage | undefined> {
    const { rows } = await this.pool.query<MessageRow>(
      `SELECT * FROM chat_messages WHERE chat_id = $1 AND card->>'kind' IN ('plan', 'install')
          AND card->>'taskId' = $2 AND card->>'status' = 'waiting' ORDER BY id DESC LIMIT 1`,
      [chatId, taskId],
    );
    return rows[0] ? toMessage(rows[0]) : undefined;
  }

  // ---- Memory ---------------------------------------------------------------------------

  async remember(botId: string, text: string, chatId: string): Promise<void> {
    await this.pool.query('INSERT INTO bot_memory (bot_id, chat_id, text) VALUES ($1, $2, $3)', [
      botId,
      chatId,
      text.slice(0, 500),
    ]);
    await this.pool.query(
      `DELETE FROM bot_memory WHERE bot_id = $1 AND chat_id = $2 AND id NOT IN
         (SELECT id FROM bot_memory WHERE bot_id = $1 AND chat_id = $2 ORDER BY id DESC LIMIT $3)`,
      [botId, chatId, MAX_MEMORY],
    );
  }

  /**
   * What a bot remembers in one chat. Memory used to be global per bot, so facts
   * from an old job (a CubeSat) leaked into every new conversation (a jet engine).
   * Legacy rows without a chat stay unread: they belong to a finished context.
   */
  async memory(botId: string, chatId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ text: string }>(
      'SELECT text FROM bot_memory WHERE bot_id = $1 AND chat_id = $2 ORDER BY id',
      [botId, chatId],
    );
    return rows.map((r) => r.text);
  }
}
