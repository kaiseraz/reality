import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalHandStatus } from './api.ts';
import { LocalHandCard } from './LocalHandCard.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TOTAL = 3_429_088_299;
const status = (s: Partial<LocalHandStatus>): LocalHandStatus => ({
  state: 'missing',
  on: false,
  bytes: 0,
  total: TOTAL,
  ...s,
});

/** The server answers with these in turn; the last one stays. */
function serve(...answers: (LocalHandStatus | null)[]) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    const a = answers.length > 1 ? answers.shift() : answers[0];
    return new Response(JSON.stringify(a ?? null), {
      headers: { 'content-type': 'application/json' },
    });
  });
  return asked;
}

describe('the switch for free clicking', () => {
  it('says how much it fetches before it does, and shows how far it is', async () => {
    const asked = serve(status({}), status({ state: 'loading', on: true, bytes: TOTAL / 2 }));
    render(<LocalHandCard />);
    expect(await screen.findByText(/One download of 3.4 GB/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect((await screen.findByRole('progressbar')).getAttribute('aria-valuenow')).toBe('50');
    expect(asked).toContain('POST /api/local-hand/on');
  });

  it('turns off what is on', async () => {
    const asked = serve(status({ state: 'ready', on: true }), status({ state: 'ready' }));
    render(<LocalHandCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeTruthy();
    expect(asked).toContain('POST /api/local-hand/off');
  });

  it('says what went wrong, and is not there where it cannot work', async () => {
    serve(status({ error: 'The download arrived damaged. Please try again.' }));
    render(<LocalHandCard />);
    expect((await screen.findByRole('alert')).textContent).toContain('damaged');
    cleanup();
    serve(status({ state: 'unsupported' }));
    const { container } = render(<LocalHandCard />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe('');
  });
});
