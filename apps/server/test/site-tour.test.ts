import { describe, expect, it } from 'vitest';
import { SiteTour } from '../src/computer/site-tour.ts';

interface Job {
  code: string;
  open?: string;
  tab?: string;
}

/** A browser that writes down which pages it was shown with what. */
function browser(answer: (job: Job) => object = () => ({})) {
  const shown: Job[] = [];
  const pc = {
    exec: async () => ({ output: '' }),
    readBytes: async () => Buffer.alloc(0),
    show: async () => undefined,
    reading: async (_bot: string, command: string) => {
      const job = JSON.parse(
        Buffer.from(command.split(' ').at(-1) ?? '', 'base64').toString('utf8'),
      ) as Job;
      if (job.code === '({})') return '{"tab":"front"}';
      shown.push(job);
      await new Promise((ok) => setTimeout(ok, 5));
      return JSON.stringify(answer(job));
    },
  };
  return { pc, shown };
}

describe('the tour of the real sites', () => {
  it('opens the sites themselves in the tab in front, and stays for what was found there', async () => {
    const b = browser();
    const tour = new SiteTour(b.pc, 'b');
    await tour.ready();
    tour.reading(['https://a.example/', 'https://z.example/']);
    await new Promise((ok) => setTimeout(ok, 1));
    tour.took('https://b.example/', [{ find: 'one' }]);
    tour.took('https://a.example/', [{ find: 'The disc is 278 mm.' }]);
    await tour.done();
    expect(b.shown.map((j) => j.open)).toEqual([
      'https://a.example/',
      undefined,
      'https://b.example/',
    ]);
    expect(b.shown.every((j) => j.tab === 'front')).toBe(true);
    expect(b.shown[1]?.code).toContain('The disc is 278 mm.');
  });

  it('opens nothing more once the person took the page over', async () => {
    const b = browser(() => ({ taken: true }));
    const tour = new SiteTour(b.pc, 'b');
    await tour.ready();
    tour.took('https://a.example/', [{ find: 'x' }]);
    tour.took('https://b.example/', [{ find: 'y' }]);
    await tour.done();
    expect(b.shown).toHaveLength(1);
  });
});
