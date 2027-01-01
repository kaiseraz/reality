import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  emptyDrawings,
  fetchCommand,
  fetchedText,
  lookCommand,
  pageName,
  stepResult,
} from '../src/computer/documents.ts';
import { runTool, type ToolDeps } from '../src/chat/tools.ts';
import type { Fetched, Looked } from '../src/computer/documents.ts';

describe('documents a bot opens', () => {
  it('keeps an address and a path inside their quotes', () => {
    const c = fetchCommand(`https://maker.example/a.pdf?x='$(reboot)'`);
    expect(c).toMatch(/python3 \/tmp\/reality-doc\.py 'fetch' /);
    expect(c.slice(c.indexOf("'fetch'"))).toContain(
      `'https://maker.example/a.pdf?x='"'"'$(reboot)'"'"''`,
    );
    expect(pageName('https://www.maker.example/ds/Merlin-1D.pdf')).toBe(
      'maker-example-ds-merlin-1d',
    );
    expect(pageName(`https://a.example/${'x'.repeat(300)}`).length).toBeLessThanOrEqual(90);
  });

  it('refuses a look at nothing, before anything runs', () => {
    expect(() => lookCommand({})).toThrow(/path/);
    expect(() => lookCommand({ path: 'a.pdf', page: 0 })).toThrow(/count from 1/);
    expect(() => lookCommand({ path: 'a.pdf', part: [0.5, 0, 0.5, 1] })).toThrow(/fractions/);
    expect(() => lookCommand({ path: 'a.pdf', part: [0, 0, 100, 100] })).toThrow(/fractions/);
    expect(lookCommand({ path: 'a.pdf', page: 2, part: [0, 0, 0.5, 1] })).toMatch(
      /'look' 'a\.pdf' '2' '0,0,0\.5,1'$/,
    );
  });

  it('says where the rest is and which pages are drawings', () => {
    const t = fetchedText(
      'https://maker.example/g.pdf',
      { kind: 'pdf', path: '/p.pdf', text: '/p.txt', pages: 9, chars: 500, bytes: 1e6, drawn: [3] },
      'The beginning',
    );
    expect(t).toContain('PDF of 9 pages');
    expect(t).toContain('without text: page 3');
    expect(t).toContain('The beginning only; the rest is in /p.txt');
    expect(stepResult<Looked>('a warning\n{"why":"no"}\n')).toEqual({ why: 'no' });
    expect(stepResult('Traceback')).toBeUndefined();
  });

  it('says which sheet has dimensions round nothing, and is silent when it cannot tell', async () => {
    const ran: string[] = [];
    const pc = (output: string) => ({
      exec: async (_: string, command: string) => (ran.push(command), { output }),
    });
    const sheets = pc('{"empty": {"/p/plan.pdf": [2, 3], "/p/ok.pdf": []}}');
    const said = await emptyDrawings(sheets, 'b', ['/p/plan.pdf', '/p/ok.pdf', '/p/parts.csv']);
    expect(said).toContain('plan.pdf, page 2, 3: dimensions are there, but no outline');
    expect(ran[0]).toMatch(/'drawings' '\/p\/plan\.pdf' '\/p\/ok\.pdf'$/);
    expect(await emptyDrawings(pc('Traceback'), 'b', ['/p/plan.pdf'])).toBe('');
    expect(await emptyDrawings(sheets, 'b', ['/p/parts.csv'])).toBe('');
    expect(ran).toHaveLength(2);
  });

  /** A computer whose browser shows this and whose document step answers that. */
  const computer = (page: { text: string; blocked?: string } | Error, doc: Fetched | Looked) => {
    const ran: string[] = [];
    const shown: string[] = [];
    const kept: [string, string][] = [];
    const deps = {
      computers: {
        browse: async (_: string, url: string) => {
          if (page instanceof Error) throw page;
          return { title: 'T', url, ...page };
        },
        exec: async (_: string, command: string) => {
          ran.push(command);
          return { output: JSON.stringify(doc), exitCode: 0, blocked: [] };
        },
        reading: async (_: string, command: string) => (shown.push(command), ''),
        readBytes: async (_: string, path: string) =>
          path.endsWith('.gz') ? gzipSync('DATA') : Buffer.from('DATA'),
        writeFile: async (_: string, path: string, text: string) => void kept.push([path, text]),
      },
      store: { add: async () => ({ id: 1 }) },
    } as unknown as ToolDeps;
    const ctx = {
      chat: { id: 'c', ownerId: null },
      bot: { id: 'b', name: 'Ines' },
      team: [],
      chatSample: null,
    } as unknown as Parameters<typeof runTool>[1];
    return {
      ran,
      shown,
      kept,
      call: (n: string, i: Record<string, unknown>) => runTool(deps, ctx, n, i),
    };
  };

  it('reads a PDF the browser shows without a word', async () => {
    const pc = computer(
      { text: '' },
      { kind: 'pdf', path: '/p.pdf', text: '/p.txt', pages: 2, chars: 4, bytes: 10, drawn: [] },
    );
    const out = await pc.call('computer_browse', { url: 'https://maker.example/ds.pdf' });
    expect(out.isError).toBeFalsy();
    expect(out.text).toContain('PDF of 2 pages');
    expect(out.text).toContain('DATA');
  });

  it('leaves a page as it is, a closed site closed, and keeps a long page whole', async () => {
    const short = computer({ text: 'word '.repeat(100) }, { kind: 'page' });
    expect((await short.call('computer_browse', { url: 'https://a.example/x' })).text).toContain(
      'for study',
    );
    expect(short.kept[0]?.[0]).toBe('/home/gem/library/pages/a-example-x.md');
    const closed = computer({ text: '', blocked: 'maker.example' }, { kind: 'pdf' });
    const no = await closed.call('computer_browse', { url: 'https://maker.example/ds.pdf' });
    expect(no.isError).toBe(true);
    expect(no.text).toContain('ask_access');
    expect([...short.ran, ...closed.ran]).toEqual([]);
    const long = computer({ text: 'x'.repeat(30_000) }, { kind: 'page' });
    const page = await long.call('computer_browse', { url: 'https://a.example/long' });
    expect(page.text).toContain('8000 of 30000 characters');
    expect(long.kept[0]?.[1]).toHaveLength(30_000);
  });

  it('reads the whole page for the question, frames it, and opens the data sheet only when needed', async () => {
    const rest = 'The weather was fine that day.\n\n'.repeat(300);
    const page = (answer: string) =>
      `${rest}## Ratings\n\n${answer}\n\n[Data sheet](/ds/motor.pdf) and [Shop](/shop)`;
    const ask = { url: 'https://maker.example/motor', look_for: 'rated torque' };
    const sheet: Fetched = { kind: 'pdf', path: '/p.pdf', text: '/p.txt', pages: 2, chars: 4 };
    const said = computer({ text: page('The rated torque is 0.42 Nm.') }, sheet);
    const out = (await said.call('computer_browse', ask)).text;
    expect(out).toContain('[Ratings] The rated torque is 0.42 Nm.');
    expect(out).toContain('Data sheet <https://maker.example/ds/motor.pdf>');
    expect(out).not.toContain('/shop');
    expect(said.ran).toEqual([]);
    expect(said.shown).toHaveLength(1);
    const silent = computer({ text: page('Its torque is high.') }, sheet);
    await silent.call('computer_browse', ask);
    expect(silent.ran).toHaveLength(1);
  });

  it('shows a drawing as a picture', async () => {
    const pc = computer(
      { text: '' },
      { picture: '/tmp/l.jpg', pages: 3, width: 1568, height: 1109 },
    );
    const out = await pc.call('look_at', { path: 'd.pdf', page: 2 });
    expect(out.image).toBe(Buffer.from('DATA').toString('base64'));
    expect(out.text).toContain('page 2 of 3');
    expect((await pc.call('look_at', { path: '' })).isError).toBe(true);
  });
});
