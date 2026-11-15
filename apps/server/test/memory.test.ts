import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BotView } from '@reality/schemas';
import { buildApp } from '../src/app.ts';
import { lastingMemoryPrompt } from '../src/bots/memory.ts';
import { availableModels, loadConfig } from '../src/config.ts';
import { RuleBasedPlanner } from '../src/planner/rule-planner.ts';
import { createRuntime, type Runtime } from '../src/runtime.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

describe('the models a bot can be put on', () => {
  it('offers only what a configured key can answer', () => {
    expect(availableModels(loadConfig({ AUTH: 'off' }))).toEqual([]);
    const both = availableModels(
      loadConfig({ AUTH: 'off', KIMI_API_KEY: 'k', KIMI_MODEL: 'kimi-k3', ANTHROPIC_API_KEY: 'a' }),
    );
    expect(both.map((m) => m.id)).toEqual([
      'kimi:kimi-k3',
      'kimi:kimi-k3.1-pro',
      'anthropic:claude-opus-5-5',
      'anthropic:claude-sonnet-5-5',
      'anthropic:claude-haiku-5-5',
    ]);
    // Each carries the key of its own provider, and no other.
    expect(both.find((m) => m.id === 'kimi:kimi-k3')?.config).toMatchObject({
      provider: 'kimi',
      apiKey: 'k',
    });
  });
});

describe('what a bot reads of its memory', () => {
  it('puts the person first, then the team, its own notes, and this chat', () => {
    const text = lastingMemoryPrompt(
      [
        { id: 1, scope: 'team', text: 'The board is 4 layers.', byBot: null },
        { id: 2, scope: 'person', text: 'Wants answers in German.', byBot: null },
      ],
      [{ text: 'openEMS needs a fine mesh at the feed.' }],
      ['Deadline is Friday.'],
    );
    expect(text.indexOf('Wants answers in German.')).toBeLessThan(text.indexOf('4 layers'));
    expect(text.indexOf('4 layers')).toBeLessThan(text.indexOf('fine mesh'));
    expect(text.indexOf('fine mesh')).toBeLessThan(text.indexOf('Deadline is Friday.'));
    expect(lastingMemoryPrompt([], [], [])).toMatch(/empty/);
  });
});

describe('a bot that is yours: title, character, instructions, model, memory (database)', () => {
  let rt: Runtime;
  let app: FastifyInstance;
  let bot: BotView;

  beforeAll(async () => {
    await resetTestDatabase();
    const config = loadConfig({
      AUTH: 'off',
      DATABASE_URL: TEST_DATABASE_URL,
      COMPUTERS: 'off',
      PLANNER: 'rules',
      KIMI_API_KEY: 'test-key',
    });
    rt = await createRuntime(config, {
      planner: new RuleBasedPlanner(),
      analyst: null,
      chatModel: null,
      log: { error: () => {} },
    });
    app = buildApp(config, rt);
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await rt.close();
  });

  it('takes a job title in the person’s words and standing instructions', async () => {
    const made = await app.inject({
      method: 'POST',
      url: '/api/bots',
      payload: { name: 'Vera', role: 'researcher', title: 'Head of research' },
    });
    bot = made.json<BotView>();
    expect(bot).toMatchObject({ title: 'Head of research', model: null, instructions: '' });
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/bots/${bot.id}`,
      payload: {
        persona: 'Dry and exact.',
        instructions: 'Always answer in German. Cite every number.',
      },
    });
    expect(res.json<BotView>()).toMatchObject({
      title: 'Head of research',
      persona: 'Dry and exact.',
      instructions: 'Always answer in German. Cite every number.',
    });
  });

  it('is made by hand as a whole expert: profile, instructions, model and autonomy at once', async () => {
    const expertise = {
      field: 'RF engineer for 2.4 GHz antennas',
      methods: ['FDTD simulation with openEMS'],
      qualityBar: ['S11 below -10 dB across the band'],
      pitfalls: [],
      sanityChecks: [],
      tools: ['openEMS'],
    };
    const made = await app.inject({
      method: 'POST',
      url: '/api/bots',
      payload: {
        name: 'Nova',
        role: 'engineer',
        title: 'Antenna lead',
        persona: 'Dry and exact.',
        expertise,
        instructions: 'Cite every number.',
        model: 'kimi:kimi-k3',
        autonomy: 'autonomous',
      },
    });
    expect(made.statusCode).toBe(201);
    const nova = made.json<BotView>();
    expect(nova).toMatchObject({
      title: 'Antenna lead',
      expertise,
      instructions: 'Cite every number.',
      model: 'kimi:kimi-k3',
      autonomy: 'autonomous',
      // A bot made by hand equips itself like one the lead hired.
      onboarded: false,
    });
    // A model whose provider has no key is refused before anything is created.
    const refused = await app.inject({
      method: 'POST',
      url: '/api/bots',
      payload: { name: 'Ghost', role: 'analyst', model: 'anthropic:claude-opus-5-5' },
    });
    expect(refused.statusCode).toBe(422);
    const names = (await app.inject({ url: '/api/bots' })).json<BotView[]>().map((b) => b.name);
    expect(names).not.toContain('Ghost');
    // The person rewrites the profile later, or takes it away.
    const changed = await app.inject({
      method: 'PATCH',
      url: `/api/bots/${nova.id}`,
      payload: { expertise: { ...expertise, field: 'Antenna engineer' } },
    });
    expect(changed.json<BotView>().expertise?.field).toBe('Antenna engineer');
    const cleared = await app.inject({
      method: 'PATCH',
      url: `/api/bots/${nova.id}`,
      payload: { expertise: null },
    });
    expect(cleared.json<BotView>()).toMatchObject({ expertise: null, title: 'Antenna lead' });
  });

  it('can be put on a model of its own, but only one whose provider has a key', async () => {
    const offered = (await app.inject({ url: '/api/models' })).json<{ models: { id: string }[] }>();
    expect(offered.models.map((m) => m.id)).toContain('kimi:kimi-k3');
    const no = await app.inject({
      method: 'PATCH',
      url: `/api/bots/${bot.id}`,
      payload: { model: 'anthropic:claude-opus-5-5' },
    });
    expect(no.statusCode).toBe(422);
    const yes = await app.inject({
      method: 'PATCH',
      url: `/api/bots/${bot.id}`,
      payload: { model: 'kimi:kimi-k3' },
    });
    expect(yes.json<BotView>().model).toBe('kimi:kimi-k3');
    // Back to the model all bots run on; other settings stay as they are.
    const back = await app.inject({
      method: 'PATCH',
      url: `/api/bots/${bot.id}`,
      payload: { model: null },
    });
    expect(back.json<BotView>()).toMatchObject({ model: null, title: 'Head of research' });
  });

  it('keeps what the team learned on three levels, once each, and the person can take it back', async () => {
    const m = rt.teamMemory;
    await m.add(null, 'person', 'Wants answers in German.', bot.id);
    await m.add(null, 'person', '  wants answers in german. ', bot.id);
    await m.add(null, 'team', 'The board is 4 layers.', bot.id);
    await m.addOwn(bot.id, 'OpenAlex is faster with a mailto.');
    const notes = (await app.inject({ url: '/api/memory' })).json<{
      notes: { id: number; scope: string; text: string }[];
    }>().notes;
    expect(notes.map((n) => [n.scope, n.text])).toEqual([
      ['person', 'Wants answers in German.'],
      ['team', 'The board is 4 layers.'],
    ]);
    const detail = (await app.inject({ url: `/api/bots/${bot.id}` })).json<{
      notes: { id: number; text: string }[];
    }>();
    expect(detail.notes.map((n) => n.text)).toEqual(['OpenAlex is faster with a mailto.']);
    // Taking back: the note about the person, and the bot's own.
    const person = notes.find((n) => n.scope === 'person');
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/memory/${person?.id}` })).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'DELETE',
          url: `/api/bots/${bot.id}/notes/${detail.notes[0]?.id}`,
        })
      ).statusCode,
    ).toBe(200);
    expect((await m.list(null)).map((n) => n.scope)).toEqual(['team']);
    expect(await m.own(bot.id)).toEqual([]);
    // Another account's notes cannot be taken back from here.
    await m.add('someone-else', 'person', 'Private.', null);
    const theirs = (await m.list('someone-else'))[0];
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/memory/${theirs?.id}` })).statusCode,
    ).toBe(404);
  });
});
