import { describe, expect, it } from 'vitest';
import type { LabBench, LabCard, LabExample } from '@reality/schemas';
import { fileSize, labGroups, orderedFiles } from './LabPage.tsx';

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

  it('is one list by subject: own work first, newest on top, the examples with it', () => {
    const groups = labGroups(
      [board('old', '2026-11-01T00:00:00Z', false), board('new', '2026-12-02T00:00:00Z', true)],
      examples,
    );
    expect(groups.map((g) => g.name)).toEqual(['Circuits and boards', 'Rockets and engines']);
    expect(groups[0]?.own.map((i) => i.title)).toEqual(['Board new', 'Board old']);
    expect(groups[0]?.examples.map((i) => i.title)).toEqual(['Module']);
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
    const found = labGroups([board('x', '2026-12-01T00:00:00Z', true)], examples, 'lr-1');
    expect(found.map((g) => g.name)).toEqual(['Rockets and engines']);
  });
});
