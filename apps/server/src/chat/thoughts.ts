import { createHash } from 'node:crypto';
import type { AgentMessage, Block } from './model.ts';

/**
 * What Claude thought before it called a tool, kept for the rest of the turn. Without it every
 * step starts from the bare calls and results, and the bot works out its plan again each time.
 *
 * Claude takes a thought back only behind exactly the conversation it was thought in, and refuses
 * the whole request otherwise. So every thought is kept with a fingerprint of all that stood
 * before it, and goes along only where that still fits: a picture taken out of an old step
 * silently takes the thoughts behind it along, never the request.
 */

/** Thoughts of this many steps: more than all bots of a team have in work at once. */
const KEPT = 2000;

interface Thought {
  /** The answer as it came, thoughts included; it must go back unchanged. */
  raw: unknown[];
  /** The same answer as the engine keeps it. */
  said: string;
  /** What stood before it. */
  behind: string;
}

export class Thoughts {
  private readonly kept = new Map<string, Thought>();
  /** An endpoint that will not have them: they stay out from then on. */
  off = false;

  /**
   * The conversation with the thoughts that still belong, how many went in, and the fingerprint
   * of all of it: what the next thought stands behind.
   */
  weave(
    start: unknown,
    messages: readonly AgentMessage[],
  ): { messages: unknown[]; behind: string; count: number } {
    const print = createHash('sha256').update(JSON.stringify(start));
    let count = 0;
    const out = messages.map((m): unknown => {
      const had = m.role === 'assistant' && !this.off ? this.kept.get(keyOf(m.content)) : undefined;
      let sent: unknown = m;
      if (
        had &&
        had.behind === print.copy().digest('hex') &&
        had.said === JSON.stringify(m.content)
      ) {
        sent = { role: 'assistant', content: had.raw };
        count++;
      }
      print.update(JSON.stringify(sent));
      return sent;
    });
    return { messages: out, behind: print.digest('hex'), count };
  }

  /** Keeps what was thought before a tool call; an answer in words ends the turn and needs none. */
  keep(raw: readonly { type: string; text?: string }[], said: Block[], behind: string): void {
    const key = keyOf(said);
    if (this.off || !key || !raw.some((b) => /^(redacted_)?thinking$/.test(b.type))) return;
    // Empty words would be refused on their way back.
    if (raw.some((b) => b.type === 'text' && !b.text?.trim())) return;
    this.kept.set(key, { raw: [...raw], said: JSON.stringify(said), behind });
    for (const k of this.kept.keys()) {
      if (this.kept.size <= KEPT) break;
      this.kept.delete(k);
    }
  }
}

/** The id of the first tool call: no two answers share it. */
const keyOf = (content: AgentMessage['content']): string => {
  if (typeof content === 'string') return '';
  for (const b of content) if (b.type === 'tool_use') return b.id;
  return '';
};
