/** A note between the bots, as the person sees it: a short one whole, a long one by its first words. */
export function splitNote(text: string): { head: string; rest: boolean } {
  const t = text.trim();
  if (t.length <= 200 && t.split('\n').length <= 3) return { head: t, rest: false };
  // The first thought: up to a bracket, the end of a sentence or of a line.
  const first = /^[\s\S]{12,}?(?= \(|[.;]\s|:\s*\n|\n)/.exec(t)?.[0] ?? t;
  const head = first.length <= 120 ? first : `${first.slice(0, 120).replace(/\s+\S*$/, '')} …`;
  return { head, rest: true };
}
