import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import type { AgentMessage, AgentModel, Block, TurnResult } from '../src/chat/model.ts';
import { loadConfig } from '../src/config.ts';
import { choiceProblem, JobTools, ToolNeed, type VIA } from '../src/lab/job-tools.ts';
import { instrumentId } from '../src/lab/instruments.ts';
import type { MissionView } from '../src/missions/missions.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { choose } from './choose.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

const need = (what: string, chosen: string, ...cands: [string, (typeof VIA)[number]][]): ToolNeed =>
  ToolNeed.parse({
    need: what,
    candidates: cands.map(([id, via]) => ({
      id,
      name: id.toUpperCase(),
      via,
      fits: 'It does this kind of work.',
      weak: 'It is slow for this one.',
    })),
    chosen,
    why: 'It fits this very job better than the other.',
  });

describe('what counts as a choice', () => {
  const engines = new Set(['hobby_rocket', 'rocket_cad']);
  it('wants a real comparison, with something from outside', () => {
    const flight = 'How high the rocket flies';
    const of = (n: ToolNeed) => choiceProblem(n, engines);
    expect(of(need(flight, 'octave', ['octave', 'instrument'], ['hobby_rocket', 'lab']))).toBe('');
    expect(
      of(need(flight, 'hobby_rocket', ['octave', 'instrument'], ['hobby_rocket', 'lab'])),
    ).toBe('');
    expect(
      of(need(flight, 'hobby_rocket', ['hobby_rocket', 'lab'], ['rocket_cad', 'lab'])),
    ).toMatch(/outside/);
    expect(of(need(flight, 'octave', ['octave', 'instrument'], ['magic', 'lab']))).toMatch(
      /no lab engine/,
    );
    expect(of(need(flight, 'scilab', ['octave', 'instrument'], ['hobby_rocket', 'lab']))).toMatch(
      /not among/,
    );
    expect(of(need(flight, 'octave', ['octave', 'instrument'], ['Octave', 'computer']))).toMatch(
      /twice/,
    );
  });

  it('finds a program again however its name was written', () => {
    const n = ToolNeed.parse({
      need: 'Whether the bracket holds two kilograms',
      candidates: [
        {
          id: 'CalculiX-CCX',
          name: 'CalculiX',
          via: 'instrument',
          fits: 'x '.repeat(300),
          weak: 'No own mesher here.',
        },
        {
          id: 'structural_fem',
          name: 'FEM',
          via: 'lab',
          fits: 'It is ready to run.',
          weak: 'One solver alone.',
        },
      ],
      chosen: 'calculix',
      why: 'It is the solver the field trusts for this.',
    });
    expect(n.chosen).toBe('calculix_ccx');
    expect(n.candidates[0]).toMatchObject({ id: 'calculix_ccx' });
    expect(n.candidates[0]!.fits.length).toBeLessThanOrEqual(300);
    expect(choiceProblem(n, new Set(['structural_fem']))).toBe('');
    expect(instrumentId('Quantum-ESPRESSO')).toBe('quantum_espresso');
    expect(instrumentId(undefined)).toBe('');
  });
});

/** Runs an engine out of habit, then compares only engines, then chooses properly. */
class HabitBot implements AgentModel {
  readonly name = 'habit';
  said: string[] = [];
  async turn(req: { messages: AgentMessage[] }): Promise<TurnResult> {
    const said = req.messages.flatMap((m) =>
      m.role === 'user' && Array.isArray(m.content)
        ? m.content.map((r) => JSON.stringify(r.content))
        : [],
    );
    if (said.length > this.said.length) this.said = said;
    const run: Block = {
      type: 'tool_use',
      id: `r${said.length}`,
      name: 'run_simulation',
      input: { engine: 'fcc_crystal', params: { element: 'Cu' }, question: 'Copper' },
    };
    const lazy = structuredClone(choose('fcc_crystal')) as Block & { input: { needs: ToolNeed[] } };
    lazy.input.needs[0]!.candidates[1] = {
      ...lazy.input.needs[0]!.candidates[1]!,
      id: 'molecule',
      via: 'lab',
    };
    const steps: Block[] = [run, lazy, choose('fcc_crystal'), run];
    const next = this.said.length > said.length ? undefined : steps[said.length];
    return {
      content: next ? [next] : [{ type: 'text', text: '[PASS]' }],
      stop: next ? 'tool_use' : 'end',
      model: this.name,
      usage: { inputTokens: 0, outputTokens: 0 },
    };
  }
}

describe('the tools of a job (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  let pool: pg.Pool;
  let dir: string;
  let bot: BotView;
  let chatId: string;
  const model = new HabitBot();
  beforeAll(async () => {
    await resetTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'reality-job-tools-'));
    const config = loadConfig({ AUTH: 'off', DATABASE_URL: TEST_DATABASE_URL, ARTIFACT_DIR: dir });
    rt = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      synthesizer: null,
      chatModel: model,
      log: { error: () => {} },
    });
    app = buildApp(config, rt);
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    const post = async (url: string, payload: object) =>
      (await app.inject({ method: 'POST', url, payload })).json();
    bot = (await post('/api/bots', { name: 'Mira', role: 'engineer' })) as BotView;
    const m = (await post('/api/missions', {
      goal: 'Say how stiff copper is',
      botIds: [bot.id],
    })) as MissionView;
    chatId = m.chatId;
    await rt.chats.engine.idle(chatId);
  }, 90_000);
  afterAll(async () => {
    await rt.tasks.settleAll();
    await app.close();
    await rt.close();
    await pool.end();
    await rm(dir, { recursive: true, force: true });
  });

  it('refuses an engine taken out of habit, and runs it once it was compared and chosen', async () => {
    expect(model.said[0]).toContain('was not chosen for this job');
    expect(model.said[1]).toContain('only engines that ship');
    expect(model.said[2]).toContain('Chosen for this job');
    expect(model.said[3]).toContain('Started lab task');
    const cards = (await rt.chats.store.messages(chatId)).flatMap((m) => (m.card ? [m.card] : []));
    expect(cards.filter((c) => c.kind === 'tools')).toMatchObject([
      { choices: [{ chosen: 'fcc_crystal', via: 'lab', others: [{ name: 'GNU Octave' }] }] },
    ]);
  });

  it('reads from the records whether a chosen program was proven, wherever it runs', async () => {
    const tools = new JobTools({ pool, hasLibrary: async (id) => id === 'rdkit' });
    const lab: [string, 'lab'] = ['hobby_rocket', 'lab'];
    await tools.drop(chatId, bot.id, ['WHAT FCC_CRYSTAL DOES, FOR THIS JOB']);
    await tools.choose(
      chatId,
      bot.id,
      need('How high it flies', 'octave', ['octave', 'instrument'], lab),
    );
    await tools.choose(
      chatId,
      bot.id,
      need('The shell in 3D', 'cadquery', ['cadquery', 'computer'], lab),
    );
    await tools.choose(
      chatId,
      bot.id,
      need('The drawing sheets', 'sheets', ['sheets', 'computer'], lab),
    );
    await tools.choose(
      chatId,
      bot.id,
      need('The molecule of the fuel', 'rdkit', ['rdkit', 'library'], lab),
    );
    const proven = async () =>
      Object.fromEntries((await tools.list(null, chatId, bot.id)).map((c) => [c.id, c.proven]));
    expect(await proven()).toEqual({ octave: false, cadquery: false, sheets: false, rdkit: true });
    await pool.query(
      `INSERT INTO instruments (owner_key, id, author_bot, packages, pins, image, image_id, bytes, purpose, status)
       VALUES ('', 'octave', 'x', '{octave}', '{octave}', 'x', 'x', 1, 'flight', 'fetched')`,
    );
    await pool.query(
      `INSERT INTO instrument_offers (owner_key, id, quantity, name, basis, program, source, status)
       VALUES ('', 'octave', 'apogee_m', 'Octave', 'x', 'x', 'bot', 'passed')`,
    );
    await pool.query(
      `INSERT INTO bot_equipment (bot_id, kind, manager, name, status) VALUES ($1, 'package', 'pip', 'CadQuery', 'ready')`,
      [bot.id],
    );
    await pool.query(
      `INSERT INTO bot_tools (bot_id, name, description, input_schema, command) VALUES ($1, 'sheets', 'x', '{}', 'x')`,
      [bot.id],
    );
    expect(await proven()).toEqual({ octave: true, cadquery: true, sheets: true, rdkit: true });
    // Chosen again for the same need: the new one stands, unproven until it is.
    await tools.choose(
      chatId,
      bot.id,
      need('How high it flies', 'scilab', ['scilab', 'instrument'], lab),
    );
    expect(await proven()).toMatchObject({ scilab: false });
    expect(await tools.chose(chatId, 'hobby_rocket')).toBe(false);
  });
});
