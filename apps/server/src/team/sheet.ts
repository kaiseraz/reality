import type pg from 'pg';
import type { ToolSpec } from '../chat/model.ts';
import type { ToolOutcome } from '../chat/tools.ts';
import type { Evidence } from '../verification/criteria.ts';

/**
 * The team sheet: the numbers a team's parts hang on, in one place per room. A specialist puts
 * the values others build on there (an engine's Isp and thrust, a board's outline and its tallest
 * part, a stage's dry mass) with the lab task that computed them; whoever builds on them reads
 * them there. In the comparison runs, work was lost at the handover: a board shared as a file was
 * an old one, an enclosure was built without the heights of the parts on the board. A value is
 * "checked" when a lab task of this room whose independent checks passed reports it; otherwise
 * it is only claimed, and the sheet says so.
 */

export type SheetValue = number | string | boolean;

export interface SheetEntry {
  key: string;
  value: SheetValue;
  unit: string;
  note: string;
  botId: string;
  /** The lab task that computed it, if one was named. */
  taskId: string | null;
  /** A checked lab task of this room reports this value. */
  checked: boolean;
  /** Counts up each time the value changes. */
  version: number;
  updatedAt: string;
}

/** The checked lab results of a room (as the mission criteria read them). */
export type CheckedEvidence = (chatId: string) => Promise<Evidence[]>;

const KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/;
export const MAX_ENTRIES = 200;

/** Whether two values are the same reading: numbers up to rounding, text without case. */
export function sameValue(a: unknown, b: SheetValue): boolean {
  if (typeof b === 'number') {
    const x = typeof a === 'number' ? a : Number(a);
    if (!Number.isFinite(x)) return false;
    // A teammate shares 270.7 for a lab's 270.68: a value rounded to its last digit is the same
    // value, once it has three significant digits (so a bare 1 does not stand for 0.6).
    const [whole = '', frac = ''] = String(Math.abs(b)).split('.');
    const digits = (whole.replace(/^0+/, '') + frac).replace(/^0+/, '').length;
    const rounding = digits >= 3 && !String(b).includes('e') ? 0.5 * 10 ** -frac.length : 0;
    return Math.abs(x - b) <= Math.max(1e-6 * Math.max(1, Math.abs(b)), rounding * (1 + 1e-9));
  }
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

/** Whether a checked lab task (by id or its first 8 characters) reports this value. */
export function backedBy(evidence: Evidence[], taskId: string, value: SheetValue): boolean {
  const prefix = taskId.trim().slice(0, 8).toLowerCase();
  if (prefix.length < 8) return false;
  return evidence.some(
    (e) =>
      e.stepId.toLowerCase().startsWith(`${prefix}/`) &&
      Object.values(e.values).some((v) => sameValue(v, value)),
  );
}

export class TeamSheet {
  constructor(private readonly deps: { pool: pg.Pool; evidence: CheckedEvidence }) {}

  async list(chatId: string): Promise<SheetEntry[]> {
    const { rows } = await this.deps.pool.query<{
      key: string;
      value: SheetValue;
      unit: string;
      note: string;
      bot_id: string;
      task_id: string | null;
      checked: boolean;
      version: number;
      updated_at: Date;
    }>('SELECT * FROM team_sheet WHERE chat_id = $1 ORDER BY key', [chatId]);
    return rows.map((r) => ({
      key: r.key,
      value: r.value,
      unit: r.unit,
      note: r.note,
      botId: r.bot_id,
      taskId: r.task_id,
      checked: r.checked,
      version: r.version,
      updatedAt: r.updated_at.toISOString(),
    }));
  }

  /**
   * Puts values on the sheet. A changed value counts up its version, so those who built on the
   * old one see that it moved. Returns what was put, with whether each is checked.
   */
  async share(
    chatId: string,
    botId: string,
    entries: { key: string; value: SheetValue; unit?: string; note?: string }[],
    taskId: string | null,
  ): Promise<SheetEntry[]> {
    const evidence = taskId ? await this.deps.evidence(chatId) : [];
    const have = new Map((await this.list(chatId)).map((e) => [e.key, e]));
    for (const e of entries) {
      const old = have.get(e.key);
      if (!old && have.size >= MAX_ENTRIES)
        throw new Error(`The sheet holds ${MAX_ENTRIES} values at most.`);
      const checked = taskId ? backedBy(evidence, taskId, e.value) : false;
      const moved = !old || !sameValue(old.value, e.value);
      await this.deps.pool.query(
        `INSERT INTO team_sheet (chat_id, key, value, unit, note, bot_id, task_id, checked, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1)
         ON CONFLICT (chat_id, key) DO UPDATE SET value = $3,
           unit = CASE WHEN $4 = '' THEN team_sheet.unit ELSE $4 END,
           note = CASE WHEN $5 = '' THEN team_sheet.note ELSE $5 END, bot_id = $6,
           task_id = $7, checked = $8, version = team_sheet.version + $9, updated_at = now()`,
        [
          chatId,
          e.key,
          JSON.stringify(e.value),
          (e.unit ?? '').slice(0, 30),
          (e.note ?? '').slice(0, 300),
          botId,
          taskId,
          checked,
          moved ? 1 : 0,
        ],
      );
      have.set(e.key, { ...(old as SheetEntry), key: e.key });
    }
    const keys = new Set(entries.map((e) => e.key));
    return (await this.list(chatId)).filter((e) => keys.has(e.key));
  }

  /** When this bot last put something on the sheet of this room, or null. */
  async lastShare(chatId: string, botId: string): Promise<string | null> {
    const { rows } = await this.deps.pool.query<{ at: Date | null }>(
      'SELECT max(updated_at) AS at FROM team_sheet WHERE chat_id = $1 AND bot_id = $2',
      [chatId, botId],
    );
    return rows[0]?.at?.toISOString() ?? null;
  }
}

export const SHEET_TOOLS: ToolSpec[] = [
  {
    name: 'share_values',
    description:
      "Puts the numbers your teammates build on onto the team sheet (dimensions, masses, Isp and thrust, a board's outline and its tallest part, positions of connectors and holes): hand over numbers, not files. Name the lab task that computed them (task) and they are marked checked when its checked result reports them; otherwise they stand as claimed. Share again when a value changes: those who built on it see that it moved.",
    input_schema: {
      type: 'object',
      properties: {
        values: {
          type: 'array',
          maxItems: 40,
          items: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                description: 'Short and exact, e.g. board_width_mm, stage1_dry_mass_kg, isp_vac_s',
              },
              value: { type: ['number', 'string', 'boolean'] },
              unit: { type: 'string' },
              note: { type: 'string', description: 'What it is, in a few words' },
            },
            required: ['key', 'value'],
            additionalProperties: false,
          },
        },
        task: {
          type: 'string',
          description:
            'Id (or first 8 characters) of the lab task whose checked result has these values',
        },
      },
      required: ['values'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_sheet',
    description:
      'Reads the team sheet: every shared value with who shared it, from which lab task, whether it is checked and whether it changed since you last shared. Build on these values exactly, not on what you remember from the chat.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

export const SHEET_PRESENCE: Record<string, ['working' | 'reading', string]> = {
  share_values: ['working', 'shares values with the team'],
  read_sheet: ['reading', 'reads the team sheet'],
};

/** One line per value, for the prompt and for read_sheet. */
export function sheetLines(
  entries: SheetEntry[],
  names: (botId: string) => string,
  since: string | null,
): string[] {
  return entries.map((e) => {
    const value = typeof e.value === 'number' ? String(e.value) : JSON.stringify(e.value);
    const source = e.checked
      ? `checked, lab task ${e.taskId?.slice(0, 8)}`
      : e.taskId
        ? `NOT in the checked result of lab task ${e.taskId.slice(0, 8)}`
        : 'claimed, no lab task';
    const moved =
      since && e.version > 1 && e.updatedAt > since ? ' — CHANGED since you last shared' : '';
    return `- ${e.key} = ${value}${e.unit ? ` ${e.unit}` : ''} (${names(e.botId)}, ${source}${e.version > 1 ? `, v${e.version}` : ''})${e.note ? ` ${e.note}` : ''}${moved}`;
  });
}

/** The sheet in the prompt of a teammate: what the parts hang on, as it stands now. */
export function sheetPrompt(lines: string[]): string {
  return `

# Team sheet (the numbers this team's parts hang on)
${lines.length ? lines.join('\n') : '- empty so far'}
Build on these values exactly; when you need one that is not here, ask its owner by @Name to share it. When you produce a value someone else builds on, share_values it with the lab task that computed it. A value marked CHANGED moved after you last shared: check that your work still fits it. When you draw a part on the bench, name the sheet values it is built to (sheet: [...]) and draw each with from_sheet, so the check measures the drawing against the calculation.`;
}

/** Runs a sheet tool; undefined when the name is not one. */
export async function sheetTool(
  sheet: TeamSheet,
  ctx: { chatId: string; botId: string; names: (botId: string) => string },
  name: string,
  input: Record<string, unknown>,
): Promise<ToolOutcome | undefined> {
  if (name === 'read_sheet') {
    const lines = sheetLines(
      await sheet.list(ctx.chatId),
      ctx.names,
      await sheet.lastShare(ctx.chatId, ctx.botId),
    );
    return { text: lines.length ? lines.join('\n') : 'The team sheet is empty.' };
  }
  if (name !== 'share_values') return undefined;
  const raw = Array.isArray(input.values) ? input.values.slice(0, 40) : [];
  const entries: { key: string; value: SheetValue; unit?: string; note?: string }[] = [];
  for (const v of raw as Record<string, unknown>[]) {
    const key = typeof v.key === 'string' ? v.key.trim() : '';
    const value = v.value;
    if (!KEY.test(key))
      return {
        text: `"${key}" is not a key: letters, digits and _ . - only, starting with a letter.`,
        isError: true,
      };
    if (
      typeof value === 'number'
        ? !Number.isFinite(value)
        : typeof value !== 'string' && typeof value !== 'boolean'
    )
      return { text: `${key}: the value must be a number, text or true/false.`, isError: true };
    entries.push({
      key,
      value: typeof value === 'string' ? value.slice(0, 300) : (value as number | boolean),
      ...(typeof v.unit === 'string' ? { unit: v.unit } : {}),
      ...(typeof v.note === 'string' ? { note: v.note } : {}),
    });
  }
  if (!entries.length) return { text: 'Give at least one value.', isError: true };
  const task =
    typeof input.task === 'string' && input.task.trim() ? input.task.trim().slice(0, 64) : null;
  const put = await sheet.share(ctx.chatId, ctx.botId, entries, task);
  const unchecked = put.filter((e) => !e.checked).map((e) => e.key);
  return {
    text:
      `On the sheet: ${put.map((e) => e.key).join(', ')}.` +
      (task && unchecked.length
        ? ` Not found in the checked result of lab task ${task.slice(0, 8)}: ${unchecked.join(', ')} (claimed only; if they come from that result, check the number and the task id).`
        : !task
          ? ' Claimed only: name the lab task that computed them to have them checked.'
          : ' All checked against the lab result.'),
  };
}
