import type { Heard, Input, Person, Script } from './stage.ts';
import { library, PASS } from './stage.ts';
import type { Kit, Sketch } from './crew.ts';
import { DOWN, face, handIn, load, read, teamOf } from './crew.ts';

/** Something else entirely: a quadcopter whose frame is made and whose drive is bought. */

const SKETCH = JSON.parse(read('drone.json')) as Sketch;
// Nothing was looked up for this scene, so none of its parts may claim to be a product.
for (const s of SKETCH.slots) (s as Input).bought ??= false;
const TEAM = teamOf(SKETCH);
const W = 'https://en.wikipedia.org/wiki/';
const DOMAINS = ['wikipedia.org'];
const REVIEW =
  'Gewicht 470 g bei vier Motoren mit je etwa 1000 g Schub: Schub zu Gewicht über 8, für 2 reicht es sicher. Propeller 127 mm, Abstand der Motoren 170 mm, also 43 mm Luft. Jede Zahl hat eine Quelle oder ist gerechnet. Schwach: der Schub steht nur beim Hersteller.';

export const person: Person = {
  asks: 'Ich will eine kleine Drohne bauen, die ich selbst zusammensetzen kann.',
  answer: (_q, options) => options[0] ?? 'Entscheide du.',
  sketch: () => '',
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
const engineer = (name: string, what: string): Input => ({
  name,
  role: 'engineer',
  mission: `${what} Deine Plätze in der Skizze: ${(TEAM[name] ?? []).join(', ')}.`,
  deliverable: `Fertige Teile: ${(TEAM[name] ?? []).join(', ')}`,
  check: { type: 'part' },
  budgetMinutes: 240,
  domains: DOMAINS,
});

export async function* lead(): Script {
  yield PASS; // primed
  let h: Heard;
  h = yield [
    'ask_user',
    {
      question: 'Wofür soll sie sein?',
      options: ['Üben und basteln', 'Filmen', 'Schnell fliegen'],
    },
  ];
  while (!h.room.includes('Answer to')) h = yield PASS;
  yield [
    'propose_team',
    {
      goal: 'Kleiner Quadrocopter zum Selbstbauen: gedruckter Rahmen, gekaufter Antrieb',
      before_sketch: true,
      members: [
        researcher('Mira', 'Gebaute Quadrocopter dieser Größe: Gewicht, Motoren, Propeller, Akku.'),
        researcher('Oskar', 'Regeln für Drohnen prüfen, Zahlen gegenlesen, Dossier schreiben.', [
          'Mira',
        ]),
      ],
      brief: {
        purpose: 'Eine kleine Drohne zum Üben, die man selbst zusammenbaut',
        done: [{ field: 'safety_factor', min: 2, note: 'der Rahmen hält eine harte Landung' }],
        limits: ['unter 750 g', 'Rahmen aus dem 3D-Drucker'],
      },
    },
  ];
  h = yield PASS;
  while (!/dossier\.md[\s\S]*met|is met/i.test(h.room) || !h.room.includes('Oskar')) h = yield PASS;
  yield ['computer_read', { path: `${h.folder}/research/dossier.md` }];
  yield ['write_sketch', { ...SKETCH, why: 'Nach dem Dossier' }];
  h = yield [
    'propose_sketch',
    { note: 'Ein Quadrocopter mit 34 cm Spannweite, 8 Arten von Teilen.' },
  ];
  while (!/\(version \d+\) is right/.test(h.room)) h = yield PASS;
  yield [
    'propose_team',
    {
      goal: 'Rahmen bauen, Kaufteile auswählen, alles einsetzen',
      members: [
        engineer('Finn', 'Der Rahmen: Grundplatte, Arme, Deckplatte.'),
        engineer('Gia', 'Kaufteile und Haube.'),
      ],
    },
  ];
  h = yield PASS;
  while (!/All of it is real/.test(h.room)) h = yield PASS;
  yield 'Die Drohne ist fertig geplant: Bauplan, Teileliste und alle Teile liegen im Chat.';
}

export async function* mira(): Script {
  yield PASS;
  yield* library([
    ['Quadcopter', `${W}Quadcopter`],
    ['FPV racing drone', `${W}Drone_racing`],
    ['Lithium polymer battery', `${W}Lithium_polymer_battery`],
  ]);
  yield ['finish_onboarding', { summary: 'Drei Quellen gelesen.' }];
  yield [
    'note',
    { kind: 'plan', text: '1. Lesen. 2. Zahlen mit Quelle aufschreiben. 3. Abgeben.' },
  ];
  const h = yield ['search_web', { query: '5 inch quadcopter typical weight motor thrust' }];
  yield [
    'computer_write',
    {
      path: `${h.folder}/research/mira.md`,
      content: `# Mira
## Key numbers
- rotors: 4, two turning each way [1]
- cell voltage: 3.7 V nominal [3]
- propeller of the class: 5 in [2]
## Pitfalls
- a torn battery burns: it needs its own strap and no sharp edge near it [3]
## Sources
[1] Quadcopter, ${W}Quadcopter
[2] Drone racing, ${W}Drone_racing
[3] Lithium polymer battery, ${W}Lithium_polymer_battery
`,
    },
  ];
  yield* handIn('Notizen mit Quellen geschrieben.', REVIEW);
}

export async function* oskar(): Script {
  yield PASS;
  let h: Heard;
  yield* library([
    ['Quadcopter', `${W}Quadcopter`],
    ['Regulation of UAVs', `${W}Regulation_of_unmanned_aerial_vehicles`],
    ['Brushless motor', `${W}Brushless_DC_electric_motor`],
  ]);
  yield ['finish_onboarding', { summary: 'Quellen gelesen.' }];
  yield ['note', { kind: 'plan', text: '1. Notizen lesen. 2. Gegenprüfen. 3. Dossier.' }];
  h = yield PASS;
  while (h.system.includes('still in the works')) h = yield PASS;
  yield [
    'computer_write',
    {
      path: `${h.folder}/research/dossier.md`,
      content: `# Dossier: small quadcopter
## Reference designs
- five inch racing quadcopter: 4 rotors, about 600 g with battery [1] [2]
- training quadcopter with a printed frame: 4 rotors, about 500 g [1]
## Requirements
- under 750 g, frame from a 3D printer, put together with screws
## Key numbers
- rotors: 4 [1], single source
- cell voltage: 3.7 V nominal [3] [4]
- cell voltage, full: 4.2 V [3] [4]
- mass from which the operator registers: 250 g [5] [6]
- greatest flying height: 120 m [5] [6]
- propeller: 5 in [2], single source
## Risks
- the arm breaks at its screws in a hard landing: safety factor 2 or more
## Safety and permits
- battery: charge it under watch, on a surface that does not burn
- propellers: off while the electronics are tested
- first flight: outside, away from people
Permits: in the EU the operator registers above 250 g and passes the online test before flying [5]
Stop if: the battery is swollen or a motor gets too hot to touch
## Sources
[1] Quadcopter, ${W}Quadcopter
[2] Drone racing, ${W}Drone_racing
[3] Lithium polymer battery, ${W}Lithium_polymer_battery
[4] Battery University, https://batteryuniversity.com/article/bu-303-confusion-with-voltages
[5] EASA, https://www.easa.europa.eu/en/domains/drones-air-mobility
[6] Regulation of UAVs, ${W}Regulation_of_unmanned_aerial_vehicles
`,
    },
  ];
  yield* handIn('Dossier geschrieben.', REVIEW);
}

export const KIT: Kit = {
  sketch: SKETCH,
  program: 'drone-parts.py',
  testArgs: () => ({}),
  sources: [
    ['Quadcopter', `${W}Quadcopter`],
    ['Polylactic acid', `${W}Polylactic_acid`],
    ['Fused filament fabrication', `${W}Fused_filament_fabrication`],
  ],
  facts: `## Key numbers
- PLA density: 1.24 g/cm³ [1], single source
- rotors: 4 [2] [4]
- usual layer height of a printer: 0.2 mm [3] [5]
## Pitfalls
- layers split when an arm is printed upright [3]
## Sources
[1] Polylactic acid, ${W}Polylactic_acid
[2] Quadcopter, ${W}Quadcopter
[3] Fused filament fabrication, ${W}Fused_filament_fabrication
[4] FAA, https://www.faa.gov/uas
[5] Prusa knowledge base, https://help.prusa3d.com/article/layers-and-perimeters_1748
`,
  fem: {
    hub: { fixed: [face('z', 'min')], loads: [load('z', 'max', 60, DOWN)] },
    top: { fixed: [face('z', 'min')], loads: [load('z', 'max', 60, DOWN)] },
    arm: { fixed: [face('x', 'min')], loads: [load('x', 'max', 12, [0, 0, 1])] },
  },
  selfReview: REVIEW,
};
