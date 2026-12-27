import type { Heard, Input, Person, Script } from './stage.ts';
import { library, PASS } from './stage.ts';
import { handIn } from './crew.ts';

/**
 * A job with nothing to build in it: numbers to be worked out by one specialist, who fetches what
 * it needs from wherever it is published, tries it, and works a fetched program by its window.
 */
const W = 'https://en.wikipedia.org/wiki/';

export const person: Person = {
  asks: 'Rechne mir aus, was mein Kühlschrank im Jahr an Strom kostet. Er zieht im Mittel 38 Watt, die Kilowattstunde kostet 0,32 Euro. Ich hätte gern eine kleine Tabelle und ein Bild.',
  answer: (_q, options) => options[0] ?? 'Entscheide du.',
  sketch: () => '',
};

export async function* lead(): Script {
  yield PASS; // primed
  yield [
    'propose_team',
    {
      goal: 'Stromkosten eines Kühlschranks im Jahr, als Tabelle und Bild',
      members: [
        {
          name: 'Nina',
          role: 'analyst',
          mission: 'Jahreskosten ausrechnen, Tabelle und Bild machen.',
          deliverable: 'kosten.csv und kosten.png',
          check: { type: 'command', command: 'python3 ~/workspace/test_kosten.py' },
          budgetMinutes: 60,
          domains: ['wikipedia.org'],
        },
      ],
      brief: {
        purpose: 'Wissen, was der Kühlschrank im Jahr kostet',
        done: [],
        limits: ['nur die genannten Zahlen'],
      },
    },
  ];
  let h: Heard = yield PASS;
  while (!/Fertig und abgegeben/.test(h.room)) h = yield PASS;
  yield 'Dein Kühlschrank kostet rund 107 Euro im Jahr. Tabelle und Bild liegen im Chat.';
}

const equip = (manager: string, name: string, need: string, test: string): [string, Input] => [
  'equip',
  { manager, name, need, test },
];

const WORK = `import csv, os, pint
import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
u = pint.UnitRegistry(); at = os.path.expanduser("~/workspace")
days = [31,28,31,30,31,30,31,31,30,31,30,31]
rows = [(m + 1, round((38 * u.W * d * u.day).to("kWh").magnitude, 3)) for m, d in enumerate(days)]
with open(at + "/kosten.csv", "w", newline="") as f:
    w = csv.writer(f); w.writerow(["monat", "kwh", "euro"]); w.writerows((m, k, round(k * 0.32, 4)) for m, k in rows)
plt.figure(figsize=(8, 4)); plt.bar([m for m, _ in rows], [k * 0.32 for _, k in rows], color="#444"); plt.xlabel("Monat"); plt.ylabel("Euro"); plt.tight_layout(); plt.savefig(at + "/kosten.png", dpi=130)
print(sum(k for _, k in rows) * 0.32)
`;
const TEST = `import csv, os
at = os.path.expanduser("~/workspace")
rows = list(csv.DictReader(open(at + "/kosten.csv")))
assert len(rows) == 12
assert abs(sum(float(r["euro"]) for r in rows) - 38 * 24 * 365 / 1000 * 0.32) < 0.01
assert open(at + "/kosten.png", "rb").read(4) == b"\\x89PNG"
assert "geprüft" in open(at + "/notiz.txt", encoding="utf-8").read()
print("ok")
`;

export async function* nina(): Script {
  yield PASS;
  yield* library([
    ['Kilowatt-hour', `${W}Kilowatt-hour`],
    ['Refrigerator', `${W}Refrigerator`],
    ['Watt', `${W}Watt`],
  ]);
  // One from every source a bot may fetch from, each with a small job whose answer is known.
  yield equip(
    'pip',
    'pint',
    'Rechnet mit Einheiten, damit Watt und Kilowattstunden nicht verwechselt werden',
    `python3 -c "import pint; u=pint.UnitRegistry(); assert abs((38*u.W*u.day).to('kWh').magnitude-0.912)<1e-9"`,
  );
  yield equip(
    'apt',
    'mousepad',
    'Ein Editor mit Fenster für die Notiz',
    'command -v mousepad && dpkg -s mousepad | grep -q "install ok installed"',
  );
  yield equip(
    'npm',
    'fraction.js',
    'Rechnet mit echten Brüchen zum Gegenprüfen',
    `node -e "const m=require('fraction.js');const F=m.Fraction||m.default||m;if(new F('38/1000').mul(24).toFraction()!=='114/125')process.exit(1)"`,
  );
  yield equip(
    'conda',
    'miller',
    'Rechnet Tabellen auf der Kommandozeile nach',
    `printf 'a\\n2\\n3\\n' | mlr --icsv --onidx stats1 -a sum -f a | grep -qx 5`,
  );
  yield equip(
    'git',
    'tqdm/tqdm',
    'Zeigt den Fortschritt langer Rechnungen',
    `PYTHONPATH=~/tools/tqdm python3 -c "import tqdm; assert sum(tqdm.tqdm(range(4)))==6"`,
  );
  yield ['finish_onboarding', { summary: 'Quellen gelesen, Werkzeuge geholt und erprobt.' }];
  yield ['note', { kind: 'plan', text: '1. Rechnen. 2. Bild. 3. Notiz im Editor. 4. Prüfen.' }];
  yield [
    'choose_tools',
    {
      needs: [
        {
          need: 'Leistung über ein Jahr in Kilowattstunden und Euro umrechnen',
          candidates: [
            {
              id: 'pint',
              name: 'pint',
              via: 'computer',
              fits: 'Führt die Einheiten mit und meldet Verwechslungen.',
              weak: 'Etwas langsamer als bloße Zahlen.',
            },
            {
              id: 'numpy',
              name: 'NumPy',
              via: 'computer',
              fits: 'Schnell bei vielen Zahlen.',
              weak: 'Kennt keine Einheiten.',
            },
          ],
          chosen: 'pint',
          why: 'Hier geht eher eine Einheit schief als die Rechenzeit.',
        },
      ],
    },
  ];
  yield ['computer_write', { path: '~/workspace/kosten.py', content: WORK }];
  yield ['computer_write', { path: '~/workspace/test_kosten.py', content: TEST }];
  yield ['computer_write', { path: '~/workspace/notiz.txt', content: 'Kosten im Jahr\n' }];
  yield ['computer_run', { command: 'python3 ~/workspace/kosten.py', purpose: 'Rechnet' }];
  yield ['computer_browse', { url: `${W}Kilowatt-hour` }];
  yield ['computer_open', { path: '~/workspace/notiz.txt', program: 'mousepad' }];
  yield ['computer_screen', {}];
  yield [
    'computer_input',
    {
      actions: [
        { action: 'key', keys: 'ctrl+End' },
        { action: 'type', text: '106,52 Euro, geprüft' },
        { action: 'key', keys: 'ctrl+s' },
      ],
    },
  ];
  yield ['computer_run', { command: 'cat ~/workspace/notiz.txt', purpose: 'Liest die Notiz' }];
  yield ['share_file', { path: '~/workspace/kosten.csv', note: 'Kosten je Monat' }];
  yield ['share_file', { path: '~/workspace/kosten.png', note: 'Das Bild dazu' }];
  yield* handIn(
    'Tabelle und Bild gemacht, 106,52 Euro im Jahr.',
    'Gegenrechnung: 38 W mal 8760 h sind 332,88 kWh, mal 0,32 Euro sind 106,52 Euro; die Summe der zwölf Monate ist dieselbe. Schwach: der Mittelwert von 38 W ist vom Nutzer.',
  );
}
