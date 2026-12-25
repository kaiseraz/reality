// Packs finished provebench bundles as the lab page's examples: samples/lab/<id>/<file>.gz and
// samples/lab/index.json. Refuses a bundle whose own checks did not all pass.
//   node samples/pack-lab.mjs <folder with bundles> [<another folder> ...]
// With --only <id> just that one example is packed and put in its place in the index, so a new
// example does not ask for every other bundle to be built again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'lab');
const DEMO = 'Shows what the lab can draw and check. It is not a design to build or fly.';

/** In the order the page lists them: [bundle, id, subject on the page, note, files to leave out]. */
const EXAMPLES = [
  ['lr1', 'lr-1-rocket', 'Rockets and engines', DEMO, ['model.step']],
  ['rocket-history', 'two-stage-rocket', 'Rockets and engines', DEMO, []],
  ['rocket-sketch', 'rocket-sketch', 'Sketches', DEMO, ['model.step']],
  ['compute_module', 'compute-module', 'Circuits and boards', '', []],
  ['flex_circuit', 'flex-circuit', 'Circuits and boards', '', []],
  ['circuits', 'circuits', 'Circuits and boards', '', []],
  ['bearing_block', 'bearing-block', 'Parts and assemblies', '', []],
  ['pivot_bracket', 'pivot-bracket', 'Parts and assemblies', '', []],
  ['rear_bracket', 'rear-bracket', 'Parts and assemblies', '', []],
  ['simulations', 'simulations', 'Physics', '', []],
  ['orbits', 'orbits', 'Physics', '', []],
  ['optics', 'optics', 'Physics', '', []],
  ['quantum', 'quantum', 'Physics', '', []],
  ['molecules', 'molecules', 'Chemistry', '', []],
  ['data', 'data', 'Data', '', []],
  ['metals_experiment', 'metals-experiment', 'Experiments', '', []],
];

const args = process.argv.slice(2);
const at = args.indexOf('--only');
const only = at < 0 ? null : args[at + 1];
const sources = args.filter((a, i) => a !== '--only' && i !== at + 1);
if (only && !EXAMPLES.some(([, id]) => id === only))
  throw new Error(`--only ${only}: no such example`);
const kept = only ? JSON.parse(readFileSync(join(OUT, 'index.json'), 'utf8')) : [];

const index = EXAMPLES.flatMap(([bundle, id, kind, note, skip]) => {
  if (only && id !== only) {
    const was = kept.find((e) => e.id === id);
    return was ? [was] : [];
  }
  const dir = sources.map((s) => join(s, bundle)).find((d) => existsSync(join(d, 'scene.json')));
  if (!dir) throw new Error(`${bundle}: no bundle in ${sources.join(', ') || '(no folder given)'}`);
  const scene = JSON.parse(readFileSync(join(dir, 'scene.json'), 'utf8'));
  const { passed, failed, mismatch, unconfirmed } = scene.checks.summary;
  if (failed || mismatch || unconfirmed || !passed)
    throw new Error(`${bundle}: not all checks passed`);

  // The build plan's sheets are in its PDF; the viewer does not read them one by one.
  const left = (name) => skip.includes(name) || /^buildplan_\d+\.svg$/.test(name);
  if (scene.files.step && left(scene.files.step)) delete scene.files.step;
  scene.files.extra = scene.files.extra?.filter((x) => !left(x.file));
  if (scene.buildplan) delete scene.buildplan.sheets;

  const { glb, step, checks, extra = [] } = scene.files;
  const names = [glb, step, checks, ...extra.map((x) => x.file)].filter(Boolean);
  mkdirSync(join(OUT, id), { recursive: true });
  const pack = (name, body) => {
    writeFileSync(join(OUT, id, `${name}.gz`), gzipSync(body, { level: 9 }));
    return { name, sizeBytes: body.length };
  };
  const files = [
    pack('scene.json', Buffer.from(JSON.stringify(scene))),
    ...[...new Set(names)].map((name) => pack(name, readFileSync(join(dir, name)))),
  ];
  return [
    {
      id,
      kind,
      title: scene.title,
      description: scene.description ?? '',
      note,
      checks: passed,
      files,
    },
  ];
});
writeFileSync(join(OUT, 'index.json'), JSON.stringify(index, null, 2) + '\n');
console.log(`${index.length} examples${only ? ` (${only} packed again)` : ''}`);
