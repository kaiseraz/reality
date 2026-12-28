/**
 * A whole job without a model: a bot whose words are written down builds a small rocket, and
 * everything else is real (its computer, KiCad, CadQuery, R, ngspice, the bench, every check).
 * It reaches for the ready rocket engine first and is refused, compares programs for each part
 * of the job, writes its own, and has all of it measured. Shows that the way works; says nothing
 * about how well a model walks it.
 *
 *   npx tsx eval/staged-rocket.ts [--serve 8799]    (needs the images named below; no network)
 *
 * --serve keeps the finished job open in the app (WEB_DIST names a built web app).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { BotView } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentMessage, AgentModel, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import type { MissionView } from '../src/missions/missions.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime } from '../src/runtime.ts';
import { strictModel } from './staged-team/strict-api.ts';

process.env.TEST_DATABASE_URL ??= 'postgres://reality:reality@localhost:5432/reality_stage';
const { resetTestDatabase, TEST_DATABASE_URL } = await import('../test/db.ts');

const file = (name: string) =>
  readFileSync(new URL(`./staged/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const PROGRAMS = [
  { id: 'rstats', pkg: 'r-base-core', image: 'reality-instrument-rstats:602ff82ab09c' },
  { id: 'ngspice', pkg: 'ngspice', image: 'reality-instrument-ngspice:4165d8f2f52e' },
];

const K = '(0.6*drag_area_m2)';
const PUSH = '(thrust_N-lift_off_mass_kg*9.80665)';
const X = `(sqrt(${PUSH}*${K})*burn_s/lift_off_mass_kg)`;
const FORMULA = `lift_off_mass_kg/${K}*ln(cosh(${X}))+lift_off_mass_kg/(2*${K})*ln(1+${PUSH}*tanh(${X})^2/(lift_off_mass_kg*9.80665))`;
const DRAFT = {
  verdict: 'ready',
  why: '',
  same_as: '',
  title: 'Welcher Motor bringt sie am höchsten?',
  field: 'Raketenflug',
  about: 'Senkrechter Flug mit Luftwiderstand bis zum Gipfel, Luftdichte 1,2 kg/m³ überall gleich.',
  quantity: 'apogee_m',
  unit: 'm',
  asks: 'the greatest height of a rocket that starts at rest and flies straight up with constant thrust for the burn time, its mass falling evenly by the propellant mass while it burns, quadratic drag 0.5*1.2*drag_area*v^2, and g = 9.80665 m/s²',
  measures: 'Gipfelhöhe',
  best: 'max',
  hypothesis: 'Der harte Motor bringt die Rakete am höchsten',
  variant_label: 'Motor',
  inputs: [
    { key: 'thrust_N', label: 'Schub', type: 'number', unit: 'N', meaning: 'constant thrust' },
    { key: 'burn_s', label: 'Brenndauer', type: 'number', unit: 's', meaning: 'burn time' },
    {
      key: 'lift_off_mass_kg',
      label: 'Startmasse',
      type: 'number',
      unit: 'kg',
      meaning: 'mass at lift-off',
    },
    {
      key: 'propellant_kg',
      label: 'Treibstoff',
      type: 'number',
      unit: 'kg',
      meaning: 'mass burned',
    },
    {
      key: 'drag_area_m2',
      label: 'Luftwiderstandsfläche',
      type: 'number',
      unit: 'm²',
      meaning: 'drag coefficient times frontal area',
    },
  ],
  variants: [
    { name: 'sanft, 3 s', values: ['77', '3', '1.021', '0.119', '0.00126'] },
    { name: 'mittel, 2 s', values: ['115', '2', '1.021', '0.119', '0.00126'] },
    { name: 'hart, 1 s', values: ['230', '1', '1.021', '0.119', '0.00126'] },
  ],
  formula: {
    expression: FORMULA,
    source:
      'Vertical flight with quadratic drag at constant mass, closed form (Fehskens-Malewicki)',
    assumptions: 'mass stays the same while the motor burns',
    covers_variants: false,
    off_pct: 0.1,
  },
  proofs: [
    ['a light one', ['40', '1.5', '0.5', '0', '0.0008']],
    ['a heavy one', ['300', '2.5', '4', '0', '0.004']],
    ['one with much drag', ['60', '4', '1', '0', '0.01']],
  ].map(([name, values]) => ({
    name,
    values,
    measured: false,
    expect: 0,
    source: '',
    url: '',
    quote: '',
  })),
  tolerance_pct: 1,
};

const cand = (id: string, name: string, via: string, fits: string, weak: string) => ({
  id,
  name,
  via,
  fits,
  weak,
});
const NEEDS = [
  {
    need: 'Wie hoch die Rakete fliegt',
    candidates: [
      cand(
        'hobby_rocket',
        'Reality hobby_rocket',
        'lab',
        'Rechnet Flug und Stabilität in einem Lauf.',
        'Vergleicht nicht drei Motoren gegen ein zweites, fremdes Programm.',
      ),
      cand(
        'rstats',
        'R',
        'instrument',
        'Löst die Bewegungsgleichung frei und genau, mit jedem Schubverlauf.',
        'Kennt keine Rakete, die Gleichung muss ich selbst schreiben.',
      ),
      cand(
        'openrocket',
        'OpenRocket',
        'computer',
        'Der Standard im Raketenmodellbau, mit Motordatenbank.',
        'Braucht Java und seine Oberfläche, das bremst einen Vergleich.',
      ),
    ],
    chosen: 'rstats',
    why: 'Ich brauche genau eine Gleichung, dreimal gelöst und nachprüfbar an der Lehrbuchformel.',
  },
  {
    need: 'Eine zweite, unabhängige Flugrechnung',
    candidates: [
      cand(
        'ngspice',
        'ngspice',
        'instrument',
        'Löst dieselbe Gleichung als Stromkreis, ohne eine Zeile gemeinsam mit R.',
        'Ungewohnt für einen Flug, der Umweg muss sitzen.',
      ),
      cand(
        'octave',
        'GNU Octave',
        'instrument',
        'Hat fertige Löser für solche Gleichungen.',
        'Rechnet nach demselben Verfahren wie mein R-Programm.',
      ),
    ],
    chosen: 'ngspice',
    why: 'Ein ganz anderes Verfahren findet Fehler, die zwei ähnliche Programme gemeinsam hätten.',
  },
  {
    need: 'Der Körper der Rakete in 3D, jedes Teil einzeln',
    candidates: [
      cand(
        'rocket_cad',
        'Reality rocket_cad',
        'lab',
        'Zeichnet eine ganze Rakete aus wenigen Zahlen.',
        'Ist für Flüssigraketen mit Tanks gemacht, nicht für Papprohr und Feststoffmotor.',
      ),
      cand(
        'draw_rocket',
        'CadQuery, eigenes Programm',
        'computer',
        'Jedes Rohr, jeder Ring und jede Mutter wird genau so, wie man sie baut.',
        'Alles muss selbst geschrieben und gemessen werden.',
      ),
      cand(
        'freecad',
        'FreeCAD',
        'computer',
        'Zeigt das Modell gut und liest STEP.',
        'Von Hand gezeichnet dauert jede Änderung lange.',
      ),
    ],
    chosen: 'draw_rocket',
    why: 'Die Rakete hat 34 eigene Teile, die kein fertiges Programm kennt.',
  },
  {
    need: 'Die kleine Platine mit dem Kontrolllicht',
    candidates: [
      cand(
        'pcb_classic',
        'Reality pcb_classic',
        'lab',
        'Setzt und verdrahtet Platinen von allein.',
        'Viel zu groß für drei Bauteile auf 25 mal 13 Millimetern.',
      ),
      cand(
        'draw_light',
        'KiCad über Python, eigenes Programm',
        'computer',
        'Drei Teile genau dort, wo sie im Rumpf passen.',
        'Die Leiterbahnen lege ich selbst, das muss geprüft werden.',
      ),
      cand(
        'tscircuit',
        'tscircuit',
        'computer',
        'Beschreibt Schaltungen kurz als Code.',
        'Wäre für drei Bauteile ein ganzes neues Programm.',
      ),
    ],
    chosen: 'draw_light',
    why: 'Drei Bauteile sind in zwanzig Zeilen gesetzt und danach streng nachgemessen.',
  },
];
const NETS = [
  { name: 'VBAT', pins: ['J1.1', 'R1.1'] },
  { name: 'LED', pins: ['R1.2', 'D1.2'] },
  { name: 'GND', pins: ['J1.2', 'D1.1'] },
];
const NO_ARGS = { type: 'object', properties: { out: { type: 'string' } } };

class Staged implements AgentModel {
  readonly name = 'staged';
  private at = 0;
  private heard = 0;
  private experiment = '';
  private quantity = '';
  private readonly t0 = Date.now();
  readonly refused: string[] = [];
  private steps(): [string, Record<string, unknown>][] {
    const offer = (id: string, name: string, basis: string, program: string) =>
      [
        'offer_instrument',
        { id, name, quantity: this.quantity, basis, fitted_to: '', program: file(program) },
      ] as [string, Record<string, unknown>];
    return [
      ['run_simulation', { engine: 'hobby_rocket', params: {}, question: 'Wie hoch fliegt sie?' }],
      ['choose_tools', { needs: NEEDS }],
      ['computer_write', { path: '~/tools/rocket.py', content: file('rocket.py') }],
      [
        'register_tool',
        {
          name: 'draw_rocket',
          description:
            'Draws the rocket in CadQuery, every part a named solid, and writes one STEP file.',
          input_schema: NO_ARGS,
          command: 'python3 ~/tools/rocket.py',
          test_args: { out: '~/workspace/rocket.step' },
        },
      ],
      ['computer_write', { path: '~/tools/board.py', content: file('board.py') }],
      [
        'register_tool',
        {
          name: 'draw_light',
          description: 'Lays out the small light board through KiCad and writes the board file.',
          input_schema: NO_ARGS,
          command: 'python3 ~/tools/board.py',
          test_args: { out: '~/workspace/light.kicad_pcb' },
        },
      ],
      [
        'run_simulation',
        {
          engine: 'provebench',
          params: {
            title: 'Rakete R54',
            description: '34 Teile, in CadQuery gezeichnet, auf der Werkbank nachgemessen.',
            files: ['~/workspace/rocket.step'],
            script: file('bench.py'),
          },
          question: 'Stimmen alle Maße der Rakete?',
        },
      ],
      ['recheck_board', { path: '~/workspace/light.kicad_pcb', nets: NETS }],
      [
        'plan_experiment',
        { question: 'Welcher Motor bringt die Rakete am höchsten?', draft: DRAFT },
      ],
      offer('rstats', 'R', 'the equation of motion, stepped by Runge-Kutta 4', 'flight-r.py'),
      offer(
        'ngspice',
        'ngspice',
        'the flight as a circuit of two integrators, trapezoidal rule',
        'flight-spice.py',
      ),
      ['run_experiment', { experiment: this.experiment, report: { apogee_m: 'sanft, 3 s' } }],
    ];
  }
  async turn(req: { messages: AgentMessage[] }): Promise<TurnResult> {
    // On the wire a tool's answer is text or a list of texts and pictures; words are what counts.
    const words = (c: unknown): string =>
      typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c.map((b: { text?: unknown }) => (typeof b.text === 'string' ? b.text : '')).join('\n')
          : '';
    const said = req.messages.flatMap((m) =>
      m.role === 'user' && Array.isArray(m.content)
        ? m.content.map((r) => ('content' in r ? words(r.content) : words([r])))
        : [words(m.content)],
    );
    const seen = said.join('\n');
    const last = said.at(-1) ?? '';
    if (this.at > this.heard) {
      this.heard = this.at;
      console.log(`[${Math.round((Date.now() - this.t0) / 1000)} s] ${last.slice(0, 700)}\n`);
      if (this.at === 1) this.refused.push(last);
    }
    this.experiment ||= /q-[0-9a-f-]{36}/.exec(seen)?.[0] ?? '';
    this.quantity ||= /apogee_m__[0-9a-f]{6}/.exec(seen)?.[0] ?? '';
    const next = this.steps()[this.at];
    const closed = seen.includes('closed the mission');
    const call =
      next ??
      (closed
        ? undefined
        : ([
            'finish_mission',
            {
              summary:
                'Rakete R54: Höhe von zwei Programmen gerechnet, 34 Teile und die Platine nachgemessen.',
            },
          ] as const));
    // A mission still waiting for a result says so; ask again on the next turn, not in this one.
    const again = !next && last.startsWith('Not yet');
    this.at += next ? 1 : 0;
    const use = call && !again;
    return {
      content: use
        ? [{ type: 'tool_use', id: `s${Date.now()}`, name: call[0], input: call[1] }]
        : [
            {
              type: 'text',
              text: closed
                ? 'Die Rakete R54 ist fertig: 34 Teile, alle Maße doppelt gemessen, die Platine geprüft. Mit dem sanften Motor fliegt sie am höchsten.'
                : '[PASS]',
            },
          ],
      stop: use ? 'tool_use' : 'end',
      model: this.name,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}

await resetTestDatabase();
const dir = await mkdtemp(join(tmpdir(), 'reality-staged-'));
const config = loadConfig({
  AUTH: 'off',
  DATABASE_URL: TEST_DATABASE_URL,
  ARTIFACT_DIR: dir,
  COMPUTER_IMAGE: process.env.COMPUTER_IMAGE ?? 'reality-computer:dev',
  PROJECT_FOLDERS: 'off',
  WEB_DIST: process.env.WEB_DIST ?? '',
});
const model = new Staged();
// Every word goes over a line as strict as the real one, so a request it would turn down shows.
const api = await strictModel(model);
const rt = await createRuntime(config, {
  planner: new RuleBasedPlanner(),
  analyst: null,
  synthesizer: null,
  chatModel: api.agent,
  log: { error: (...a: unknown[]) => console.error('ERR', ...a) },
});
const app = buildApp(config, rt);
const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
// As if fetched: fetching would need the network, and these images were built by it before.
for (const p of PROGRAMS) {
  const id = execFileSync('docker', ['image', 'inspect', p.image, '--format', '{{.Id}}'], {
    encoding: 'utf8',
  }).trim();
  await pool.query(
    "INSERT INTO instruments (owner_key, id, author_bot, packages, pins, image, image_id, bytes, purpose, howto, status, last_used, python_paths) VALUES ('', $1, 'x', $2, $2, $3, $4, 1, 'staged', '', 'fetched', now(), '{}')",
    [p.id, [p.pkg], p.image, id],
  );
}
const post = async (url: string, payload: object): Promise<unknown> =>
  (await app.inject({ method: 'POST', url, payload })).json();
const bot = (await post('/api/bots', { name: 'Mira', role: 'engineer' })) as BotView;
const m = (await post('/api/missions', {
  goal: 'Baue eine kleine Modellrakete, die mindestens 800 m hoch fliegt, mit Bauplan und einem Kontrolllicht im Elektronikfach',
  botIds: [bot.id],
  criteria: [
    { field: 'apogee_m', min: 800, note: 'sie fliegt hoch genug' },
    { field: 'checks_failed', max: 0, note: 'jedes Maß stimmt' },
    { field: 'design_ok', equals: 'true', note: 'die Platine ist richtig' },
  ],
  maxTasks: 8,
})) as MissionView;
let v = await rt.missions.get(m.id, null);
for (let i = 0; i < 40 && v?.status === 'running'; i++) {
  await rt.chats.engine.idle(m.chatId);
  await rt.tasks.settleAll();
  await rt.chats.engine.tick();
  v = await rt.missions.get(m.id, null);
}
await rt.chats.engine.idle(m.chatId);
const chosen = await rt.jobTools.list(null, m.chatId, bot.id);
const good =
  v?.verdict === 'verified' &&
  api.refused.length === 0 &&
  model.refused[0]?.includes('was not chosen') === true &&
  chosen.length === NEEDS.length &&
  chosen.every((c) => c.proven);
console.log(`\nMission ${v?.status}, ${v?.verdict}`);
for (const c of v?.criteria ?? [])
  console.log(`  ${c.field}: ${String(c.actual)} (${c.expected}) ${c.status}`);
for (const c of chosen)
  console.log(`  ${c.need}: ${c.name}, ${c.proven ? 'proven' : 'NOT proven'}`);
console.log(`REFUSED BY THE API ${api.refused.length}`, api.refused.slice(0, 5));
console.log(good ? 'STAGED JOB GOOD' : 'STAGED JOB BAD');
const at = process.argv.indexOf('--serve');
if (at > 0) {
  await app.listen({ port: Number(process.argv[at + 1] ?? 8799), host: '127.0.0.1' });
  console.log(`Open: http://127.0.0.1:${process.argv[at + 1] ?? 8799}/#/chat/${m.chatId}`);
} else {
  await app.close();
  await rt.close();
  // Last, once nothing opens a result on the bot's desk any more: that would start it again.
  await new Promise((r) => setTimeout(r, 5000));
  await rt.computers?.destroy(bot.id);
  await pool.end();
  process.exit(good ? 0 : 1);
}
