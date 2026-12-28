import { readFileSync } from 'node:fs';
import type { Heard, Input, Script, Stage, Step } from './stage.ts';
import { lab, library, PASS } from './stage.ts';

/** What every hired specialist does, whatever is built: written once for all the stages. */

export const read = (n: string) =>
  readFileSync(new URL(`./${n}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
export type Item = Input & { id: string };
export interface Sketch {
  title: string;
  description: string;
  limits: Input;
  slots: Item[];
  interfaces: Item[];
}
export const teamOf = (s: Sketch): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const x of s.slots) if (typeof x.builder === 'string') (out[x.builder] ??= []).push(x.id);
  return out;
};

export async function* handIn(summary: string, selfReview: string): Script {
  let h: Heard = yield [
    'submit_work',
    {
      summary,
      selfReview,
    },
  ];
  for (let i = 0; i < 6 && !/Contract met|Handed in/.test(h.last); i++) h = yield PASS;
  yield [
    'record_lesson',
    { lesson: 'Maße erst in Metern aufschreiben und dann umrechnen, das findet Tippfehler.' },
  ];
  yield 'Fertig und abgegeben.';
}

export const PLA = { E_MPa: 3500, nu: 0.36, density_kg_m3: 1240, yield_MPa: 50 };
export const face = (axis: string, at: string) => ({ axis, at });
export const load = (axis: string, at: string, force_N: number, direction: number[]) => ({
  on: face(axis, at),
  force_N,
  direction,
});
export const DOWN = [0, 0, -1];

/** What the crew builds and how it is loaded in the strength runs. */
export interface Kit {
  sketch: Sketch;
  /** The program that draws the parts (a file beside this one) and what its test run is told. */
  program: string;
  testArgs: (name: string) => Input;
  sources: [string, string][];
  facts: string;
  fem: Record<string, Input>;
  /** A part that comes out wrong at first, the way it happens, and is drawn again. */
  redo?: string;
  board?: { program: string; nets: Input[]; place: number[] };
  selfReview: string;
}

const cand = (id: string, name: string, via: string, fits: string, weak: string) => ({
  id,
  name,
  via,
  fits,
  weak,
});

export async function* builder(kit: Kit, name: string, stage: () => Stage): Script {
  yield PASS;
  let h: Heard;
  const slots = teamOf(kit.sketch)[name] ?? [];
  yield* library(kit.sources);
  yield ['finish_onboarding', { summary: 'Quellen gelesen, CadQuery steht bereit.' }];
  yield [
    'note',
    { kind: 'plan', text: 'Je Teil: zeichnen, Volumen prüfen, Festigkeit rechnen, einsetzen.' },
  ];
  const tool = `draw_${name.toLowerCase()}`;
  const parts = slots.filter((s) => s !== 'board');
  const proven = parts.filter((id) => kit.sketch.slots.find((s) => s.id === id)?.proofs);
  const needs: Input[] = [
    {
      need: 'Die Teile in 3D zeichnen, jedes als eigene STEP-Datei',
      candidates: [
        cand(
          tool,
          'CadQuery, eigenes Programm',
          'computer',
          'Jedes Maß steht im Programm und lässt sich ändern.',
          'Muss selbst geschrieben und gemessen werden.',
        ),
        cand(
          'openscad',
          'OpenSCAD',
          'computer',
          'Einfach und im Modellbau verbreitet.',
          'Schreibt keine STEP-Dateien.',
        ),
      ],
      chosen: tool,
      why: 'Die Abgabe braucht STEP, und die Maße kommen aus der Skizze.',
    },
  ];
  if (proven.length)
    needs.push({
      need: 'Die Festigkeit der fertigen Teile nachrechnen',
      candidates: [
        cand(
          'structural_fem',
          'CalculiX über Reality',
          'lab',
          'Rechnet genau die abgegebene Form auf zwei Netzen.',
          'Kein Beulen, das muss von Hand dazu.',
        ),
        cand(
          'elmer',
          'Elmer',
          'instrument',
          'Freier Löser mit vielen Modellen.',
          'Müsste erst geholt und geprüft werden.',
        ),
      ],
      chosen: 'structural_fem',
      why: 'Kleine feste Teile unter kleiner Last, dafür reicht lineare Statik.',
    });
  const light = 'draw_light';
  if (slots.includes('board'))
    needs.push({
      need: 'Die kleine Platine zeichnen und verdrahten',
      candidates: [
        cand(
          light,
          'KiCad über Python',
          'computer',
          'Drei Teile genau dort, wo sie passen.',
          'Die Leiterbahnen lege ich selbst.',
        ),
        cand(
          'tscircuit',
          'tscircuit',
          'computer',
          'Beschreibt Schaltungen kurz als Code.',
          'Für drei Bauteile ein ganzes neues Programm.',
        ),
      ],
      chosen: light,
      why: 'Drei Bauteile sind schnell gesetzt und danach streng nachgemessen.',
    });
  yield ['choose_tools', { needs }];
  yield ['computer_write', { path: '~/tools/parts.py', content: read(kit.program) }];
  yield [
    'register_tool',
    {
      name: tool,
      description: 'Draws the parts of this job in CadQuery and writes one STEP file each.',
      input_schema: {
        type: 'object',
        properties: { parts: { type: 'array', items: { type: 'string' } } },
      },
      command: 'python3 ~/tools/parts.py',
      test_args: { parts, ...kit.testArgs(name) },
    },
  ];
  h = yield ['read_sketch', { slots }];
  yield [
    'computer_write',
    {
      path: `${h.folder}/research/parts/${name.toLowerCase()}.md`,
      content: `# ${name}\n${kit.facts}`,
    },
  ];
  // All strength runs at once, as a team with little time would.
  const runs = new Map<string, string>();
  const strength = (id: string): Input => ({
    engine: 'structural_fem',
    params: {
      shape: 'part',
      path: `~/workspace/parts/${id}.step`,
      material: PLA,
      required_safety_factor: 2,
      ...kit.fem[id],
    },
    question: `Hält ${id}?`,
  });
  for (const id of proven) runs.set(id, yield* started(strength(id)));
  for (const id of parts) {
    let task = runs.get(id);
    if (task) yield* settled(stage, task);
    const hand = (): Step => [
      'submit_part',
      {
        slot: id,
        file: `~/workspace/parts/${id}.step`,
        proofs: task ? [{ id: 'strong', task }] : [],
      },
    ];
    h = yield hand();
    // The answer still moved with the mesh: once more on a finer one, as the refusal says.
    if (task && h.last.startsWith('Not built in') && h.last.includes('smaller mesh_mm')) {
      const run = strength(id);
      task = yield* started({ ...run, params: { ...(run.params as Input), mesh_mm: 1 } });
      yield* settled(stage, task);
      h = yield hand();
    }
    if (h.last.startsWith('Not built in') && id === kit.redo) {
      const fixed = JSON.stringify({ parts: [id] });
      yield [
        'computer_run',
        {
          command: `TOOL_ARGS='${fixed}' python3 ~/tools/parts.py`,
          purpose: 'Zeichnet das Teil neu',
        },
      ];
      if (task) {
        // A new shape is proven anew: the old run was made on another one.
        task = yield* started(strength(id));
        yield* settled(stage, task);
      }
      yield hand();
    }
  }
  if (kit.board && slots.includes('board')) {
    yield ['computer_write', { path: '~/tools/board.py', content: read(kit.board.program) }];
    yield [
      'register_tool',
      {
        name: light,
        description: 'Lays out the small light board through KiCad and writes the board file.',
        input_schema: { type: 'object', properties: { out: { type: 'string' } } },
        command: 'python3 ~/tools/board.py',
        test_args: { out: '~/workspace/light.kicad_pcb' },
      },
    ];
    const { id } = yield* lab(stage, 'recheck_board', {
      path: '~/workspace/light.kicad_pcb',
      nets: kit.board.nets,
    });
    const proofs = ['rules', 'wired'].map((p) => ({ id: p, task: id }));
    h = yield ['submit_part', { slot: 'board', task: id, proofs }];
    if (h.last.startsWith('Not built in'))
      yield ['submit_part', { slot: 'board', task: id, place: { at: kit.board.place }, proofs }];
  }
  yield* handIn(`Alle Teile sitzen: ${slots.join(', ')}.`, kit.selfReview);
}

async function* started(input: Input): AsyncGenerator<Step, string, Heard> {
  const h = yield ['run_simulation', input];
  return /task ([0-9a-f-]{36})/.exec(h.last)?.[1] ?? '';
}
async function* settled(stage: () => Stage, id: string): AsyncGenerator<Step, void, Heard> {
  for (;;) {
    const t = await stage().rt.tasks.get(id);
    if (!t || ['completed', 'failed', 'cancelled'].includes(t.status)) return;
    yield PASS;
  }
}
