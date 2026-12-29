import type { AgentMessage } from './model.ts';

/**
 * So many screens stay before all of them go. Read again from the cache, a picture costs a
 * twentieth of what it costs to write the steps behind it anew after every click.
 */
export const SCREENS_KEPT = 10;

export function screensIn(convo: readonly AgentMessage[]): number {
  let n = 0;
  for (const m of convo) {
    if (m.role !== 'user' || typeof m.content === 'string') continue;
    for (const r of m.content) {
      if (Array.isArray(r.content)) n += r.content.filter((p) => p.type === 'image').length;
    }
  }
  return n;
}

/** Replaces the screen pictures of earlier steps with a note; the text beside them stays. */
export function forgetOldScreens(convo: AgentMessage[]): void {
  for (const m of convo) {
    if (m.role !== 'user' || typeof m.content === 'string') continue;
    for (const r of m.content) {
      if (!Array.isArray(r.content) || !r.content.some((p) => p.type === 'image')) continue;
      const text = r.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n');
      r.content = `${text}\n(The picture that was here is no longer shown.)`;
    }
  }
}
