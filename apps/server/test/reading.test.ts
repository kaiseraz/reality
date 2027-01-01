import { Script } from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  showCommand,
  showSheetsCommand,
  skimCommand,
  tourCommand,
} from '../src/computer/reading.ts';

const job = (command: string) =>
  JSON.parse(Buffer.from(command.split(' ').at(-1) ?? '', 'base64').toString('utf8'));

describe('the reading that the person sees', () => {
  it('is a call the page can run, whatever a place holds', () => {
    const find = "it's `quoted` ${x} </script> \u2028 ü";
    const show = job(showCommand('https://a.example/', [{ find, best: true }]));
    for (const { code } of [
      show,
      job(skimCommand('https://a.example/')),
      job(showSheetsCommand('/tmp/a.html', 2, 1)),
      job(tourCommand('t', undefined, [{ find, src: 'https://a.example/a.png' }])),
    ])
      // It compiles, and it is the call itself that fails without a page, not the script.
      expect(() => new Script(code).runInNewContext({ setTimeout })).toThrow(/document/);
    expect(show.code).toContain(JSON.stringify(find));
    expect(show.url).toBe('https://a.example/');
    expect(job(showSheetsCommand('/tmp/a.html', 2, 1)).open).toBe('file:///tmp/a.html');
  });
});
