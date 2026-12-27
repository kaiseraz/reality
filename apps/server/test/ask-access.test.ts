import { describe, expect, it } from 'vitest';
import type { ChatCard } from '@reality/schemas';
import { runTool, type ToolDeps } from '../src/chat/tools.ts';

/** A chat store and a computer, in memory: enough for the access tool. */
const setup = () => {
  const messages: { role: string; botId?: string | null; card?: ChatCard | null }[] = [];
  const deps = {
    store: {
      add: async (_chat: string, m: { role: string; botId?: string | null; card?: ChatCard }) => {
        messages.push(m);
        return { id: messages.length, ...m };
      },
      messages: async () => messages,
      cards: async (_c: string, ...kinds: string[]) =>
        messages.filter((m) => kinds.includes(m.card?.kind ?? '')),
    },
    computers: { allowed: async () => [] as string[] },
  } as unknown as ToolDeps;
  const ctx = {
    chat: { id: 'c1', ownerId: null } as never,
    bot: { id: 'b1', name: 'Hanna', autonomy: 'balanced' as const },
    team: [],
    chatSample: null,
  };
  const ask = (domain: string) =>
    runTool(deps, ctx, 'ask_access', { domain, reason: 'the MOSFET datasheet' });
  return { messages, ask };
};

describe('asking for web access', () => {
  it('does not make the bot wait: it goes on with what does not need the site', async () => {
    const { ask } = setup();
    const out = await ask('infineon.com');
    // A waiting outcome ended the turn and kept the bot from carrying on by itself: a team stood
    // still for eighteen minutes on one such card.
    expect(out.waiting).toBeFalsy();
    expect(out.text).toMatch(/Do not wait for it: go on now/);
  });

  it('puts one card up for a domain, however often the bot asks', async () => {
    const { messages, ask } = setup();
    await ask('ww1.microchip.com');
    const again = await ask('ww1.microchip.com');
    await ask('infineon.com');
    const cards = messages.filter((m) => m.card?.kind === 'access');
    expect(cards.map((m) => (m.card as { domain: string }).domain)).toEqual([
      'ww1.microchip.com',
      'infineon.com',
    ]);
    expect(again.text).toMatch(/already asked/);
  });
});
