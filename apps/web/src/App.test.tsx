import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('App', () => {
  it('warns visibly when the fake planner is active', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === '/api/health'
          ? Response.json({
              status: 'ok',
              configured: { database: true, llm: false },
              planner: 'fake',
            })
          : Response.json([]),
      ),
    );
    render(<App />);
    expect((await screen.findByRole('status')).textContent).toMatch(/fake planner/i);
  });

  it('reports an unreachable server instead of faking status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('connection refused');
      }),
    );
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toContain('connection refused');
  });
});

describe('task composer', () => {
  it('chooses the project at the input before the first words; a failed send keeps the draft', async () => {
    const { fireEvent } = await import('@testing-library/react');
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push(`${init?.method ?? 'GET'} ${url}`);
        if (url === '/api/folders/available') return Response.json({ available: true });
        if (url === '/api/folders/recent')
          return Response.json({
            folders: [
              { path: 'C:\\proj', name: 'proj', chats: 2, usedAt: '', exists: true },
              { path: 'C:\\gone', name: 'gone', chats: 1, usedAt: '', exists: false },
            ],
          });
        if (init?.method === 'POST') return new Response('{}', { status: 502 });
        return url === '/api/health'
          ? Response.json({
              status: 'ok',
              configured: { database: true, llm: true },
              planner: 'anthropic',
            })
          : Response.json([]);
      }),
    );
    render(<App />);
    // A new project until one is chosen; a recent one is picked from the input itself.
    fireEvent.click(await screen.findByRole('button', { name: /new project/i }));
    // The recent folders come from the server a moment after the menu opens.
    expect(
      ((await screen.findByRole('menuitemradio', { name: /gone/ })) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^proj/ }));
    expect(screen.getByRole('button', { name: /^proj/ })).toBeTruthy();
    const box = screen.getByLabelText(/what do you want/i);
    fireEvent.change(box, { target: { value: 'Analyse my data' } });
    // No dialog after the words: the message goes straight out (and here the server refuses it).
    fireEvent.click(screen.getByRole('button', { name: 'Send to your lead' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not send/i);
    expect(screen.queryByRole('button', { name: 'Use this folder' })).toBeNull();
    expect((box as HTMLTextAreaElement).value).toBe('Analyse my data');
  });

  it('sends the first message at once where no folder can be chosen (a server, a member)', async () => {
    const { fireEvent } = await import('@testing-library/react');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/folders/available') return Response.json({ available: false });
        if (url === '/api/folders') return Response.json({ error: 'not_found' }, { status: 404 });
        if (init?.method === 'POST') return new Response('{}', { status: 502 });
        return url === '/api/health'
          ? Response.json({
              status: 'ok',
              configured: { database: true, llm: true },
              planner: 'anthropic',
            })
          : Response.json([]);
      }),
    );
    render(<App />);
    const box = screen.getByLabelText(/what do you want/i);
    fireEvent.change(box, { target: { value: 'Analyse my data' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send to your lead' }));
    // No folder dialog: the message goes straight out (and here the server refuses it).
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not send/i);
    expect(screen.queryByRole('button', { name: 'Use this folder' })).toBeNull();
    expect((box as HTMLTextAreaElement).value).toBe('Analyse my data');
  });
});
