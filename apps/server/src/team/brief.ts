import type { ChatMessage, ProjectBrief } from '@reality/schemas';
import { checkCriterion, type CriterionResult, type Evidence } from '../verification/criteria.ts';

/**
 * The project brief. A lead that was told "a rocket that flies well" used to guess the rest
 * (size, motor, budget) and build what its tools could prove, not what the person wanted. Now
 * the lead asks what is the person's to decide, then writes the brief: what it is for, when it
 * is done (values a checked lab task reports), the limits and its assumptions. The person
 * confirms it with the team card, and the work is judged against it by code.
 */

/** The brief of the team hired in this chat, the newest one; none before a team is hired. */
export function hiredBrief(messages: ChatMessage[]): ProjectBrief | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const c = messages[i]?.card;
    if (c?.kind === 'team' && c.status === 'hired') return c.brief;
  }
  return undefined;
}

/** A brief criterion in words: "apogee_m 700–900 (reaches 800 m)". */
export function criterionText(c: ProjectBrief['done'][number]): string {
  const range =
    c.target !== undefined
      ? `= ${c.target}${c.tolerancePercent !== undefined ? ` ± ${c.tolerancePercent} %` : ''}`
      : c.min !== undefined && c.max !== undefined
        ? `${c.min}–${c.max}`
        : c.min !== undefined
          ? `≥ ${c.min}`
          : `≤ ${String(c.max)}`;
  return `${c.field} ${range} (${c.note})`;
}

/** Each criterion of the brief against the room's checked lab results, the newest first. */
export function briefStatus(brief: ProjectBrief, evidence: Evidence[]): CriterionResult[] {
  return brief.done.map((c, i) =>
    checkCriterion(
      {
        field: c.field,
        ...(c.min !== undefined ? { min: c.min } : {}),
        ...(c.max !== undefined ? { max: c.max } : {}),
        ...(c.target !== undefined ? { target: c.target } : {}),
        ...(c.tolerancePercent !== undefined ? { tolerancePercent: c.tolerancePercent } : {}),
        note: c.note,
      },
      `P${i + 1}`,
      evidence,
    ),
  );
}

/** The brief's state in lines, for the lead's team_status. */
export function briefLines(brief: ProjectBrief, evidence: Evidence[]): string[] {
  const results = briefStatus(brief, evidence);
  const met = results.filter((r) => r.status === 'met').length;
  if (!results.length)
    return [
      `Project brief (nothing the lab measures; the contracts' own checks decide): ${brief.purpose}`,
    ];
  return [
    `Project brief (${met} of ${results.length} met by checked lab results): ${brief.purpose}`,
    ...brief.done
      .map((c, i) => [c, results[i]] as const)
      .map(
        ([c, r]) =>
          `- ${r?.id ?? '?'} ${criterionText(c)}: ${r?.status ?? 'open'}${r && r.actual !== null ? ` (actual ${String(r.actual)}, evidence ${r.evidenceId ?? '?'})` : ''}`,
      ),
  ];
}

/** The brief as a specialist reads it: what the whole team works towards. */
export function briefPrompt(brief: ProjectBrief): string {
  const list = (title: string, items: string[]) =>
    items.length ? `\n${title}:\n${items.map((x) => `- ${x}`).join('\n')}` : '';
  return `

# Project brief (agreed with the person)
Purpose: ${brief.purpose}
${
  brief.done.length
    ? `Done when (values a checked lab task reports, under these names):\n${brief.done.map((c) => `- ${criterionText(c)}`).join('\n')}`
    : "Done when every contract's own check passed: nothing here is measured in the lab."
}${list('Limits', brief.limits)}${list('Assumed by the lead', brief.assumptions)}
Your part serves this brief: ${brief.done.length ? 'report the values it names under exactly those names, and ' : ''}tell the lead at once when something you find makes a criterion or a limit impossible.`;
}
