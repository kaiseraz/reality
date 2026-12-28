import type { Heard, Input, Person, Script, Stage } from './stage.ts';
import { lab, library, PASS } from './stage.ts';
import { DOWN, handIn, load, PLA, read } from './crew.ts';

/**
 * The smallest real job: one part that has to hold a load. One engineer, no sketch; the strength
 * is computed on the very file that is handed over, and how far the arm bends is an experiment two
 * programs answer. What the bot sends is as loose as a model writes it (names with hyphens,
 * numbers where text is asked for, null for "not given").
 */
const W = 'https://en.wikipedia.org/wiki/';

export const person: Person = {
  asks: 'Baue mir eine Wandhalterung für ein kleines Regal. Sie soll 2 kg tragen und kommt aus meinem 3D-Drucker.',
  answer: (_q, options) => options[0] ?? 'Entscheide du.',
  sketch: () => '',
};

export async function* lead(): Script {
  yield PASS; // primed
  let h: Heard = yield [
    'ask_user',
    { question: 'Wie tief ist das Regalbrett?', options: ['12 cm', '20 cm', '30 cm'] },
  ];
  while (!h.room.includes('Answer to')) h = yield PASS;
  yield [
    'propose_team',
    {
      goal: 'Eine gedruckte Wandhalterung, die 2 kg an einem 12 cm tiefen Brett trägt',
      no_sketch: null,
      members: [
        {
          name: 'Timo',
          role: 'engineer',
          mission:
            'Die Halterung entwerfen, in 3D zeichnen und nachrechnen: 2 kg vorn am Arm, Sicherheit mindestens 2, zwei Schrauben M5.',
          deliverable: 'halterung.step mit Festigkeitsnachweis',
          check: { type: 'task' },
          budgetMinutes: 120,
          domains: ['wikipedia.org'],
          setup: null,
        },
      ],
      brief: {
        purpose: 'Ein kleines Regal an der Wand halten',
        done: [{ field: 'safety_factor', min: 2, note: 'hält 2 kg doppelt sicher' }],
        limits: ['aus dem 3D-Drucker', 'zwei Schrauben M5'],
      },
    },
  ];
  h = yield PASS;
  while (!/Timo[^\n]*(Fertig und abgegeben|is met)/.test(h.room)) h = yield PASS;
  yield 'Die Halterung ist fertig: sie trägt die 2 kg mit mehr als doppelter Sicherheit. Die Datei liegt im Chat.';
}

/** Reality adds a researcher to a team that builds: the lead did not have to think of it. */
export async function* ines(): Script {
  yield PASS;
  yield* library([
    ['Cantilever', `${W}Cantilever`],
    ['Polylactic acid', `${W}Polylactic_acid`],
    ['Factor of safety', `${W}Factor_of_safety`],
  ]);
  yield ['finish_onboarding', { summary: 'Quellen gelesen.' }];
  yield ['note', { kind: 'plan', text: '1. Lesen. 2. Zahlen mit Quelle. 3. Dossier.' }];
  const h = yield ['search_web', { query: 'printed shelf bracket PLA load test kg' }];
  yield [
    'computer_write',
    {
      path: `${h.folder}/research/dossier.md`,
      content: `# Dossier: printed shelf bracket
## Reference designs
- plain L bracket with a rib: 100 mm arm, about 40 g of PLA [1] [2]
- steel L bracket from the hardware shop: 125 mm arm, 2 mm sheet [1]
## Requirements
- 2 kg at the end of a 120 mm arm, two M5 screws, printed in one piece
## Key numbers
- density of PLA: 1.24 g/cm³ [2] [5]
- tensile strength of PLA: 50 MPa [2] [5]
- stiffness of PLA: 3500 MPa [2] [5]
- standard gravity: 9.81 m/s² [3] [4]
- usual factor of safety in buildings: 2 [4], single source
- glass transition of PLA: 60 °C [2] [5]
## Risks
- PLA creeps under a steady load: keep the stress low
## Safety and permits
- falling shelf: test it with twice the load before use
- drilling into the wall: look for cables and pipes first
- hot nozzle: keep hands away while printing
Permits: none for a shelf in a private home [4]
Stop if: the arm sags or a white line shows at the rib
## Sources
[1] Cantilever, ${W}Cantilever
[2] Polylactic acid, ${W}Polylactic_acid
[3] NIST, https://www.nist.gov/pml/special-publication-330
[4] Factor of safety, ${W}Factor_of_safety
[5] MatWeb, https://www.matweb.com/reference/polylactic.aspx
`,
    },
  ];
  yield* handIn(
    'Dossier geschrieben.',
    'Dichte, Festigkeit und Steifigkeit stehen je in zwei Quellen. Schwach: der Sicherheitsfaktor hat nur eine, ich nehme deshalb den höheren Wert 2.',
  );
}

const cand = (id: string, name: string, via: string, fits: string, weak: string): Input => ({
  id,
  name,
  via,
  fits,
  weak,
});

export async function* timo(stage: () => Stage): Script {
  yield PASS;
  yield* library([
    ['Cantilever', `${W}Cantilever`],
    ['Deflection', `${W}Deflection_(engineering)`],
    ['Fused filament fabrication', `${W}Fused_filament_fabrication`],
  ]);
  yield ['finish_onboarding', { summary: 'Quellen gelesen, CadQuery steht bereit.' }];
  yield [
    'note',
    { kind: 'plan', text: '1. Zeichnen. 2. Festigkeit. 3. Durchbiegung. 4. Abgeben.' },
  ];
  let h = yield ['list_instruments', {}];
  yield [
    'computer_write',
    {
      path: `${h.folder}/research/parts/timo.md`,
      content: `# Timo
## Key numbers
- PLA density: 1.24 g/cm³ [1] [2]
- PLA tensile strength: 50 MPa [1] [2]
- usual layer height of a printer: 0.2 mm [3] [4]
## Pitfalls
- layers split when the arm is printed upright: print it on its side [3]
## Sources
[1] Polylactic acid, ${W}Polylactic_acid
[2] MatWeb, https://www.matweb.com/reference/polylactic.aspx
[3] Fused filament fabrication, ${W}Fused_filament_fabrication
[4] Prusa knowledge base, https://help.prusa3d.com/article/layers-and-perimeters_1748
`,
    },
  ];
  yield [
    'choose_tools',
    {
      needs: [
        {
          need: 'Die Halterung in 3D zeichnen',
          candidates: [
            cand(
              'draw_bracket',
              'CadQuery, eigenes Programm',
              'computer',
              'Jedes Maß steht im Programm und lässt sich ändern.',
              'Muss selbst geschrieben werden.',
            ),
            cand(
              'openscad',
              'OpenSCAD',
              'computer',
              'Im Modellbau weit verbreitet und einfach.',
              'Schreibt keine STEP-Dateien, nur Netze.',
            ),
          ],
          chosen: 'draw_bracket',
          why: 'Die Abgabe ist eine STEP-Datei mit änderbaren Maßen.',
        },
        {
          need: 'Die Festigkeit der ganzen Halterung',
          candidates: [
            cand(
              'structural_fem',
              'CalculiX über Reality',
              'lab',
              'Rechnet genau die abgegebene Form auf zwei Netzen.',
              'Kein Kriechen, das bleibt als Risiko.',
            ),
            cand(
              'Code-Aster',
              'Code_Aster',
              'instrument',
              'Sehr viele Modelle, auch Kriechen über die Zeit.',
              'Groß und für eine kleine Halterung zu viel.',
            ),
          ],
          // By the name people use, not by the id.
          chosen: 'CalculiX über Reality',
          why: 'Lineare Statik reicht bei so kleiner Last, und die Form ist die abgegebene.',
        },
      ],
    },
  ];
  yield ['computer_write', { path: '~/tools/bracket.py', content: read('bracket.py') }];
  yield [
    'register_tool',
    {
      name: 'draw_bracket',
      description: 'Draws the bracket in CadQuery and writes one STEP file.',
      input_schema: { type: 'object', properties: { arm_mm: { type: 'number' } } },
      command: 'python3 ~/tools/bracket.py',
      test_args: { arm_mm: 8 },
    },
  ];
  // How far the arm alone bends, for three thicknesses: the quantity has its exam already.
  h = yield [
    'plan_experiment',
    {
      question: 'Welche Armdicke biegt sich unter 2 kg am wenigsten durch?',
      draft: {
        same_as: 'tip_deflection_mm',
        title: 'Wie weit der Arm nachgibt',
        about: 'Der Arm ohne Rippe, fest an der Wand, 2 kg vorn.',
        measures: 'Durchbiegung vorn',
        best: 'min',
        hypothesis: 'Der dickste Arm gibt am wenigsten nach',
        variant_label: 'Arm',
        inputs: [
          { key: 'length_mm', unit: 'mm' },
          { key: 'width_mm', unit: 'mm' },
          { key: 'height_mm', unit: 'mm' },
          { key: 'force_N', unit: 'N' },
          { key: 'E_MPa', unit: 'MPa' },
          { key: 'nu', unit: null },
        ],
        variants: [6, 8, 10].map((t) => ({
          name: `${t} mm`,
          values: {
            length_mm: 120,
            width_mm: 40,
            height_mm: t,
            force_N: 19.62,
            E_MPa: 3500,
            nu: 0.36,
          },
        })),
      },
    },
  ];
  const planned = /q-[0-9a-f-]{36}/.exec(h.last)?.[0] ?? '';
  yield ['run_experiment', { experiment: planned, variants: null }];
  const { id } = yield* lab(stage, 'run_simulation', {
    engine: 'structural_fem',
    params: {
      shape: 'part',
      path: '~/workspace/halterung.step',
      from_task: null,
      material: PLA,
      required_safety_factor: 2,
      fixed: [{ hole_radius_mm: 2.5 }],
      loads: [load('x', 'max', 19.62, DOWN)],
    },
    question: 'Hält die Halterung 2 kg vorn am Arm?',
  });
  yield [
    'computer_run',
    {
      command: `cp ~/workspace/halterung.step ${h.folder}/`,
      purpose: 'Legt die Datei zum Projekt',
    },
  ];
  yield ['share_file', { path: `${h.folder}/halterung.step`, note: 'Die Halterung' }];
  yield* handIn(
    `Halterung gezeichnet und nachgerechnet (Lauf ${id.slice(0, 8)}).`,
    'Last 19,6 N vorn am 120 mm langen Arm, auf der abgegebenen Datei gerechnet, zwei Netze stimmen überein. Schwach: Kriechen von PLA ist nicht gerechnet, darum die hohe Sicherheit.',
  );
}
