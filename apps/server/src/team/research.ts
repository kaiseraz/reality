import type { TeamMember } from '@reality/schemas';

/**
 * Research before building. A team that designs something (a rocket, a board, a machine) used
 * to start from what the model half remembers of the field, and code then checked that the
 * arithmetic of whatever it made up was right. An engineering team first finds out: what
 * exists of this kind, with real numbers; what the job must meet; which values are realistic;
 * what went wrong for others. So a build team starts with a researcher whose deliverable is a
 * dossier with sources, and every engineer works from that dossier.
 *
 * The dossier also says, before anyone builds, what can hurt someone and what the law asks: a
 * rocket motor, a battery pack, a pressure vessel, a drone each come with hazards, rules and
 * permits that a portfolio piece built in a garage does not escape. That section is checked
 * like the rest, so no engineer starts on a design whose dangers and permits nobody looked up.
 *
 * It happens in two rounds. Before the sketch, as many researchers as the thing has fields look
 * into one field each, and the last of them confirms the numbers in second sources and writes the
 * dossier; the lead draws from that. After it, everyone who builds looks into its own part. One
 * source can be wrong, or copied from another: a number counts as confirmed when two sources of
 * different origin give it, and says "single source" when only one was found.
 */

/** Where the dossier lies in the project folder, for everyone in the team. */
export const DOSSIER_PATH = 'research/dossier.md';
/** Numbers a researcher of one field, or an engineer for its part, has to find with a source. */
export const NOTES_MIN_NUMBERS = 3;
export const NOTES_MIN_SOURCES = 3;
/** The one that writes the dossier builds on the others, and a job builds on six at most. */
export const MAX_RESEARCHERS = 7;
/** The headings the dossier must have, in this order of use. */
export const DOSSIER_SECTIONS = [
  'Reference designs',
  'Requirements',
  'Key numbers',
  'Risks',
  'Safety and permits',
  'Sources',
] as const;
/** Hazards of building and using the thing, each with what is done about it. */
export const DOSSIER_MIN_HAZARDS = 3;
/** Real sources, with a link or DOI each: fewer is an impression, not research. */
export const DOSSIER_MIN_SOURCES = 5;
/** Values the engineers will design with, each with where it comes from. */
export const DOSSIER_MIN_NUMBERS = 5;
/** Comparable things that exist, with their real figures. */
export const DOSSIER_MIN_REFERENCES = 2;

const NUMBERS = 'one per line, "- quantity: value unit [n] [m]"';
const TWO_SOURCES =
  'Two sources of different origin confirm a number: cite both; two pages of one site, or an article and what it was copied from, are one. Open the second source and read the value there, never cite what you did not open. Where they disagree, give the range and say which you take and why. Where you find only one, write "single source" on the line.';

/** What the one who writes the dossier is told it must be. */
export const DOSSIER_BRIEF = `Write the team's research dossier to ${DOSSIER_PATH} in the project folder:
## Reference designs: at least ${DOSSIER_MIN_REFERENCES} real ones of this kind, one per line starting with "- ", each with its figures
## Requirements: what the job must meet
## Key numbers: at least ${DOSSIER_MIN_NUMBERS} the team designs with, ${NUMBERS}
## Bought parts: one line for each part the thing needs from a shop, "- product: outer size; mounting holes (spacing, diameter); URL", both word for word as the page says them, for nobody can hold a part whose holes are guessed. Where no page gives the holes, look at another maker's, and if none does write "holes unknown"
## Risks: what went wrong for others
## Safety and permits: at least ${DOSSIER_MIN_HAZARDS} lines "- hazard: what is done about it" for building, testing and using it; a line "Permits: …" naming the laws, authorities, certifications or club rules that apply where the person is, or "none" and why, citing a source; a line "Stop if: …" naming when the person must not go on, e.g. without a certified motor, a licence or a supervised site
## Sources: at least ${DOSSIER_MIN_SOURCES} real ones, numbered, each with its URL or DOI, also put into your library with study
${TWO_SOURCES} At least half of the key numbers must be confirmed.`;

/** What a file of research holds: the whole dossier, one field of it, or one engineer's part. */
type NotesKind = 'dossier' | 'field' | 'part';

/** The file a deliverable names as its research, and what kind it is. */
export function researchOf(deliverable: string): { path: string; kind: NotesKind } | null {
  const path = /\((?:own research: )?(research\/(?:parts\/)?[a-z0-9-]+\.md)\)$/.exec(
    deliverable,
  )?.[1];
  if (!path) return null;
  const kind =
    path === DOSSIER_PATH ? 'dossier' : path.startsWith('research/parts/') ? 'part' : 'field';
  return { path, kind };
}

/** What a contract says about its research, for the bot that does it; empty when it has none. */
export function researchTask(deliverable: string, buildsOnOthers: boolean): string {
  const own = researchOf(deliverable);
  if (!own) return '';
  const notes = `with "## Key numbers" (at least ${NOTES_MIN_NUMBERS}, ${NUMBERS}), "## Pitfalls" (what went wrong for others) and "## Sources" (at least ${NOTES_MIN_SOURCES} real ones, numbered, each with its URL or DOI, also put into your library with study)`;
  if (own.kind === 'field')
    return `
# Your research
Look into your field only; teammates have the others. Write what you find to ${own.path} in the project folder, ${notes}. Real things of this kind with their figures come first. A teammate confirms your numbers in second sources and writes the dossier from all notes: say where you are unsure.`;
  if (own.kind === 'part')
    return `
# Your research, before you design
Read ${DOSSIER_PATH} in the project folder first, if it is there: take the values of the whole from it, and keep to its Safety and permits. Then look into exactly your part (its materials, processes, standards, bought parts, how others made it) and write ${own.path} ${notes}. ${TWO_SOURCES} Design with these values and name them where you use them. Your contract is met only with these notes.`;
  return `
# Your research
${
  buildsOnOthers
    ? "You bring the research together and check it. Your teammates' notes are in research/ in the project folder. Do not copy their numbers: look each important one up yourself in a source they did not use, look for what contradicts them and each other, and tell the author by @Name what is wrong.\n"
    : ''
}${DOSSIER_BRIEF}`;
}

/**
 * The check behind a file of research: its sections are there, it cites enough real sources by
 * link, its numbers carry citations, and each says whether a second source of another origin
 * confirms it. The dossier also names real designs, hazards and permits. An empty or
 * made-up-looking file fails, and so does the blank test (an emptied file). Code sees that two
 * sources are cited, not that they say it: that is what the one who checks reads them for.
 * Ends with a newline so a here-document inside a subshell still closes.
 */
export function researchCheckCommand({ path, kind }: { path: string; kind: NotesKind }): string {
  const whole = kind === 'dossier';
  const [minSources, minNumbers] = whole
    ? [DOSSIER_MIN_SOURCES, DOSSIER_MIN_NUMBERS]
    : [NOTES_MIN_SOURCES, NOTES_MIN_NUMBERS];
  const what = whole ? 'dossier' : 'notes';
  const py = [
    'import re, sys',
    `p = ${JSON.stringify(path)}`,
    'try:',
    '    t = open(p, encoding="utf-8").read()',
    'except OSError:',
    `    sys.exit("no ${what} at " + p)`,
    'def section(name):',
    '    m = re.search(r"^#+\\s*" + name + r"[^\\n]*\\n(.*?)(?=^#+\\s|\\Z)", t, re.M | re.S | re.I)',
    '    return m.group(1) if m else None',
    'faults = []',
    `for s in ${JSON.stringify(whole ? DOSSIER_SECTIONS : ['Key numbers', 'Pitfalls', 'Sources'])}:`,
    '    if section(s) is None: faults.append("no section " + s)',
    'src = section("Sources") or ""',
    'link = r"(?:https?://[^\\s)>\\]]+|\\b10\\.\\d{4,9}/[^\\s)>\\]]+)"',
    'links = set(re.findall(link, src))',
    `if len(links) < ${minSources}: faults.append("%d sources with a link or DOI (need ${minSources})" % len(links))`,
    'cite = r"\\[(?:\\d+|L\\d+(?:\\.\\d+)?)\\]"',
    'nums = [l for l in (section("Key numbers") or "").splitlines() if l.strip().startswith(("-", "*", "|")) and re.search(r"\\d", l)]',
    'cited = [l for l in nums if re.search(cite, l) or "http" in l]',
    `if len(cited) < ${minNumbers}: faults.append("%d key numbers with a citation (need ${minNumbers})" % len(cited))`,
    // Where a source comes from: its DOI, or the site without its subdomains.
    'def origin(u):',
    '    d = re.search(r"10\\.\\d{4,9}/\\S+", u)',
    '    if d: return d.group(0).lower().rstrip(".,;")',
    '    h = re.sub(r"^https?://", "", u.lower()).split("/")[0].split(":")[0].split(".")',
    '    return ".".join(h[-3:] if len(h) > 2 and len(h[-1]) == 2 and re.fullmatch(r"co|com|ac|gov|gob|org|net|edu", h[-2]) else h[-2:])',
    'marks = {}',
    'for l in src.splitlines():',
    '    m = re.match(r"\\s*(?:[-*]\\s*)?\\[?(L?\\d+)(?:\\.\\d+)?\\]?[.):]?\\s+(.*)", l)',
    '    if m: marks.setdefault(m.group(1), set()).update(origin(u) for u in re.findall(link, m.group(2)))',
    'def sure(l):',
    '    of = [marks.get(c, set()) for c in re.findall(r"\\[(L?\\d+)(?:\\.\\d+)?\\]", l)] + [{origin(u)} for u in re.findall(link, l)]',
    '    return any(a and b and not a & b for i, a in enumerate(of) for b in of[i + 1:])',
    'firm = [l for l in cited if sure(l)]',
    ...(kind === 'field'
      ? []
      : [
          'loose = [l for l in cited if not sure(l) and not re.search(r"single source", l, re.I)]',
          'if loose: faults.append("%d key numbers without a second source of another origin (confirm them, or write single source on the line): %s" % (len(loose), "; ".join(l.strip()[:60] for l in loose[:4])))',
          `if len(firm) < ${Math.ceil(minNumbers / 2)} or 2 * len(firm) < len(cited): faults.append("only %d of %d key numbers confirmed by two sources (need half, and ${Math.ceil(minNumbers / 2)})" % (len(firm), len(cited)))`,
        ]),
    ...(whole
      ? [
          'refs = [l for l in (section("Reference designs") or "").splitlines() if l.strip().startswith(("-", "*", "|")) and re.search(r"\\d", l)]',
          `if len(refs) < ${DOSSIER_MIN_REFERENCES}: faults.append("%d reference designs with figures (need ${DOSSIER_MIN_REFERENCES})" % len(refs))`,
          'safe = section("Safety and permits") or ""',
          'hazards = [l for l in safe.splitlines() if re.match(r"\\s*[-*]\\s+[^:]{3,}:\\s*\\S.{5,}", l) and not re.match(r"\\s*[-*]\\s*(permits?|stop if)\\b", l, re.I)]',
          `if len(hazards) < ${DOSSIER_MIN_HAZARDS}: faults.append("%d hazards with what is done about them (need ${DOSSIER_MIN_HAZARDS})" % len(hazards))`,
          'permit = re.search(r"^\\s*(?:[-*]\\s*)?\\**permits?\\**\\s*:\\s*(.+)$", safe, re.M | re.I)',
          'if not permit: faults.append("no Permits: line (the laws, authorities or rules that apply, or none and why)")',
          'elif not (re.search(cite, permit.group(1)) or "http" in permit.group(1)): faults.append("the Permits: line cites no source")',
          'if not re.search(r"^\\s*(?:[-*]\\s*)?\\**stop if\\**\\s*:\\s*\\S", safe, re.M | re.I): faults.append("no Stop if: line (when the person must not go on)")',
        ]
      : []),
    `if faults: sys.exit("${what}: " + "; ".join(faults))`,
    `said = "${what}: %d sources, %d cited key numbers, %d of them confirmed by two sources" % (len(links), len(cited), len(firm))`,
    ...(whole
      ? ['said += ", %d reference designs, %d hazards, permits named" % (len(refs), len(hazards))']
      : []),
    'print(said)',
  ].join('\n');
  return `python3 - <<'RESEARCH'\n${py}\nRESEARCH\n`;
}

/**
 * Where the research before the sketch stands: nobody did it, it is under way, it is there, or
 * it ended without a dossier (its time ran out, or the person did not want it).
 */
export type ResearchState = 'none' | 'open' | 'done' | 'failed' | 'declined';

const key = (n: string) => n.trim().replace(/^@/, '').toLowerCase();

/** Everyone a member builds on, directly or through others. */
function upstream(members: Pick<TeamMember, 'name' | 'after'>[], name: string): Set<string> {
  const byName = new Map(members.map((m) => [key(m.name), m]));
  const seen = new Set<string>();
  const walk = (n: string) => {
    for (const a of byName.get(n)?.after ?? []) {
      if (seen.has(key(a))) continue;
      seen.add(key(a));
      walk(key(a));
    }
  };
  walk(key(name));
  return seen;
}

/** Whether a team builds something: an engineer designs or makes a thing in it. */
export const buildsSomething = (members: Pick<TeamMember, 'role'>[]) =>
  members.some((m) => m.role === 'engineer');

/** Names for a researcher Reality adds, the first one not taken. */
const RESEARCHER_NAMES = ['Ines', 'Tove', 'Juno', 'Mara', 'Lior', 'Sena'];

/** The researcher a build team gets when the lead brought none. */
export function researcherFor(goal: string, taken: string[], domains: string[] = []): TeamMember {
  const used = new Set(taken.map(key));
  let name = RESEARCHER_NAMES.find((n) => !used.has(key(n)));
  for (let i = 2; !name; i++) if (!used.has(`ines ${i}`)) name = `Ines ${i}`;
  return {
    name,
    role: 'researcher',
    mission:
      `Find out what is known before anyone builds: ${goal.slice(0, 300)}. Fill the knowledge folder first (knowledge_folder, all parts of the thing in one call) and close its gaps; then search the web (search_web; collect_values for the same figures of many things at once) and the literature for real designs of this kind with their figures, the drawings and data sheets that give their dimensions (open them, and see them with look_at), the standards and requirements, realistic values, and what went wrong for others.`.slice(
        0,
        1000,
      ),
    deliverable: "The team's research dossier",
    check: { type: 'research' },
    budgetMinutes: 60,
    // The sites the lead named for the others, which the person sees on the same card.
    domains: [...new Set(domains)].slice(0, 10),
    after: [],
  };
}

/** Whether a member's work waits, directly or through others, for an engineer. */
function waitsForEngineer(members: Pick<TeamMember, 'name' | 'role' | 'after'>[], name: string) {
  const engineers = new Set(members.filter((m) => m.role === 'engineer').map((m) => key(m.name)));
  return [...upstream(members, name)].some((n) => engineers.has(n));
}

/** A name as a file is called. */
const slug = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'notes';

const naming = (deliverable: string, tail: string) =>
  `${deliverable.slice(0, 497 - tail.length)} (${tail})`;

/** Everyone who builds looks into its own part first. */
const partResearch = (m: TeamMember): TeamMember =>
  m.role === 'engineer' && !researchOf(m.deliverable)
    ? {
        ...m,
        deliverable: naming(m.deliverable, `own research: research/parts/${slug(m.name)}.md`),
      }
    : m;

/**
 * A build team researches before it builds, whatever the lead proposed. It gets a researcher
 * when it has none; every engineer builds on the one that writes the dossier (so it starts on
 * that, not on what the model remembers). With several researchers each has its own field and
 * its own notes, and the last of them checks those and writes the dossier. Code, not the lead's
 * wording, decides that the research is done. What a researched thing's engineers still look
 * into is their own part.
 */
export function withResearch(
  goal: string,
  members: TeamMember[],
  /** beforeSketch: these are the researchers alone, and the lead draws from what they find. */
  { beforeSketch = false, state = 'none' as ResearchState } = {},
): TeamMember[] {
  if (!beforeSketch && !buildsSomething(members)) return members;
  if (!beforeSketch && state !== 'none') return members.map(partResearch);
  let team = [...members];
  if (!team.some((m) => m.role === 'researcher')) {
    team = [
      researcherFor(
        goal,
        team.map((m) => m.name),
        team.flatMap((m) => m.domains),
      ),
      ...team,
    ];
  }
  const first = team.filter((m) => m.role === 'researcher' && !waitsForEngineer(team, m.name));
  // The one that builds on most of the others brings it together; without any order, the last.
  const depth = (m: TeamMember) => upstream(first, m.name).size;
  const writer = first.reduce<TeamMember | undefined>(
    (best, m) => (!best || depth(m) >= depth(best) ? m : best),
    undefined,
  );
  if (!writer) return team.map(partResearch);
  const fields = new Set(first.filter((m) => m !== writer).map((m) => m.name));
  return team.map((m) => {
    if (m.role === 'engineer') {
      const have = upstream(team, m.name);
      // An engineer after another engineer gets the research through that one.
      const engineers = team.filter((e) => e.role === 'engineer').map((e) => key(e.name));
      const waits = have.has(key(writer.name)) || engineers.some((e) => have.has(e));
      return partResearch(waits ? m : { ...m, after: [writer.name, ...m.after].slice(0, 6) });
    }
    if (m !== writer && !fields.has(m.name)) return m;
    const path = m === writer ? DOSSIER_PATH : `research/${slug(m.name)}.md`;
    const have = upstream(team, m.name);
    return {
      ...m,
      ...(m === writer
        ? { after: [...m.after, ...[...fields].filter((n) => !have.has(key(n)))].slice(0, 6) }
        : {}),
      deliverable: naming(m.deliverable, path),
      check: { type: 'research' },
    };
  });
}
