import type pg from 'pg';

/**
 * What the independent checks found wrong in a person's work, kept as lessons every bot of that
 * person reads before it works. Written by code from the checks' own verdicts, never by a bot:
 * a bot can learn a wrong lesson, a failed check is a fact. The same finding on another board
 * counts up instead of repeating, so the most frequent mistakes come first.
 */

export interface CheckLesson {
  domain: string;
  key: string;
  text: string;
  count: number;
  updatedAt: string;
}

/** A finding without what is particular to one board: part references, numbers, ids. */
export function lessonText(finding: string): string {
  return finding
    .replace(/\s+/g, ' ')
    .replace(/\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g, 'the task')
    .replace(
      /\b(?:U|R|C|L|D|Q|J|Y|SW|RS|H|M|E|P|F|K|T|TP)\d{1,3}\b/g,
      (ref) => `${ref.replace(/\d+$/, '')}?`,
    )
    .trim()
    .slice(0, 300);
}

/** Two findings are one lesson when they differ only in numbers. */
export const lessonKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/\d+([.,]\d+)?/g, '#')
    .replace(/[^a-z#?]+/g, ' ')
    // A list of numbers is one: "pins 9, 10, 11" and "pins 22, 23" are the same mistake.
    .replace(/#(?: #)+/g, '#')
    .trim()
    .slice(0, 160);

export class CheckLessons {
  constructor(private readonly pool: pg.Pool) {}

  /** Records a task's findings once: a task seen before adds nothing again. */
  async record(
    ownerId: string | null,
    domain: string,
    taskId: string,
    findings: string[],
  ): Promise<number> {
    let added = 0;
    const seen = new Set<string>();
    for (const f of findings) {
      const text = lessonText(f);
      const key = lessonKey(text);
      if (text.length < 12 || seen.has(key)) continue;
      seen.add(key);
      const { rowCount } = await this.pool.query(
        `INSERT INTO check_lessons (owner_key, domain, key, text, count, tasks)
         VALUES ($1, $2, $3, $4, 1, ARRAY[$5::text])
         ON CONFLICT (owner_key, domain, key) DO UPDATE
           SET count = check_lessons.count + 1, text = EXCLUDED.text, updated_at = now(),
               tasks = check_lessons.tasks || EXCLUDED.tasks
         WHERE NOT ($5::text = ANY (check_lessons.tasks))`,
        [ownerId ?? '', domain, key, text, taskId],
      );
      added += rowCount ?? 0;
    }
    return added;
  }

  /** The person's most frequent findings of the last two months, the newest first among equals. */
  async top(ownerId: string | null, limit = 8): Promise<CheckLesson[]> {
    const { rows } = await this.pool.query<{
      domain: string;
      key: string;
      text: string;
      count: number;
      updated_at: Date;
    }>(
      `SELECT domain, key, text, count, updated_at FROM check_lessons
        WHERE owner_key = $1 AND updated_at > now() - interval '60 days'
        ORDER BY count DESC, updated_at DESC LIMIT $2`,
      [ownerId ?? '', limit],
    );
    return rows.map((r) => ({
      domain: r.domain,
      key: r.key,
      text: r.text,
      count: r.count,
      updatedAt: r.updated_at.toISOString(),
    }));
  }

  /** The person takes a lesson back: a wrong finding should not keep steering every bot. */
  async remove(ownerId: string | null, domain: string, key: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      'DELETE FROM check_lessons WHERE owner_key = $1 AND domain = $2 AND key = $3',
      [ownerId ?? '', domain, key],
    );
    return (rowCount ?? 0) > 0;
  }
}

/** The lessons as a prompt section: empty when there are none. */
export function checkLessonsPrompt(lessons: CheckLesson[]): string {
  if (lessons.length === 0) return '';
  return `\n\nWhat Reality's independent checks found wrong in this person's earlier work (counted by code, most frequent first). Do not repeat it:\n${lessons
    .map((l) => `- ${l.count > 1 ? `${l.count}x ` : ''}${l.domain}: ${l.text}`)
    .join('\n')}`;
}
