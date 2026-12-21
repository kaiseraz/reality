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
  dossierCheckCommand,
  researcherFor,
  withResearch,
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
    expect(r.mission).toContain(DOSSIER_PATH);
    expect(r.check).toEqual({ type: 'command', command: dossierCheckCommand() });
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
    expect(kim.check).toEqual({ type: 'command', command: dossierCheckCommand() });
  });

  it('leaves a researcher that reads the engineers’ result where it is', () => {
    // A researcher checking the finished design against the literature comes after it.
    const team = withResearch('A rocket', [
      job('Ada', 'engineer'),
      job('Kim', 'researcher', ['Ada']),
    ]);
    expect(team.find((m) => m.name === 'Kim')?.check.type).toBe('command');
    expect(team.find((m) => m.name === 'Kim')?.mission).not.toContain(DOSSIER_PATH);
    expect(team.find((m) => m.name === 'Ada')?.after).toEqual([]);
    expect(dependencyProblem(team)).toBeNull();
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

  it('puts the researcher on the card when the lead proposes engineers only', async () => {
    const cards: { members?: TeamMember[] }[] = [];
    const deps = {
      team: { roster: async () => [] },
      store: {
        add: async (_c: string, m: { card: { members?: TeamMember[] } }) => void cards.push(m.card),
        messages: async () => [],
      },
      computers: {} as BotComputers,
    } as unknown as TeamToolDeps;
    const out = await teamTool(
      deps,
      {
        chat: { id: 'chat-1', ownerId: null } as Chat,
        bot: { id: 'lead', name: 'Reality', isMain: true } as BotView,
        team: [],
      },
      'propose_team',
      { goal: 'Build me a rocket', members: [job('Ada', 'engineer')], brief: BRIEF },
    );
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
- Rutherford vacuum Isp: 343 s [1]
- Merlin 1D sea-level Isp: 282 s [2]
- Second-stage dry mass fraction: 0.08 [3]
- Tank pressure kerosene: 2.5 bar [4]
- Al 2195 yield strength: 560 MPa [5]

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
  const run = (dossier: string | null) => {
    const dir = mkdtempSync(join(tmpdir(), 'dossier-'));
    if (dossier !== null) {
      mkdirSync(join(dir, 'research'));
      writeFileSync(join(dir, DOSSIER_PATH), dossier);
    }
    const cmd = dossierCheckCommand().replace(/^python3 /, `${python} `);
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
    expect(r.out).toContain(
      '5 sources, 5 cited key numbers, 2 reference designs, 3 hazards, permits named',
    );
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
    const uncited = GOOD.replace(/ \[\d\]$/gm, '');
    const r = run(uncited);
    expect(r.ok).toBe(false);
    expect(r.out).toContain('0 key numbers with a citation');
    const thin = GOOD.replace(/^[345]\. .*$/gm, '');
    expect(run(thin).out).toContain('2 sources with a link or DOI');
  });
});
