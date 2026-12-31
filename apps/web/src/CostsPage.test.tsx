import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Spending } from './api.ts';
import { CostsPage, dollars, tokens } from './CostsPage.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const spent = (usd: number, calls = 1, unpriced = 0) => ({
  usd,
  calls,
  unpriced,
  inputTokens: 1200,
  cachedTokens: 800,
  outputTokens: 50,
});
const at = { firstAt: '2026-12-27T19:00:00Z', lastAt: '2026-12-27T20:05:00Z' };

const DATA: Spending = {
  total: spent(1.5, 9, 1),
  projects: [
    {
      kind: 'chat',
      id: 'c1',
      title: 'Falcon model',
      folder: 'C:/work/rocket',
      owner: 'ada@example.test',
      ...at,
      ...spent(1.2, 5),
      bots: [
        { name: 'Nova', ...spent(1, 4) },
        { name: null, ...spent(0.2) },
      ],
      models: [{ model: 'claude-haiku-5-5', ...spent(1.2, 5) }],
    },
    {
      kind: 'chat',
      id: 'c2',
      title: null,
      folder: null,
      owner: null,
      ...at,
      ...spent(0.1, 2),
      bots: [],
      models: [],
    },
    {
      kind: 'other',
      id: null,
      title: null,
      folder: null,
      owner: null,
      ...at,
      ...spent(0.2, 1),
      bots: [],
      models: [],
    },
    {
      kind: 'chat',
      id: 'c3',
      title: 'On Kimi',
      folder: null,
      owner: null,
      ...at,
      ...spent(0, 1, 1),
      bots: [],
      models: [],
    },
  ],
  users: [{ email: 'ada@example.test', projects: 1, ...spent(1.2, 5) }],
  unknownModels: ['kimi-k3'],
};

describe('how amounts read', () => {
  it('shows small amounts exactly enough', () => {
    expect([0, 0.00001, 0.0123, 0.5, 12.345].map(dollars)).toEqual([
      '$0.00',
      '< $0.0001',
      '$0.0123',
      '$0.5000',
      '$12.35',
    ]);
    expect([999, 1500, 5_600_000].map(tokens)).toEqual(['999', '1.5k', '5.60M']);
  });
});

describe('Costs page', () => {
  it('shows what each project cost, who spent it, and what has no price', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/local-hand') return Promise.resolve(new Response('null'));
        urls.push(url);
        return Promise.resolve(new Response(JSON.stringify(DATA), { status: 200 }));
      }),
    );
    const openChat = vi.fn();
    render(<CostsPage openChat={openChat} />);
    expect(await screen.findByText('$1.50')).toBeTruthy();
    // Two priced projects: the leftover calls and the one without a price are not averaged in.
    expect(screen.getByText('$0.6500')).toBeTruthy();
    expect(screen.getByText('Deleted since')).toBeTruthy();
    expect(screen.getByText('Not tied to a project')).toBeTruthy();
    expect(screen.getByText('unknown')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('kimi-k3');
    expect(screen.queryByText('Nova')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Falcon model/ }));
    expect(screen.getByText('Nova')).toBeTruthy();
    expect(screen.getByText('Planning and checks')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Open the chat/ }));
    expect(openChat).toHaveBeenCalledWith('c1');
    expect(urls[0]).toMatch(/^\/api\/usage\?from=/);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await vi.waitFor(() => expect(urls.at(-1)).toBe('/api/usage'));
  });
});
