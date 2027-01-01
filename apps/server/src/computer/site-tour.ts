import type { CrawlComputer } from './crawl.ts';
import { pageName, sheetsCommand, stepResult, type Sheets } from './documents.ts';
import { sheetsTourCommand, tabCommand, tourCommand, type TourPlace } from './reading.ts';

/**
 * While many pages are read at once behind it, the bot's browser opens the real sites one after the
 * other for whoever watches: the page goes by, and what was taken from it gets its frame where it
 * stands. Nothing waits for it, so of very many pages it shows those that gave the most.
 */

/** How long it may still go on with what was found once all is read. */
const AFTER_MS = 12_000;
/** From the top of a page to its end, with the time it takes to load. */
const SECONDS = 100;
const PLACES = 80;

interface Stop {
  url: string;
  places: TourPlace[];
}

export class SiteTour {
  private tab = '';
  private now = '';
  private coming: string[] = [];
  private found: Stop[] = [];
  private seen = new Set<string>();
  private wake: () => void = () => undefined;
  private over = false;
  private until = Infinity;
  /** The person took the page over: nothing is opened under their hand any more. */
  private taken = false;
  private readonly begun: Promise<unknown>;
  private readonly all: Promise<unknown>;

  constructor(
    private readonly pc: CrawlComputer,
    private readonly botId: string,
  ) {
    this.begun = this.begin().catch(() => undefined);
    this.all = this.begun.then(() => this.run()).catch(() => undefined);
  }

  /** Once it knows which tab is the one in front: others open behind it. */
  ready(): Promise<unknown> {
    return this.begun;
  }

  /** What is being read right now; shown as long as nothing is found to be shown. */
  reading(urls: readonly string[]): void {
    this.coming = [...urls];
    this.wake();
  }

  /** What was taken from a page. */
  took(url: string, places: readonly TourPlace[]): void {
    const some = places.filter((p) => p.find.trim() || p.src).slice(0, PLACES);
    if (!some.length || this.over) return;
    this.found.push({ url, places: some });
    this.wake();
  }

  /** The page that is open goes on to its end; the bot is not kept waiting for a long one. */
  done(): Promise<unknown> {
    this.over = true;
    this.until = Date.now() + AFTER_MS;
    this.coming = [];
    this.wake();
    return Promise.race([this.all, new Promise((ok) => setTimeout(ok, AFTER_MS))]);
  }

  private async begin(): Promise<void> {
    await this.pc.show(this.botId, 'browser');
    this.tab = this.said(await this.pc.reading(this.botId, tabCommand())).tab ?? '';
  }

  private said(out: string) {
    return stepResult<{ tab?: string; taken?: boolean; error?: string }>(out) ?? {};
  }

  private next(): Stop | undefined {
    // The page that is open already, then sites before documents, and of them what gave the most.
    const sheets = (s: Stop) => Number(s.places.some((p) => p.page));
    this.found.sort(
      (a, b) =>
        Number(b.url === this.now) - Number(a.url === this.now) ||
        sheets(a) - sheets(b) ||
        b.places.length - a.places.length,
    );
    const stop = this.found.shift();
    if (stop) return stop;
    // At the beginning nothing is found yet; later it rests where it is.
    if (this.seen.size) return undefined;
    const url = this.coming.shift();
    return url ? { url, places: [] } : undefined;
  }

  private async run(): Promise<void> {
    while (!this.taken && Date.now() < this.until) {
      const stop = this.next();
      if (!stop) {
        if (this.over) return;
        await new Promise<void>((ok) => {
          this.wake = ok;
        });
        continue;
      }
      this.seen.add(stop.url);
      await this.visit(stop).catch(() => undefined);
    }
  }

  private async visit({ url, places }: Stop): Promise<void> {
    const sheets = places.filter((p) => p.page);
    if (sheets.length) return this.document(url, sheets);
    const open = this.now === url ? undefined : url;
    this.now = url;
    const said = this.said(
      await this.pc.reading(this.botId, tourCommand(this.tab, open, places), SECONDS),
    );
    this.taken = said.taken ?? false;
  }

  /** The pages of a document themselves: the browser's own viewer lets nobody mark them. */
  private async document(url: string, places: TourPlace[]): Promise<void> {
    const spots = places.map((p) => ({
      page: p.page ?? 1,
      find: p.find,
      best: false,
      ...(p.cut ? { cut: p.cut } : {}),
    }));
    const made = stepResult<Sheets>(
      await this.pc.reading(
        this.botId,
        sheetsCommand(`~/library/pages/${pageName(url)}.pdf`, url, spots),
        SECONDS,
      ),
    );
    if (!made?.path) return;
    this.now = url;
    const said = this.said(
      await this.pc.reading(
        this.botId,
        sheetsTourCommand(this.tab, made.path, made.marked?.length ?? 0),
        SECONDS,
      ),
    );
    this.taken = said.taken ?? false;
  }
}
