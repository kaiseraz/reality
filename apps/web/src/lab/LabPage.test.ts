import { describe, expect, it } from 'vitest';
import type { LabBench, LabCard, LabExample, LabExperiment, LabPrograms } from '@reality/schemas';
import { fileSize, labGroups, orderedFiles, runVerdict, runSubject } from './LabPage.tsx';
import { plain, standing } from './Programs.tsx';

describe('lab downloads', () => {
  it('puts the build plan first, then the model, then the rest by name', () => {
    const f = (name: string) => ({ id: name, name, mediaType: '', sizeBytes: 1 });
    const names = orderedFiles(
      ['cover.png', 'rocket_bom.csv', 'model.glb', 'model.step', 'buildplan.pdf'].map(f),
    ).map((x) => x.name);
    expect(names).toEqual([
      'buildplan.pdf',
      'model.step',
      'model.glb',
      'rocket_bom.csv',
      'cover.png',
    ]);
  });
  it('says sizes the way people read them', () => {
    expect(fileSize(512)).toBe('512 B');
    expect(fileSize(820 * 1024)).toBe('820 KB');
    expect(fileSize(3.4 * 1024 * 1024)).toBe('3.4 MB');
  });
});

describe('the lab list', () => {
  const board = (taskId: string, createdAt: string, verified: boolean | null): LabBench => ({
    taskId,
    botId: null,
    botName: 'Hanna',
    title: 'Printed circuit board',
    status: 'completed',
    createdAt,
    chatId: 'c',
    chatTitle: `Board ${taskId}`,
    files: [],
    card: { kind: 'lab', engine: 'pcb_design', domain: 'electronics', verified } as LabCard,
  });
  const example = (id: string, kind: string): LabExample => ({
    id,
    kind,
    title: id,
    description: '',
    note: '',
    checks: 3,
    files: [],
  });
  const examples = [
    example('LR-1', 'Rockets and engines'),
    example('Module', 'Circuits and boards'),
  ];

  it('names a run after the part it was about', () => {
    const run = (path: string) => ({ params: { path } }) as unknown as LabCard;
    expect(runSubject(run('~/workspace/parts/fairing_a.step'))).toBe('fairing a');
    expect(runSubject({ params: {} } as LabCard)).toBe('');
    const [group] = labGroups(
      [
        {
          ...board('x', '2026-12-02T00:00:00Z', true),
          title: 'Structural FEM',
          card: {
            ...run('~/parts/leg.step'),
            engine: 'structural_fem',
            domain: 'mechanics',
          } as LabCard,
        },
      ],
      [],
    );
    expect(group?.own[0]?.title).toBe('leg');
    expect(group?.own[0]?.detail).toContain('Structural FEM · Board x');
  });

  it('is one list by subject: own work first, newest on top, the examples with it', () => {
    const groups = labGroups(
      [board('old', '2026-11-01T00:00:00Z', false), board('new', '2026-12-02T00:00:00Z', true)],
      examples,
    );
    expect(groups.map((g) => g.name)).toEqual(['Circuits and boards', 'Rockets and engines']);
    expect(groups[0]?.own.map((i) => i.title)).toEqual(['Board new', 'Board old']);
    expect(groups[0]?.examples.map((i) => i.title)).toEqual(['Module']);
  });
  it('calls a board from another program by its own name, not by its chat', () => {
    const b = board('x', '2026-12-25T00:00:00Z', true);
    const own = labGroups(
      [
        {
          ...b,
          title: 'Board light.kicad_pcb',
          card: { ...b.card, engine: 'board_file' } as LabCard,
        },
      ],
      [],
    )[0]?.own;
    expect(own?.map((i) => i.title)).toEqual(['Board light.kicad_pcb']);
  });
  it('says what a check said, not that the work stopped', () => {
    const own = labGroups(
      [
        board('c', '2026-12-03T00:00:00Z', true),
        board('b', '2026-12-02T00:00:00Z', false),
        board('a', '2026-12-01T00:00:00Z', null),
      ],
      [],
    )[0]?.own;
    expect(own?.map((i) => i.stateLabel)).toEqual([
      'verified independently',
      'check failed',
      'not checked',
    ]);
  });
  it('leads with a sketch that waits for the person', () => {
    const groups = labGroups([board('old', '2026-11-01T00:00:00Z', true)], examples, [], '', [
      {
        chatId: 'c1',
        chatTitle: 'Rocket',
        version: 3,
        status: 'waiting',
        title: 'Liquid rocket',
        slots: 46,
        interfaces: 57,
        massG: 35090,
        sizeMm: [410, 410, 3380],
        passed: 156,
        failed: 0,
        real: 2,
        toBuild: 40,
        why: '',
        updatedAt: '2026-12-25T00:00:00Z',
      },
    ]);
    expect(groups[0]?.name).toBe('Sketches');
    expect(groups[0]?.own[0]).toMatchObject({
      title: 'Liquid rocket',
      stateLabel: 'version 3 · waits for your yes',
      src: '/api/chats/c1/sketch/latest/',
    });
    expect(groups[0]?.own[0]?.detail).toContain('46 slots · 57 interfaces · at most 35.1 kg');
    expect(groups[0]?.own[0]?.detail).toContain('2 of 40 parts real');
  });
  it('puts an experiment with the experiments: a bench whose title is a question', () => {
    const bench = (title: string): LabBench => ({
      taskId: title,
      botId: null,
      botName: 'Hanna',
      title,
      status: 'completed',
      createdAt: '2026-12-20T00:00:00Z',
      chatId: 'c',
      chatTitle: title,
      files: [],
    });
    const groups = labGroups(
      [bench('Which of these metals packs its atoms closest?'), bench('Bearing block')],
      [example('Metals', 'Experiments')],
    );
    const names = (name: string) =>
      groups.find((g) => g.name === name)?.own.map((i) => i.title) ?? [];
    expect(names('Experiments')).toEqual(['Which of these metals packs its atoms closest?']);
    expect(names('Parts and assemblies')).toEqual(['Bearing block']);
    expect(groups.find((g) => g.name === 'Experiments')?.examples.map((i) => i.title)).toEqual([
      'Metals',
    ]);
  });
  it('finds across both, and drops subjects with nothing in them', () => {
    const found = labGroups([board('x', '2026-12-01T00:00:00Z', true)], examples, [], 'lr-1');
    expect(found.map((g) => g.name)).toEqual(['Rockets and engines']);
  });
});

describe('an experiment of your own', () => {
  const run = (summary: LabExperiment['summary']): LabExperiment => ({
    id: '7f1d6a4e-0d8f-4f3a-9a5a-6a1f0c2b3d4e',
    title: 'Which alloy resists compression best?',
    question: 'Which alloy resists compression best?',
    recipe: 'table',
    createdAt: '2026-12-23T10:00:00Z',
    files: ['scene.json', 'checks.json'],
    summary,
  });

  it('says what the bench concluded, and never more', () => {
    expect(
      runVerdict(run({ leader: 'B', clear_lead: true, checks_passed: 6, checks_failed: 0 })),
    ).toBe('B leads · 6 checks passed');
    expect(runVerdict(run({ leader: 'B', clear_lead: false, checks_passed: 6 }))).toBe(
      'B leads, but inside the error ranges · 6 checks passed',
    );
    expect(runVerdict(run({ leader: 'B', candidates: ['B'], checks_passed: 6 }))).toBe(
      'B: candidate · 6 checks passed',
    );
    expect(
      runVerdict(run({ leader: 'B', disagreements: ['A'], checks_passed: 5, checks_failed: 1 })),
    ).toBe('A disagrees with what is known · 5 checks passed, 1 failed');
  });

  it('lists under Experiments, before the examples, with its own files to take away', () => {
    const groups = labGroups([], [], [run({ leader: 'B', checks_passed: 6 })]);
    const own = groups.find((g) => g.name === 'Experiments')?.own ?? [];
    expect(own.map((i) => i.title)).toEqual(['Which alloy resists compression best?']);
    expect(own[0]?.src).toBe('/api/lab/experiments/7f1d6a4e-0d8f-4f3a-9a5a-6a1f0c2b3d4e/');
    expect(own[0]?.run?.recipe).toBe('table');
  });
});

describe('the other programs on the bench', () => {
  const offer: LabPrograms['offers'][number] = {
    id: 'elmer',
    name: 'Elmer',
    quantity: 'tip_deflection_mm',
    basis: 'linear elasticity',
    fittedTo: '',
    source: 'shelf',
    status: 'passed',
    note: '',
    runs: 1,
    cases: [1, 2, 3].map((n) => ({
      name: `case ${n}`,
      source: 'theory',
      expected: n,
      got: n,
      off_pct: 0,
      tolerance_pct: 2,
      ok: true,
    })),
  };

  it('says what a program’s word is worth, and that a fit is worth nothing', () => {
    expect(standing(offer)).toBe('3 of 3 known answers');
    expect(standing({ ...offer, fittedTo: 'measured lengths' })).toContain('counts for nothing');
    expect(standing({ ...offer, status: 'failed' })).toContain('did not pass');
    expect(plain('tip_deflection_mm')).toBe('tip deflection');
    expect(plain('lattice_constant_A')).toBe('lattice constant');
  });
});
