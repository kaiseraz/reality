import type pg from 'pg';
import type { ToolSpec } from './model.ts';

/**
 * A bot's notebook for one job. Every turn starts from a fresh conversation; without this the bot
 * sees only "runs `python3 solve.py`" of its earlier turns, not what came of it, and starts over.
 * Reality writes down what its tools returned; the bot writes its plan, its decisions, what it
 * found and what is still open. The next turn starts from the notebook.
 */

export type NoteKind = 'plan' | 'decision' | 'finding' | 'todo' | 'done' | 'result';
const BOT_KINDS: NoteKind[] = ['plan', 'decision', 'finding', 'todo', 'done'];

export interface Note {
  id: number;
  kind: NoteKind;
  text: string;
}

/** Tool results kept per job; older ones fall out, the bot's own notes stay. */
const RESULTS_KEPT = 40;
const NOTES_KEPT = 80;
/** What a tool result is cut to: enough for the numbers, not the whole log. */
const RESULT_CHARS = 400;
/** What the notebook may take of the instructions. */
const PROMPT_CHARS = 6000;

/** Tools whose results are not worth keeping: they only read the notebook, or the room. */
const NOT_KEPT = new Set(['note', 'remember', 'record_lesson', 'team_status', 'computer_screen']);

export const NOTE_TOOL: ToolSpec = {
  name: 'note',
  description:
    'Writes into your notebook for this job, which you see at the start of every later turn (your conversation does not carry over between turns, the notebook does; what your tools returned is kept there by itself). plan: your current plan with the milestones and how each is checked (a new plan replaces the old). decision: a choice and why. finding: a result you rely on, with its number and where it came from. todo: something still open. done: the todo you finished, in the same words.',
  input_schema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: BOT_KINDS },
      text: { type: 'string' },
    },
    required: ['kind', 'text'],
    additionalProperties: false,
  },
};

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)} …` : t;
};

export class Notebook {
  constructor(private readonly pool: pg.Pool) {}

  async add(botId: string, chatId: string, kind: NoteKind, text: string): Promise<void> {
    const clean = clip(text, kind === 'result' ? RESULT_CHARS + 200 : 1500);
    if (!clean) return;
    await this.pool.query(
      'INSERT INTO bot_notebook (bot_id, chat_id, kind, text) VALUES ($1, $2, $3, $4)',
      [botId, chatId, kind, clean],
    );
    const keep = kind === 'result' ? RESULTS_KEPT : NOTES_KEPT;
    await this.pool.query(
      `DELETE FROM bot_notebook WHERE bot_id = $1 AND chat_id = $2 AND kind ${kind === 'result' ? '=' : '<>'} 'result'
         AND id NOT IN (SELECT id FROM bot_notebook WHERE bot_id = $1 AND chat_id = $2
                          AND kind ${kind === 'result' ? '=' : '<>'} 'result' ORDER BY id DESC LIMIT $3)`,
      [botId, chatId, keep],
    );
  }

  /** What a tool returned, in one line: what was called, and the head of what came back. */
  async result(
    botId: string,
    chatId: string,
    tool: string,
    input: Record<string, unknown>,
    out: { text: string; isError?: boolean | undefined },
  ): Promise<void> {
    if (NOT_KEPT.has(tool)) return;
    const what = clip(JSON.stringify(input), 160);
    await this.add(
      botId,
      chatId,
      'result',
      `${tool}(${what})${out.isError ? ' FAILED' : ''} → ${clip(out.text, RESULT_CHARS)}`,
    );
  }

  async notes(botId: string, chatId: string): Promise<Note[]> {
    const { rows } = await this.pool.query<{ id: string; kind: NoteKind; text: string }>(
      'SELECT id, kind, text FROM bot_notebook WHERE bot_id = $1 AND chat_id = $2 ORDER BY id',
      [botId, chatId],
    );
    return rows.map((r) => ({ id: Number(r.id), kind: r.kind, text: r.text }));
  }
}

/** The todos still open: those no later "done" names. */
export function openTodos(notes: Note[]): Note[] {
  const done = new Set(
    notes.filter((n) => n.kind === 'done').map((n) => n.text.toLowerCase().trim()),
  );
  return notes.filter((n) => n.kind === 'todo' && !done.has(n.text.toLowerCase().trim()));
}

/** The notebook as the bot reads it at the start of a turn; the newest results matter most. */
export function notebookPrompt(notes: Note[]): string {
  if (!notes.length) {
    return `

# Your notebook for this job
Empty. Your conversation does not carry over to your next turn: write your plan with note (kind plan) before you start, and your decisions and findings as you go. What your tools return is kept here by itself.`;
  }
  const plan = notes.filter((n) => n.kind === 'plan').at(-1);
  const list = (kind: NoteKind) => notes.filter((n) => n.kind === kind).map((n) => `- ${n.text}`);
  const sections: string[] = [];
  if (plan) sections.push(`Plan:\n${plan.text}`);
  const decisions = list('decision');
  if (decisions.length) sections.push(`Decisions:\n${decisions.join('\n')}`);
  const findings = list('finding');
  if (findings.length) sections.push(`Findings you rely on:\n${findings.join('\n')}`);
  const open = openTodos(notes).map((n) => `- ${n.text}`);
  if (open.length) sections.push(`Still open:\n${open.join('\n')}`);
  // Newest results first, until the room is used; then in time order for reading.
  const results: string[] = [];
  let room = PROMPT_CHARS - sections.join('\n').length;
  for (const r of notes.filter((n) => n.kind === 'result').reverse()) {
    if (room - r.text.length < 0) break;
    room -= r.text.length;
    results.unshift(`- ${r.text}`);
  }
  if (results.length)
    sections.push(`What your tools returned (newest last):\n${results.join('\n')}`);
  return `

# Your notebook for this job (kept by Reality between your turns)
Go on from here: do not redo what is done, and do not look up again what is written here.
${sections.join('\n\n')}`;
}
