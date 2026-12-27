import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TeamMember, type BotView } from '@reality/schemas';
import type { Chat } from '../src/chat/store.ts';
import type { BotComputers } from '../src/computer/computers.ts';
import {
  DOSSIER_PATH,
  researchCheckCommand,
  researcherFor,
  researchOf,
  researchTask,
  withResearch,
  type ResearchState,
} from '../src/team/research.ts';
import { dependencyProblem, teamTool, type TeamToolDeps } from '../src/team/tools.ts';

const job = (name: string, role: string, after: string[] = []) =>
  TeamMember.parse({
    name,
    role,
    mission: `${name} does its part of the rocket.`,
    deliverable: `${name}'s part`,
    check: { type: 'command', command: `python3 check_${name.toLowerCase()}.py` },
    budgetMinutes: 60,
    after,
  });

/** A brief as a lead writes it after asking the person. */
const BRIEF = {
  purpose: 'Works as the person asked',
  done: [{ field: 'score', min: 1, note: 'it works' }],
};

describe('a team that builds researches first', () => {
  it('gets a researcher when the lead brought none, and every engineer builds on it', () => {
    const team = withResearch('Design a rocket for 15 t to LEO', [
      job('Ada', 'engineer'),
      job('Otto', 'engineer', ['Ada']),
    ]);
    expect(team).toHaveLength(3);
    const r = team[0]!;
    expect(r.role).toBe('researcher');
    expect(r.mission).toContain('15 t to LEO');
    expect(r.deliverable).toContain(DOSSIER_PATH);
    expect(r.check).toEqual({ type: 'research' });
    expect(team.find((m) => m.name === 'Ada')?.after).toEqual([r.name]);
    // Otto already waits for Ada, who waits for the research: nothing to add.
    expect(team.find((m) => m.name === 'Otto')?.after).toEqual(['Ada']);
    expect(dependencyProblem(team)).toBeNull();
  });

  it("puts the lead's own researcher first and gives it the dossier as its job", () => {
    const team = withResearch('A rocket', [job('Ada', 'engineer'), job('Kim', 'researcher')]);
    expect(team).toHaveLength(2);
    expect(team.find((m) => m.name === 'Ada')?.after).toEqual(['Kim']);
    const kim = team.find((m) => m.name === 'Kim')!;
    expect(kim.deliverable).toContain(DOSSIER_PATH);
    expect(kim.check).toEqual({ type: 'research' });
  });

  it('leaves a researcher that reads the engineers’ result where it is', () => {
    // A researcher checking the finished design against the literature comes after it.
    const team = withResearch('A rocket', [
      job('Ada', 'engineer'),
      job('Kim', 'researcher', ['Ada']),
    ]);
    expect(team.find((m) => m.name === 'Kim')?.check.type).toBe('command');
    expect(team.find((m) => m.name === 'Kim')?.deliverable).not.toContain(DOSSIER_PATH);
    expect(team.find((m) => m.name === 'Ada')?.after).toEqual([]);
    expect(dependencyProblem(team)).toBeNull();
  });

  it('gives each researcher before the sketch its field, and the last one the dossier', () => {
    const team = withResearch(
      'A rocket',
      [job('Kim', 'researcher'), job('Zoë', 'researcher'), job('Max', 'researcher', ['Kim'])],
      { beforeSketch: true },
    );
    expect(team.map((m) => researchOf(m.deliverable))).toEqual([
      { path: 'research/kim.md', kind: 'field' },
      { path: 'research/zoe.md', kind: 'field' },
      { path: DOSSIER_PATH, kind: 'dossier' },
    ]);
    // It checks all of them, also the one the lead forgot to name.
    expect(team[2]?.after).toEqual(['Kim', 'Zoë']);
    expect(dependencyProblem(team)).toBeNull();
    // Without any order the last brings it together; alone, one does all of it.
    const [a, b] = withResearch('x', [job('Kim', 'researcher'), job('Max', 'researcher')], {
      beforeSketch: true,
    });
    expect([a?.after, b?.after]).toEqual([[], ['Kim']]);
    const [one] = withResearch('x', [job('Kim', 'researcher')], { beforeSketch: true });
    expect(researchOf(one?.deliverable ?? '')?.kind).toBe('dossier');
  });

  it('lets engineers look into their own part, and adds nobody once the dossier is there', () => {
    const long = { ...job('Ada', 'engineer'), deliverable: 'x'.repeat(500) };
    const team = withResearch('A rocket', [long, job('Rex', 'reviewer')], { state: 'done' });
    expect(team.map((m) => m.name)).toEqual(['Ada', 'Rex']);
    expect(team[0]?.after).toEqual([]);
    expect(TeamMember.parse(team[0]).deliverable.length).toBeLessThanOrEqual(500);
    expect(researchOf(team[0]!.deliverable)).toEqual({
      path: 'research/parts/ada.md',
      kind: 'part',
    });
    expect(researchOf(team[1]!.deliverable)).toBeNull();
    // Each is told its own, whole: a mission has no room for it.
    expect(researchTask(team[0]!.deliverable, false)).toContain('research/parts/ada.md');
    expect(researchTask(`Dossier (${DOSSIER_PATH})`, true)).toContain('## Sources');
    expect(researchTask(`Dossier (${DOSSIER_PATH})`, true)).toContain('contradicts');
    expect(researchTask(team[1]!.deliverable, false)).toBe('');
  });

  it('leaves a team that builds nothing as it is', () => {
    const team = [job('Kim', 'researcher'), job('Lea', 'analyst')];
    expect(withResearch('Market study', team)).toEqual(team);
  });

  it('names the added researcher so it is not a teammate already', () => {
    expect(researcherFor('x', ['Ines', 'Tove']).name).toBe('Juno');
    const all = ['Ines', 'Tove', 'Juno', 'Mara', 'Lior', 'Sena'];
    expect(researcherFor('x', all).name).toBe('Ines 2');
  });

  const propose = async (
    input: Record<string, unknown>,
    state: ResearchState = 'none',
    messages: unknown[] = [],
    sketch?: { version: number; status: string } | null,
    room: Partial<BotView>[] = [],
  ) => {
    const cards: { members?: TeamMember[]; brief?: unknown }[] = [];
    const deps = {
      team: { roster: async () => [] },
      store: {
        add: async (_c: string, m: { card: { members?: TeamMember[] } }) => void cards.push(m.card),
        messages: async () => messages,
        cards: async (_c: string, ...kinds: string[]) =>
          (messages as { card?: { kind: string } }[]).filter((m) =>
            kinds.includes(m.card?.kind ?? ''),
          ),
      },
      computers: {} as BotComputers,
      research: async () => state,
      ...(sketch === undefined ? {} : { sketch: async () => sketch }),
    } as unknown as TeamToolDeps;
    const out = await teamTool(
      deps,
      {
        chat: { id: 'chat-1', ownerId: null } as Chat,
        bot: { id: 'lead', name: 'Reality', isMain: true } as BotView,
        team: room as BotView[],
      },
      'propose_team',
      { goal: 'Build me a rocket', ...input },
    );
    return { out, cards };
  };

  it('hires researchers alone before the sketch, and nobody while they work', async () => {
    const mixed = await propose({
      before_sketch: true,
      members: [job('Kim', 'researcher'), job('Ada', 'engineer')],
      brief: BRIEF,
    });
    expect(mixed.out?.text).toContain('only researchers work');
    const kim = { before_sketch: true, members: [job('Kim', 'researcher')], brief: BRIEF };
    expect((await propose(kim)).cards).toHaveLength(1);
    expect((await propose(kim, 'open')).out?.text).toContain('still under way');
  });

  it('keeps the brief the person confirmed with the researchers for those who build', async () => {
    const build = { members: [job('Ada', 'engineer')] };
    const hired = (role: string) => [
      { card: { kind: 'team', status: 'hired', members: [job('Kim', role)], brief: BRIEF } },
    ];
    const { cards } = await propose(build, 'done', hired('researcher'));
    expect(cards[0]?.brief).toMatchObject(BRIEF);
    expect(cards[0]?.members).toHaveLength(1);
    // A team that built something before is another job, with a brief of its own.
    const other = await propose(build, 'done', hired('engineer'));
    expect(other.out?.text).toContain('First the project brief');
  });

  it('lets several build one thing only to an approved sketch', async () => {
    const two = { members: [job('Ada', 'engineer'), job('Ben', 'engineer')], brief: BRIEF };
    const one = { members: [job('Ada', 'engineer')], brief: BRIEF };
    const text = async (...a: Parameters<typeof propose>) => (await propose(...a)).out?.text;
    expect(await text(two, 'none', [], null)).toContain('First the research');
    expect(await text(two, 'done', [], null)).toContain('First write_sketch and propose_sketch');
    expect(await text(two, 'done', [], { version: 1, status: 'draft' })).toContain('is not');
    expect(await text(two, 'done', [], { version: 1, status: 'approved' })).toContain('Proposed');
    // One after the other is several as well; one alone, or the same one again, is not.
    const ben = { id: 'b', name: 'Ben', role: 'engineer' as const };
    expect(await text(one, 'done', [], null, [ben])).toContain('no sketch');
    expect(await text(one, 'done', [], null, [{ ...ben, name: 'ada' }])).toContain('Proposed');
    expect(await text(one, 'done', [], null)).toContain('Proposed');
    // Work that is never put together needs none, and the person reads why.
    expect(await text({ ...two, no_sketch: 'none' }, 'done', [], null)).toContain('no sketch');
    const apart = await propose({ ...two, no_sketch: 'Two separate scripts' }, 'done', [], null);
    expect(apart.cards[0]?.brief).toMatchObject({
      assumptions: ['No sketch: Two separate scripts'],
    });
  });

  it('puts the researcher on the card when the lead proposes engineers only', async () => {
    const { out, cards } = await propose({ members: [job('Ada', 'engineer')], brief: BRIEF });
    expect(out?.isError, out?.text).toBeFalsy();
    const members = cards[0]?.members ?? [];
    expect(members.map((m) => m.role)).toEqual(['researcher', 'engineer']);
    expect(members[1]?.after).toEqual([members[0]?.name]);
  });
});

const python = ['python3', 'python'].find(
  (p) =>
    spawnSync(p, ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)']).status ===
    0,
);
const bash = spawnSync('bash', ['-c', 'true']).status === 0;

const GOOD = `# Research dossier: small orbital launcher

## Reference designs
- Electron (Rocket Lab): 300 kg to LEO, liftoff 13 t, 2 stages, kerosene/LOX [1]
- Falcon 9 v1.2: 22.8 t to LEO expendable, liftoff 549 t [2]

## Requirements
- 500 kg to a 500 km orbit

## Key numbers
- Rutherford vacuum Isp: 343 s [1] [3]
- Merlin 1D sea-level Isp: 282 s [2] [4]
- Second-stage dry mass fraction: 0.08 [3] [4]
- Tank pressure kerosene: 2.5 bar [4], single source
- Al 2195 yield strength: 560 MPa [5], single source

## Risks
- Pogo oscillation on long burns [3]

## Safety and permits
- Propellant loading: remote fuelling, nobody within 300 m [3]
- Pressure tests: hydrostatic first, behind a barrier, 1.5 times flight pressure [4]
- Flight over people: launch range with a cleared hazard area [1]
Permits: a launch licence from the national space authority and airspace closure [1]
Stop if: no licensed range or no range safety officer

## Sources
1. https://www.rocketlabusa.com/assets/Uploads/Rocket-Lab-Launch-Payload-Users-Guide-6.5.pdf
2. https://www.spacex.com/media/falcon-users-guide-2021-09.pdf
3. Sutton, Rocket Propulsion Elements, 9th ed. https://www.wiley.com/en-us/Rocket+Propulsion+Elements-p-9781118753910
4. https://ntrs.nasa.gov/citations/19770009165
5. doi 10.1016/j.matdes.2014.01.071
`;

describe.skipIf(!python || !bash)('the dossier check', () => {
  const run = (dossier: string | null, kind: 'dossier' | 'part' | 'field' = 'dossier') => {
    const dir = mkdtempSync(join(tmpdir(), 'dossier-'));
    if (dossier !== null) {
      mkdirSync(join(dir, 'research'));
      writeFileSync(join(dir, DOSSIER_PATH), dossier);
    }
    const cmd = researchCheckCommand({ path: DOSSIER_PATH, kind }).replace(
      /^python3 /,
      `${python} `,
    );
    try {
      return { ok: true, out: execFileSync('bash', ['-c', cmd], { cwd: dir, encoding: 'utf8' }) };
    } catch (err) {
      const e = err as { stderr?: string; stdout?: string };
      return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
  };

  it('passes a dossier with real designs, cited numbers and linked sources', () => {
    const r = run(GOOD);
    expect(r.ok, r.out).toBe(true);
    expect(r.out).toContain('5 sources, 5 cited key numbers, 3 of them confirmed by two sources');
    expect(r.out).toContain('2 reference designs, 3 hazards, permits named');
  });

  it('counts a number as confirmed only by two sources of different origin', () => {
    const isp = 'Isp: 343 s [1] [3]';
    // One source, not marked as such.
    expect(run(GOOD.replace(isp, 'Isp: 343 s [1]')).out).toContain(
      '1 key numbers without a second source of another origin',
    );
    // The same one twice; a source that is not in the list; two pages of one site.
    expect(run(GOOD.replace(isp, 'Isp: 343 s [1] [1]')).ok).toBe(false);
    expect(run(GOOD.replace(isp, 'Isp: 343 s [1] [9]')).ok).toBe(false);
    const site = GOOD.replace(
      /^3\. .*$/m,
      '3. Rocket Lab https://rocketlabusa.com/launch/electron',
    );
    expect(run(site).out).toContain('Rutherford');
    // Marked as single it stands, as long as half of them are confirmed.
    const lazy = GOOD.replace(isp, 'Isp: 343 s [1], single source');
    expect(run(lazy).out).toContain('only 2 of 5 key numbers confirmed');
  });

  it('asks an engineer for its part, and a field’s researcher for one source each', () => {
    const notes = (second: string) => `## Key numbers
- Wall: 2 mm [1]${second}
- Weld factor: 0.85 [2]${second && ' [L3]'}
- Proof pressure: 1.5 times [L3.2]${second && ', single source'}

## Pitfalls
- Thin ends buckle

## Sources
[1] https://www.nist.gov/a
[2] https://www.tuv.co.uk/b
[L3] doi 10.1000/xyz
`;
    expect(run(notes(''), 'field').ok).toBe(true);
    expect(run(notes(''), 'part').out).toContain('3 key numbers without a second source');
    const r = run(notes(' [2]'), 'part');
    expect(r.ok, r.out).toBe(true);
    expect(r.out).toContain('2 of them confirmed');
    expect(run('', 'field').ok).toBe(false);
  });

  it('fails one that skips safety: no section, too few hazards, no permits or no stop rule', () => {
    const cut = (from: string, to: string) =>
      GOOD.slice(0, GOOD.indexOf(from)) + GOOD.slice(GOOD.indexOf(to));
    expect(run(cut('## Safety and permits', '## Sources')).out).toContain(
      'no section Safety and permits',
    );
    expect(run(GOOD.replace(/^- Flight over people.*$/m, '')).out).toContain(
      '2 hazards with what is done about them',
    );
    expect(run(GOOD.replace(/^Permits: .*$/m, '')).out).toContain('no Permits: line');
    expect(run(GOOD.replace(/^Permits: (.*) \[1\]$/m, 'Permits: $1')).out).toContain(
      'the Permits: line cites no source',
    );
    expect(run(GOOD.replace(/^Stop if: .*$/m, '')).out).toContain('no Stop if: line');
  });

  it('fails one that is missing, empty, or numbers without sources', () => {
    expect(run(null).out).toContain('no dossier');
    expect(run('').ok).toBe(false);
    const uncited = GOOD.replace(/ \[\d\]/g, '');
    const r = run(uncited);
    expect(r.ok).toBe(false);
    expect(r.out).toContain('0 key numbers with a citation');
    const thin = GOOD.replace(/^[345]\. .*$/gm, '');
    expect(run(thin).out).toContain('2 sources with a link or DOI');
  });
});
