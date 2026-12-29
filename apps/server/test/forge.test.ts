import { describe, expect, it } from 'vitest';
import { TeamMember, type BotView, type Expertise } from '@reality/schemas';
import {
  asExpertise,
  forgePrompt,
  relevant,
  type Experience,
  type ExpertForge,
  type ForgeInput,
} from '../src/team/forge.ts';
import { forgeTeam, realJob, type TeamToolDeps } from '../src/team/tools.ts';
import type { TeamService } from '../src/team/team.ts';

const profile = (field: string, pitfalls: string[] = []): Expertise => ({
  field,
  methods: ['m'],
  qualityBar: ['q'],
  pitfalls,
  sanityChecks: ['s'],
  tools: ['t'],
});

const job = {
  mission: 'Design the high-reflection mirror stack for the laser cavity.',
  deliverable: 'mirror.json with layer thicknesses',
  check: { type: 'command' as const, command: 'python3 check_mirror.py' },
  budgetMinutes: 30,
};

describe('the expert forge', () => {
  it('keeps a profile in the shape a bot stores: trimmed, no repeats, at most 8 points', () => {
    const e = asExpertise({
      field: '  thin-film   designer for 1064 nm laser mirrors ',
      methods: Array.from({ length: 12 }, (_, i) => `method ${i}`),
      qualityBar: ['a', 'a', ' a '],
      pitfalls: ['x'.repeat(400)],
      sanityChecks: [''],
      tools: ['OpenFilters'],
    });
    expect(e.field).toBe('thin-film designer for 1064 nm laser mirrors');
    expect(e.methods).toHaveLength(8);
    expect(e.qualityBar).toEqual(['a']);
    expect(e.pitfalls[0]).toHaveLength(300);
    expect(e.sanityChecks).toEqual([]);
  });

  it('learns from the earlier specialists whose job was like this one, not from all of them', () => {
    const past: Experience[] = [
      {
        field: 'PCB designer',
        deliverable: 'board.kicad_pcb',
        status: 'met',
        evidence: 'routed',
        expertise: profile('PCB designer'),
      },
      {
        field: 'thin-film mirror designer',
        deliverable: 'mirror stack for 1064 nm',
        status: 'failed',
        evidence: 'reflectance 0.9938 below 0.995',
        expertise: profile('thin-film mirror designer', ['too few pairs for the target']),
      },
    ];
    expect(relevant(`${job.mission} ${job.deliverable}`, past).map((p) => p.field)).toEqual([
      'thin-film mirror designer',
    ]);
    const input: ForgeInput = {
      goal: 'A 1064 nm laser',
      member: TeamMember.parse({ ...job, name: 'Ilse', role: 'engineer' }),
      lessons: ['thin_film: A goal was missed: Peak reflectance was to be ≥ 0.995'],
      experience: past,
    };
    const prompt = forgePrompt(input);
    // What went wrong before, in this person's own work, reaches the next specialist.
    expect(prompt).toContain('<earlier_failures>');
    expect(prompt).toContain('Peak reflectance was to be ≥ 0.995');
    expect(prompt).toContain('FAILED: mirror stack for 1064 nm (reflectance 0.9938 below 0.995)');
    expect(prompt).toContain('too few pairs for the target');
    expect(prompt).not.toContain('board.kicad_pcb');
    // The lab engines and their independent checks are offered as proof of the work.
    expect(prompt).toMatch(/- thin_film: .*checked by /);
  });

  it('makes every new specialist for its job, keeps a rehired one, and never loses a team to a model error', async () => {
    const seen: string[] = [];
    const forge: ExpertForge = {
      async forge(input) {
        seen.push(input.member.name);
        if (input.member.name === 'Bo') throw new Error('model down');
        return profile(`specialist for ${input.member.deliverable}`, input.lessons);
      },
    };
    const deps = {
      team: { experience: async () => [] } as unknown as TeamService,
      store: {} as TeamToolDeps['store'],
      computers: null,
      forge,
      lessons: async () => ['pcb_design: U? PROG needs a resistor to ground'],
    } satisfies TeamToolDeps;
    const sketch = profile('helper');
    const rehired = { id: 'b1', expertise: profile('power electronics engineer') } as BotView;
    const members = [
      TeamMember.parse({ ...job, name: 'Ilse', role: 'engineer' }),
      TeamMember.parse({ ...job, name: 'Bo', role: 'engineer', expertise: sketch }),
      TeamMember.parse({ ...job, name: 'Mira', role: 'engineer', reuseBotId: 'b1' }),
    ];
    const out = await forgeTeam(deps, null, 'A laser', members, [rehired]);
    expect(seen.sort()).toEqual(['Bo', 'Ilse']);
    expect(out[0]?.expertise).toMatchObject({
      field: 'specialist for mirror.json with layer thicknesses',
      pitfalls: ['pcb_design: U? PROG needs a resistor to ground'],
    });
    expect(out[1]?.expertise).toEqual(sketch);
    expect(out[2]?.expertise).toBeUndefined();
    // The lead already wrote down what it takes: no second call for the same.
    const full = {
      ...profile('mirror designer'),
      methods: ['m1', 'm2'],
      qualityBar: ['q1', 'q2'],
      pitfalls: ['p1', 'p2'],
    };
    const ready = TeamMember.parse({ ...job, name: 'Uwe', role: 'engineer', expertise: full });
    const [uwe] = await forgeTeam(deps, null, 'A laser', [ready], []);
    expect(seen).not.toContain('Uwe');
    expect(uwe?.expertise).toEqual(full);
    // Without a forge, the proposal goes through as the lead wrote it.
    expect(await forgeTeam({ ...deps, forge: null }, null, 'A laser', members, [])).toBe(members);
  });
});

describe('a seat in the team', () => {
  it('is for real work: a placeholder job is no job', () => {
    for (const t of ['Not needed', 'none', 'N/A', '-', 'tbd.', 'n/a'])
      expect(realJob(t), t).toBe(false);
    for (const t of ['Size the tanks', 'tanks.json', 'A checked board'])
      expect(realJob(t), t).toBe(true);
  });
});
