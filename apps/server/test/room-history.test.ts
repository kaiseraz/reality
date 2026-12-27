import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatCard } from '@reality/schemas';
import { ChatStore } from '../src/chat/store.ts';
import { migrate } from '../src/db/migrate.ts';
import { resetTestDatabase, TEST_DATABASE_URL } from './db.ts';

describe('a room with hundreds of messages (database)', () => {
  let pool: pg.Pool;
  let store: ChatStore;
  let chat = '';
  const ada = randomUUID();
  const ben = randomUUID();

  beforeAll(async () => {
    await resetTestDatabase();
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL });
    await migrate(pool);
    store = new ChatStore(pool);
    await pool.query(
      `INSERT INTO bots (id, name, role, color) VALUES ($1, 'Ada', 'engineer', 'blue'), ($2, 'Ben', 'engineer', 'red')`,
      [ada, ben],
    );
    chat = (await store.create(null, 'group', 'Room', [ada, ben])).id;
    const card = (botId: string, c: unknown) =>
      store.add(chat, { role: 'card', botId, card: c as ChatCard });
    await store.add(chat, { role: 'user', text: 'Build me a drone.' });
    await card(ada, { kind: 'team', status: 'hired', goal: 'g', members: [] });
    await card(ben, { kind: 'question', status: 'open', question: 'Which size?', options: [] });
    await card(ada, { kind: 'result', lines: ['mine'] });
    await card(ben, { kind: 'result', lines: ['not mine'] });
    for (let i = 0; i < 260; i++)
      await card(i % 20 ? ben : ada, { kind: 'code', purpose: `command ${i}` });
    await store.add(chat, { role: 'bot', botId: ben, text: 'Still at it.' });
  }, 60_000);
  afterAll(async () => {
    await pool.end();
  });

  it('keeps what was said, asked and agreed in the room the person sees', async () => {
    const seen = await store.history(chat);
    expect(seen[0]?.text).toBe('Build me a drone.');
    expect(seen.map((m) => m.card?.kind)).toContain('team');
    expect(seen.map((m) => m.card?.kind)).toContain('question');
    expect(seen.filter((m) => m.card?.kind === 'code').length).toBeLessThan(200);
    expect(seen.map((m) => m.id)).toEqual(seen.map((m) => m.id).sort((a, b) => a - b));
  });

  it('finds a card and an open question however old they are', async () => {
    expect(await store.cards(chat, 'team')).toHaveLength(1);
    expect([...(await store.openCardBots(chat))]).toEqual([ben]);
  });

  it('gives a bot the request and its own results, not the commands of the others', async () => {
    const read = await store.readBy(chat, ada, 40, true);
    expect(read[0]?.text).toBe('Build me a drone.');
    expect(read.at(-1)?.text).toBe('Still at it.');
    expect(read.filter((m) => m.card?.kind === 'code').every((m) => m.botId === ada)).toBe(true);
    const results = read.filter((m) => m.card?.kind === 'result');
    expect(results.map((m) => m.botId)).toEqual([ada]);
    const all = await store.readBy(chat, ada, 40);
    expect(all.filter((m) => m.card?.kind === 'result')).toHaveLength(2);
  });
});
