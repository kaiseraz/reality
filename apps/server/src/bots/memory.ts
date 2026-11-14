import type pg from 'pg';

/**
 * What stays, beyond one chat. A bot's notes about a job live with that chat; these three
 * levels go with the team into every chat: what the team knows about the person (how they like
 * things, what they decided), what the team knows (facts about the work, shared by all bots),
 * and each bot's own lasting notes. The person can read and delete all of it.
 */

export type TeamScope = 'team' | 'person';

export interface TeamNote {
  id: number;
  scope: TeamScope;
  text: string;
  /** The bot that wrote it down, if it still exists. */
  byBot: string | null;
}

/** Notes kept per level; older ones make room. */
export const NOTES_PER_LEVEL = 40;

const ownerKey = (ownerId: string | null) => ownerId ?? 'local';
const clean = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 500);

export class TeamMemory {
  constructor(private readonly pool: pg.Pool) {}

  async list(ownerId: string | null): Promise<TeamNote[]> {
    const { rows } = await this.pool.query<{
      id: string;
      scope: TeamScope;
      text: string;
      by_bot: string | null;
    }>('SELECT id, scope, text, by_bot FROM team_memory WHERE owner_key = $1 ORDER BY id', [
      ownerKey(ownerId),
    ]);
    return rows.map((r) => ({ id: Number(r.id), scope: r.scope, text: r.text, byBot: r.by_bot }));
  }

  /** Writes a note down once: the same sentence again changes nothing. */
  async add(
    ownerId: string | null,
    scope: TeamScope,
    text: string,
    byBot: string | null,
  ): Promise<void> {
    const note = clean(text);
    if (!note) return;
    const key = ownerKey(ownerId);
    const { rows } = await this.pool.query<{ n: string }>(
      'SELECT COUNT(*) AS n FROM team_memory WHERE owner_key = $1 AND scope = $2 AND lower(text) = lower($3)',
      [key, scope, note],
    );
    if (Number(rows[0]?.n ?? 0) > 0) return;
    await this.pool.query(
      'INSERT INTO team_memory (owner_key, scope, text, by_bot) VALUES ($1, $2, $3, $4)',
      [key, scope, note, byBot],
    );
    await this.pool.query(
      `DELETE FROM team_memory WHERE owner_key = $1 AND scope = $2 AND id NOT IN (
         SELECT id FROM team_memory WHERE owner_key = $1 AND scope = $2 ORDER BY id DESC LIMIT $3)`,
      [key, scope, NOTES_PER_LEVEL],
    );
  }

  /** The person takes a note back. Only their own. */
  async remove(ownerId: string | null, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      'DELETE FROM team_memory WHERE id = $1 AND owner_key = $2',
      [id, ownerKey(ownerId)],
    );
    return (rowCount ?? 0) > 0;
  }

  /** A bot's own lasting notes: bot_memory rows that belong to no chat. */
  async own(botId: string): Promise<{ id: number; text: string }[]> {
    const { rows } = await this.pool.query<{ id: string; text: string }>(
      'SELECT id, text FROM bot_memory WHERE bot_id = $1 AND chat_id IS NULL ORDER BY id',
      [botId],
    );
    return rows.map((r) => ({ id: Number(r.id), text: r.text }));
  }

  async addOwn(botId: string, text: string): Promise<void> {
    const note = clean(text);
    if (!note) return;
    const { rows } = await this.pool.query<{ n: string }>(
      'SELECT COUNT(*) AS n FROM bot_memory WHERE bot_id = $1 AND chat_id IS NULL AND lower(text) = lower($2)',
      [botId, note],
    );
    if (Number(rows[0]?.n ?? 0) > 0) return;
    await this.pool.query('INSERT INTO bot_memory (bot_id, chat_id, text) VALUES ($1, NULL, $2)', [
      botId,
      note,
    ]);
    await this.pool.query(
      `DELETE FROM bot_memory WHERE bot_id = $1 AND chat_id IS NULL AND id NOT IN (
         SELECT id FROM bot_memory WHERE bot_id = $1 AND chat_id IS NULL ORDER BY id DESC LIMIT $2)`,
      [botId, NOTES_PER_LEVEL],
    );
  }

  async removeOwn(botId: string, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      'DELETE FROM bot_memory WHERE id = $1 AND bot_id = $2 AND chat_id IS NULL',
      [id, botId],
    );
    return (rowCount ?? 0) > 0;
  }
}

/** The three levels as the bot reads them, before the notes of the chat itself. */
export function lastingMemoryPrompt(
  notes: TeamNote[],
  own: { text: string }[],
  chat: string[],
): string {
  const list = (items: string[]) => items.map((t) => `- ${t}`).join('\n');
  const person = notes.filter((n) => n.scope === 'person').map((n) => n.text);
  const team = notes.filter((n) => n.scope === 'team').map((n) => n.text);
  const parts: string[] = [];
  if (person.length) parts.push(`About the person you work for:\n${list(person)}`);
  if (team.length) parts.push(`What the team knows:\n${list(team)}`);
  if (own.length)
    parts.push(`Your own notes, from all your chats:\n${list(own.map((o) => o.text))}`);
  if (chat.length) parts.push(`This chat:\n${list(chat)}`);
  return parts.length
    ? parts.join('\n')
    : '(empty; use remember for what should last: about the person, for the team, or for yourself)';
}
