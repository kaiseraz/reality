import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newPassword, TeamPage } from './TeamPage.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('newPassword', () => {
  it('is 16 characters without look-alikes, and differs each time', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const p = newPassword();
      expect(p).toMatch(/^[a-hjkmnp-zA-HJ-NP-Z2-9]{16}$/);
      seen.add(p);
    }
    expect(seen.size).toBe(200);
  });
});

describe('Accounts page', () => {
  it('gives an account a new password and shows it once', async () => {
    const calls: { url: string; body?: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        calls.push({ url, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
        const body = url.endsWith('/api/auth/users')
          ? [
              {
                id: 'u1',
                email: 'ada@example.com',
                role: 'member',
                createdAt: new Date().toISOString(),
              },
            ]
          : { ok: true };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      }),
    );
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<TeamPage />);
    fireEvent.click(await screen.findByRole('button', { name: /set a new password/i }));
    const shown = await screen.findByText(/^[a-zA-Z0-9]{16}$/);
    await waitFor(() => {
      const sent = calls.find((c) => c.url === '/api/auth/users/u1/password');
      expect(JSON.parse(sent?.body ?? '{}')).toEqual({ password: shown.textContent });
    });
    expect(screen.getByText(/shown once/i)).toBeTruthy();
  });
});
