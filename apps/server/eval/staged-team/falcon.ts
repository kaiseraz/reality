import type { Input, Person, Script, Heard } from './stage.ts';
import { library, PASS } from './stage.ts';
import type { Kit, Sketch } from './crew.ts';
import { DOWN, face, handIn, load, read, teamOf } from './crew.ts';

const SKETCH = JSON.parse(read('falcon.json')) as Sketch;
// Nothing was looked up for this scene, so none of its parts may claim to be a product.
for (const s of SKETCH.slots) (s as Input).bought ??= false;
const REVIEW =
  'Jede Zahl steht mit Quelle da und passt zum Maßstab: 70 m durch 72 sind 972 mm. Durchmesser 3,7 m durch 72 sind 51 mm. Die Maße sind in Metern aus der Quelle und in Millimetern umgerechnet. Schwach ist nur, was eine einzige Quelle hat, das steht dabei.';
const W = 'https://en.wikipedia.org/wiki/';
const DOMAINS = ['wikipedia.org', 'spaceflight101.com', 'spacex.com', 'wevolver.com'];
const field = (f: string): Input => ({
  field: f,
  methods: ['measured drawings', 'scale conversion 1:72', 'mass budget'],
  qualityBar: ['every dimension comes from a source or a calculation'],
  pitfalls: ['mixing metres and millimetres'],
  sanityChecks: ['the whole is 972 mm tall at 1:72'],
  tools: ['CadQuery', 'FreeCAD'],
});

export const person: Person = {
  asks: 'Bau mir die Falcon 9 von SpaceX nach, als Modell für den Schreibtisch.',
  answer: (_q, options) => options[0] ?? 'Entscheide du.',
  sketch: (_v, seen) => (seen === 0 ? 'Der Ständer soll etwas breiter sein, 130 mm.' : ''),
};

const researcher = (name: string, mission: string, after: string[] = []): Input => ({
  name,
  role: 'researcher',
  mission,
  deliverable: `Notizen: ${mission}`,
  check: { type: 'file', path: 'research/dossier.md', contains: '## Sources' },
  budgetMinutes: 60,
  domains: DOMAINS,
  after,
});
const engineer = (name: string, slots: string[], what: string): Input => ({
  name,
  role: 'engineer',
  mission: `${what} Deine Plätze in der Skizze: ${slots.join(', ')}.`,
  deliverable: `Fertige Teile: ${slots.join(', ')}`,
  check: { type: 'part' },
  budgetMinutes: 240,
  domains: DOMAINS,
  expertise: field(`model maker (${what})`),
});
const TEAM = teamOf(SKETCH);

export async function* lead(): Script {
  yield PASS; // primed
  let h: Heard;
  yield [
    'ask_user',
    {
      question:
        'Wie groß soll sie werden? Größer zeigt mehr Einzelheiten, braucht aber mehr Druckzeit.',
      options: ['1:72, knapp ein Meter hoch', '1:144, ein halber Meter', '1:200, 35 cm'],
    },
  ];
  h = yield [
    'ask_user',
    { question: 'Sollen die Triebwerke leuchten?', options: ['Ja, mit Licht', 'Nein, ohne Strom'] },
  ];
  while ((h.room.match(/Answer to/g) ?? []).length < 2) h = yield PASS;
  yield ['team_status', {}];
  yield [
    'propose_team',
    {
      goal: 'Falcon 9 im Maßstab 1:72 als Standmodell mit leuchtenden Triebwerken',
      before_sketch: true,
      members: [
        researcher('Ines', 'Maße der Falcon 9 Block 5: Höhe, Durchmesser, Stufen, Verkleidung.'),
        researcher('Tove', 'Triebwerke, Landebeine, Gitterflossen: Zahl, Lage, Größe.'),
        researcher('Juno', 'Zahlen in zweiten Quellen prüfen und das Dossier schreiben.', [
          'Ines',
          'Tove',
        ]),
      ],
      brief: {
        purpose: 'Ein genaues Modell der Falcon 9 für den Schreibtisch, mit Licht',
        done: [
          { field: 'safety_factor', min: 2, note: 'kein Teil bricht beim Anfassen' },
          { field: 'drc_violations', max: 0, note: 'die Lichtplatine ist fehlerfrei' },
        ],
        limits: ['aus dem 3D-Drucker', 'unter 1 kg'],
        assumptions: ['PLA', 'Batterie außerhalb des Modells'],
      },
    },
  ];
  h = yield PASS;
  while (
    !/dossier\.md[\s\S]*met|Contract met|research is there|is met/i.test(h.room) ||
    !h.room.includes('Juno')
  )
    h = yield PASS;
  yield ['computer_read', { path: `${h.folder}/research/dossier.md` }];
  // Drawn wrong at first, the way it happens: the nozzles overlap.
  const first = structuredClone(SKETCH);
  for (const s of first.slots) if (s.id.startsWith('merlin')) (s.shape as Input).d_exit = 12.8;
  yield ['write_sketch', { ...first, why: 'Erster Entwurf nach dem Dossier' }];
  yield [
    'write_sketch',
    {
      slots: SKETCH.slots
        .filter((s) => s.id.startsWith('merlin'))
        .map(({ id, shape }) => ({ id, shape })),
      why: 'Die Düsen berühren sich nicht mehr',
    },
  ];
  h = yield [
    'propose_sketch',
    { note: 'Die Falcon 9 in 1:72 mit 21 Teilen, neun Düsen, Beinen und Gitterflossen.' },
  ];
  while (!h.room.includes('Change the sketch')) h = yield PASS;
  yield [
    'write_sketch',
    {
      slots: [
        {
          id: 'stand',
          shape: {
            type: 'cylinder',
            d: 130,
            h: 8,
            add: [{ type: 'cylinder', d: 4, h: 48, at: [0, 0, 8] }],
          },
        },
      ],
      limits: { mass_g: 1000, size_mm: [135, 135, 1020] },
      why: 'Der Ständer ist 130 mm breit, wie gewünscht',
    },
  ];
  h = yield ['propose_sketch', { note: 'Wie vorher, der Ständer ist jetzt 130 mm breit.' }];
  while (!/\(version \d+\) is right/.test(h.room)) h = yield PASS;
  yield [
    'propose_team',
    {
      goal: 'Alle Teile der Falcon 9 nach der Skizze bauen und prüfen',
      members: [
        engineer('Ada', TEAM.Ada ?? [], 'Triebwerke, Ständer und Landebeine.'),
        engineer('Ben', TEAM.Ben ?? [], 'Der Rumpf der ersten Stufe.'),
        engineer('Cem', TEAM.Cem ?? [], 'Zweite Stufe und Verkleidung.'),
        engineer('Dora', TEAM.Dora ?? [], 'Lichtplatine, Halter und Satellit.'),
      ],
    },
  ];
  h = yield PASS;
  while (!/All of it is real/.test(h.room)) h = yield PASS;
  yield ['read_sketch', {}];
  yield [
    'write_page',
    {
      title: 'Falcon 9 in 1:72: Ergebnis',
      content: '# Falcon 9 in 1:72\n\nAlle Teile sind gebaut, geprüft und eingesetzt.\n',
    },
  ];
  yield 'Die Falcon 9 ist fertig: jedes Teil ist geprüft und sitzt.';
}

const KEYS = {
  Ines: `## Key numbers
- height with fairing: 70 m [1]
- diameter: 3.7 m [1]
- first stage with interstage: 47.7 m [2]
- fairing: 13.1 m long, 5.2 m wide [1]
## Pitfalls
- older versions are shorter: v1.0 has another length [3]
`,
  Tove: `## Key numbers
- engines on the first stage: 9, eight in a ring [1]
- landing legs: 4 [1]
- grid fins: 4 [3]
## Pitfalls
- the legs are folded at launch, models often show them open [1]
`,
};
const SOURCES = (h: 1 | 2) => `## Sources
[1] Falcon 9 Block 5, ${W}Falcon_9_Block_5
[2] ${h === 1 ? 'Wevolver, https://wevolver.com/specs/falcon-9-v12-or-full-thrust-block-5' : `SpaceX Merlin, ${W}SpaceX_Merlin`}
[3] Grid fin, ${W}Grid_fin
`;

export async function* research(name: 'Ines' | 'Tove'): Script {
  yield PASS;
  yield* library([
    ['Falcon 9 Block 5', `${W}Falcon_9_Block_5`],
    ['Falcon 9 Full Thrust', `${W}Falcon_9_Full_Thrust`],
    [
      name === 'Ines' ? 'Payload fairing' : 'Grid fin',
      `${W}${name === 'Ines' ? 'Payload_fairing' : 'Grid_fin'}`,
    ],
  ]);
  yield ['finish_onboarding', { summary: 'Drei Quellen gelesen.' }];
  yield [
    'note',
    { kind: 'plan', text: '1. Suchen. 2. Quellen lesen. 3. Zahlen mit Quelle aufschreiben.' },
  ];
  yield ['search_web', { query: 'Falcon 9 Block 5 length first stage interstage' }];
  yield ['consult', { query: 'length of the rocket and diameter' }];
  const h = yield ['computer_write', { path: `~/workspace/notes.md`, content: 'x' }];
  yield [
    'computer_write',
    {
      path: `${h.folder}/research/${name.toLowerCase()}.md`,
      content: `# ${name}\n${KEYS[name]}${SOURCES(name === 'Ines' ? 1 : 2)}`,
    },
  ];
  yield* handIn('Notizen mit Quellen geschrieben.', REVIEW);
}

export async function* dossier(): Script {
  yield PASS;
  let h: Heard;
  yield* library([
    ['Falcon 9 Block 5', `${W}Falcon_9_Block_5`],
    ['Falcon 9 FT spaceflight101', 'https://spaceflight101.com/spacerockets/falcon-9-ft/'],
    ['Falcon Heavy', `${W}Falcon_Heavy`],
  ]);
  yield ['finish_onboarding', { summary: 'Quellen gelesen.' }];
  yield [
    'note',
    { kind: 'plan', text: '1. Notizen lesen. 2. Zahlen gegenprüfen. 3. Dossier schreiben.' },
  ];
  h = yield PASS;
  while (h.system.includes('still in the works')) h = yield PASS;
  h = yield [
    'computer_run',
    {
      command: `ls ${h.folder}/research && cat ${h.folder}/research/*.md | head -60`,
      purpose: 'Liest die Notizen',
    },
  ];
  const doc = `# Dossier: Falcon 9, 1:72
## Reference designs
- Falcon 9 Block 5: 70 m tall, 3.7 m wide, 9 engines [1]
- Falcon Heavy: 70 m tall, 12.2 m wide, 27 engines [4]
## Requirements
- stands on a desk, under 1 kg, 1:72, engines light up
## Key numbers
- height: 70 m [1] [2]
- diameter: 3.7 m [1] [2]
- fairing diameter: 5.2 m [1] [3]
- fairing length: 13.1 m [1] [3]
- first stage with interstage: 47.7 m [2], single source
- engines: 9 [1] [3]
## Risks
- long thin tubes bend: joints need sleeves
## Safety and permits
- hot printer nozzle: keep hands away while printing
- current at the light: 330 ohm in series and at most 5 V
- small parts: not for children under three
Permits: none for a static model without motors; toy rules apply only when it is sold [5]
Stop if: a battery gets warm or the light smells burnt
## Sources
[1] Falcon 9 Block 5, ${W}Falcon_9_Block_5
[2] Wevolver, https://wevolver.com/specs/falcon-9-v12-or-full-thrust-block-5
[3] SpaceX, https://www.spacex.com/vehicles/falcon-9/
[4] Falcon Heavy, ${W}Falcon_Heavy
[5] Toy Safety Directive, https://single-market-economy.ec.europa.eu/sectors/toys/toy-safety_en
`;
  yield ['computer_write', { path: `${h.folder}/research/dossier.md`, content: doc }];
  yield* handIn('Dossier geschrieben, jede wichtige Zahl in zwei Quellen geprüft.', REVIEW);
}

const FEM: Record<string, Input> = {
  stand: { fixed: [face('z', 'min')], loads: [load('z', 'max', 15, DOWN)] },
  octaweb: { fixed: [face('z', 'min')], loads: [load('z', 'max', 50, DOWN)] },
  leg: { fixed: [face('z', 'min')], loads: [load('y', 'max', 5, [0, -1, 0])] },
  gridfin: { fixed: [face('y', 'min')], loads: [load('y', 'max', 2, DOWN)] },
  s2_aft: { fixed: [face('z', 'max')], loads: [load('z', 'min', 10, DOWN)] },
  adapter: { fixed: [face('z', 'min')], loads: [load('z', 'max', 20, DOWN)] },
  fairing_a: { fixed: [face('z', 'min')], loads: [load('y', 'min', 10, [0, 1, 0])] },
  fairing_b: { fixed: [face('z', 'min')], loads: [load('y', 'max', 10, [0, -1, 0])] },
};
export const NETS = [
  { name: 'VBAT', pins: ['J1.1', 'R1.1'] },
  { name: 'LED', pins: ['R1.2', 'D1.2'] },
  { name: 'GND', pins: ['J1.2', 'D1.1'] },
];

const TUBES = ['rp1', 'lox', 'interstage', 'ring_tanks', 'ring_inter', 's2', 'ring_stage'];
for (const id of TUBES)
  FEM[id] = { fixed: [face('z', 'min')], loads: [load('z', 'max', 50, DOWN)] };

export const KIT: Kit = {
  sketch: SKETCH,
  program: 'falcon-parts.py',
  testArgs: (name) => ({ stand_d: 130, ...(name === 'Cem' ? { first_try: true } : {}) }),
  redo: 'mvac',
  sources: [
    ['Falcon 9 Block 5', `${W}Falcon_9_Block_5`],
    ['Polylactic acid', `${W}Polylactic_acid`],
    ['Fused filament fabrication', `${W}Fused_filament_fabrication`],
  ],
  facts: `## Key numbers
- PLA density: 1.24 g/cm³ [1], single source
- PLA tensile strength: 50 MPa [1] [3]
- diameter of the rocket: 3.7 m [2] [3]
- fairing diameter: 5.2 m [2] [3]
## Pitfalls
- thin walls below two lines of the nozzle break [1]
## Sources
[1] Polylactic acid, ${W}Polylactic_acid
[2] Falcon 9 Block 5, ${W}Falcon_9_Block_5
[3] Wevolver, https://wevolver.com/specs/falcon-9-v12-or-full-thrust-block-5
`,
  fem: FEM,
  board: { program: 'board.py', nets: NETS, place: [-112.5, 108.5, 0] },
  selfReview: REVIEW,
};
