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
 */

/** Where the dossier lies in the project folder, for everyone in the team. */
export const DOSSIER_PATH = 'research/dossier.md';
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

/** What the researcher is told the dossier must be, appended to its mission. */
export const DOSSIER_BRIEF =
  `Write the team's research dossier to ${DOSSIER_PATH} before anyone builds: ` +
  `## Reference designs (at least ${DOSSIER_MIN_REFERENCES} real ones of this kind, one per line starting with "- ", each with its figures), ` +
  `## Requirements (what the job must meet), ` +
  `## Key numbers (at least ${DOSSIER_MIN_NUMBERS} lines "- quantity: value unit [n]" the engineers design with, each citing a source), ` +
  `## Risks (what went wrong for others), ` +
  `## Safety and permits (at least ${DOSSIER_MIN_HAZARDS} lines "- hazard: what is done about it" for building, testing and using it; a line "Permits: …" naming the laws, authorities, certifications or club rules that apply where the person is, or "none" and why, citing a source; a line "Stop if: …" naming when the person must not go on, e.g. without a certified motor, a licence or a supervised site), ` +
  `## Sources (at least ${DOSSIER_MIN_SOURCES} numbered real sources, each with its URL or DOI, also put into your library with study).`;

/**
 * The check behind the dossier: its sections are there, it cites enough real sources by link,
 * its key numbers each carry a citation, and its reference designs name real figures. An empty
 * or made-up-looking dossier fails, and so does the blank test (an emptied file).
 * Ends with a newline so a here-document inside a subshell still closes.
 */
export function dossierCheckCommand(): string {
  const py = [
    'import re, sys',
    `p = ${JSON.stringify(DOSSIER_PATH)}`,
    'try:',
    '    t = open(p, encoding="utf-8").read()',
    'except OSError:',
    '    sys.exit("no dossier at " + p)',
    'def section(name):',
    '    m = re.search(r"^#+\\s*" + name + r"[^\\n]*\\n(.*?)(?=^#+\\s|\\Z)", t, re.M | re.S | re.I)',
    '    return m.group(1) if m else None',
    'faults = []',
    `for s in ${JSON.stringify(DOSSIER_SECTIONS)}:`,
    '    if section(s) is None: faults.append("no section " + s)',
    'src = section("Sources") or ""',
    'links = set(re.findall(r"(?:https?://[^\\s)>\\]]+|\\b10\\.\\d{4,9}/[^\\s)>\\]]+)", src))',
    `if len(links) < ${DOSSIER_MIN_SOURCES}: faults.append("%d sources with a link or DOI (need ${DOSSIER_MIN_SOURCES})" % len(links))`,
    'cite = r"\\[(?:\\d+|L\\d+(?:\\.\\d+)?)\\]"',
    'nums = [l for l in (section("Key numbers") or "").splitlines() if l.strip().startswith(("-", "*", "|")) and re.search(r"\\d", l)]',
    'cited = [l for l in nums if re.search(cite, l) or "http" in l]',
    `if len(cited) < ${DOSSIER_MIN_NUMBERS}: faults.append("%d key numbers with a citation (need ${DOSSIER_MIN_NUMBERS})" % len(cited))`,
    'refs = [l for l in (section("Reference designs") or "").splitlines() if l.strip().startswith(("-", "*", "|")) and re.search(r"\\d", l)]',
    `if len(refs) < ${DOSSIER_MIN_REFERENCES}: faults.append("%d reference designs with figures (need ${DOSSIER_MIN_REFERENCES})" % len(refs))`,
    'safe = section("Safety and permits") or ""',
    'hazards = [l for l in safe.splitlines() if re.match(r"\\s*[-*]\\s+[^:]{3,}:\\s*\\S.{5,}", l) and not re.match(r"\\s*[-*]\\s*(permits?|stop if)\\b", l, re.I)]',
    `if len(hazards) < ${DOSSIER_MIN_HAZARDS}: faults.append("%d hazards with what is done about them (need ${DOSSIER_MIN_HAZARDS})" % len(hazards))`,
    'permit = re.search(r"^\\s*(?:[-*]\\s*)?\\**permits?\\**\\s*:\\s*(.+)$", safe, re.M | re.I)',
    'if not permit: faults.append("no Permits: line (the laws, authorities or rules that apply, or none and why)")',
    'elif not (re.search(cite, permit.group(1)) or "http" in permit.group(1)): faults.append("the Permits: line cites no source")',
    'if not re.search(r"^\\s*(?:[-*]\\s*)?\\**stop if\\**\\s*:\\s*\\S", safe, re.M | re.I): faults.append("no Stop if: line (when the person must not go on)")',
    'if faults: sys.exit("dossier: " + "; ".join(faults))',
    'print("dossier: %d sources, %d cited key numbers, %d reference designs, %d hazards, permits named" % (len(links), len(cited), len(refs), len(hazards)))',
  ].join('\n');
  return `python3 - <<'DOSSIER'\n${py}\nDOSSIER\n`;
}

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
export function researcherFor(goal: string, taken: string[]): TeamMember {
  const used = new Set(taken.map(key));
  let name = RESEARCHER_NAMES.find((n) => !used.has(key(n)));
  for (let i = 2; !name; i++) if (!used.has(`ines ${i}`)) name = `Ines ${i}`;
  return {
    name,
    role: 'researcher',
    mission:
      `Find out what is known before anyone builds: ${goal.slice(0, 300)}. Search the web and the literature for real designs of this kind with their figures, the standards and requirements, realistic values, and what went wrong for others.`.slice(
        0,
        1000,
      ),
    deliverable: "The team's research dossier",
    check: { type: 'command', command: dossierCheckCommand() },
    budgetMinutes: 60,
    domains: [],
    after: [],
  };
}

/** Whether a member's work waits, directly or through others, for an engineer. */
function waitsForEngineer(members: Pick<TeamMember, 'name' | 'role' | 'after'>[], name: string) {
  const engineers = new Set(members.filter((m) => m.role === 'engineer').map((m) => key(m.name)));
  return [...upstream(members, name)].some((n) => engineers.has(n));
}

/**
 * A build team researches before it builds, whatever the lead proposed. It gets a researcher
 * when it has none; every engineer builds on the researchers that go first (so it starts on
 * the dossier, not on what the model remembers); and each of those researchers has the
 * dossier as its job, with the dossier check as its contract's check, so code (not the lead's
 * wording) decides that the research is done.
 */
export function withResearch(goal: string, members: TeamMember[]): TeamMember[] {
  if (!buildsSomething(members)) return members;
  let team = [...members];
  if (!team.some((m) => m.role === 'researcher')) {
    team = [
      researcherFor(
        goal,
        team.map((m) => m.name),
      ),
      ...team,
    ];
  }
  const first = team
    .filter((m) => m.role === 'researcher' && !waitsForEngineer(team, m.name))
    .map((m) => m.name);
  if (!first.length) return team;
  const ahead = new Set(first.map(key));
  return team.map((m) => {
    if (m.role === 'engineer') {
      const have = upstream(team, m.name);
      // An engineer after another engineer gets the research through that one.
      const engineers = team.filter((e) => e.role === 'engineer').map((e) => key(e.name));
      if (engineers.some((e) => have.has(e))) return m;
      const missing = first.filter((r) => !have.has(key(r)));
      return missing.length ? { ...m, after: [...missing, ...m.after].slice(0, 6) } : m;
    }
    if (!ahead.has(key(m.name))) return m;
    return {
      ...m,
      mission: m.mission.includes(DOSSIER_PATH)
        ? m.mission
        : `${m.mission} ${DOSSIER_BRIEF}`.slice(0, 1000),
      deliverable: m.deliverable.includes(DOSSIER_PATH)
        ? m.deliverable
        : `${m.deliverable} (${DOSSIER_PATH})`.slice(0, 500),
      check: { type: 'command', command: dossierCheckCommand() },
    };
  });
}
