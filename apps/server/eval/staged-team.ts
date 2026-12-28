/**
 * npx tsx eval/staged-team.ts [falcon|drone|data|bracket] [--serve]
 *
 * A whole team does one job without a model: what the bots say is written down, everything they
 * do is real. --serve leaves the server open afterwards, to look at the room in the app.
 */
import { builder, teamOf, type Kit } from './staged-team/crew.ts';
import * as bracket from './staged-team/bracket.ts';
import * as data from './staged-team/data.ts';
import * as drone from './staged-team/drone.ts';
import * as falcon from './staged-team/falcon.ts';
import { strictModel } from './staged-team/strict-api.ts';
import { Cast, openStage, perform, say, type Stage } from './staged-team/stage.ts';

const cast = new Cast();
const open: { stage?: Stage } = {};
const on = () => open.stage as Stage;
const jobs = { falcon, drone, data, bracket };
const what =
  jobs[process.argv.find((a): a is keyof typeof jobs => Object.hasOwn(jobs, a)) ?? 'falcon'];
if (what === data) {
  cast.add('Nina', data.nina());
} else if (what === bracket) {
  cast.add('Ines', bracket.ines());
  cast.add('Timo', bracket.timo(on));
} else if (what === drone) {
  cast.add('Mira', drone.mira());
  cast.add('Oskar', drone.oskar());
} else {
  cast.add('Ines', falcon.research('Ines'));
  cast.add('Tove', falcon.research('Tove'));
  cast.add('Juno', falcon.dossier());
}
const kit: Kit | null = 'KIT' in what ? what.KIT : null;
if (kit) for (const n of Object.keys(teamOf(kit.sketch))) cast.add(n, builder(kit, n, on));
const api = await strictModel(cast);
const stage = await openStage(cast, Number(process.env.STAGE_PORT ?? 8799), api.agent);
open.stage = stage;
const out = await perform(stage, cast, what.lead(), what.person, 100);
const sketch = await stage.rt.sketches.state(out.chatId);
const files = (await stage.rt.chats.store.messages(out.chatId)).flatMap((m) =>
  m.card?.kind === 'file' ? [m.card.name] : [],
);
const contracts = new Map<string, string>();
for (const m of await stage.rt.chats.store.messages(out.chatId))
  if (m.card?.kind === 'contract')
    contracts.set(
      m.card.contractId,
      m.card.status === 'met' ? '' : `${m.card.botName}: ${m.card.status}`,
    );
const unmet = [...contracts.values()].filter(Boolean);
say('CONTRACTS NOT MET', unmet.length, unmet);
say('REFUSED', cast.refused.length);
say('REFUSED BY THE API', api.refused.length, api.refused);
say('THOUGHTS SENT BACK', `${api.thoughts.kept} of ${api.thoughts.steps}`);
if (process.env.FLAKY) say('FAULTS', JSON.stringify(api.faults));
if (process.env.LOOSE) say('CARELESS INPUTS', api.thoughts.loose);
const { rows: bill } = await stage.rt.usage.pool.query(
  'SELECT count(*) AS calls, round(sum(usd), 2) AS usd, sum(cached_tokens) AS cached, sum(input_tokens) AS input, sum(output_tokens) AS output FROM model_usage',
);
say('BILL AT SONNET PRICES, 500 tokens of thinking a step', bill[0]);
say('STALLS', out.stalls.length, out.stalls);
say('CARDS', out.cards, 'MODEL CALLS', cast.calls);
say('SKETCH', JSON.stringify(sketch));
say('FILES', files);
const good =
  out.finished &&
  !out.stalls.length &&
  !unmet.length &&
  !api.refused.length &&
  (kit
    ? sketch?.real === sketch?.toBuild && files.includes('buildplan.pdf')
    : files.includes(what === bracket ? 'halterung.step' : 'kosten.png'));
say(good ? 'STAGED TEAM GOOD' : 'STAGED TEAM BAD');
if (!process.argv.includes('--serve')) {
  await stage.app.close();
  await stage.rt.close();
  process.exit(good ? 0 : 1);
}
