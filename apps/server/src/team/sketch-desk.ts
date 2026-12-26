import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { benchFolder, type BenchScreen } from '../lab/bench-desk.ts';
import type { SketchBoard, SketchNews } from './sketch.ts';

export interface SketchScreen extends BenchScreen {
  isOn(botId: string): boolean;
  /** Turns the computer on, or finds it on. */
  ensure(botId: string): Promise<unknown>;
}

interface Turn {
  /** Something changed since the files were last brought over. */
  stale: boolean;
  /** Whether its window is to come to the front, and whether that waits for the bot to be free. */
  front: 'now' | 'free' | null;
  wake: boolean;
}

/** What the window needs, and what the bot may open in another program afterwards. */
const SHOWN = ['model.glb', 'scene.json'];
const BESIDE = ['model.step', 'checks.json'];

/**
 * The team's sketch on the lead's own computer: Provebench on its desktop shows the thing grow, a
 * real part in place of a white one each time one passes. The files stay Reality's: this is a view
 * of them, and with the computer off the lab page shows the same.
 */
export class SketchDesk {
  private readonly turns = new Map<string, Turn>();
  private readonly seen = new Map<string, string>();
  private closed = false;

  constructor(
    private readonly deps: {
      board: Pick<SketchBoard, 'bundle' | 'openOf'>;
      screen: SketchScreen;
      /** A folder of the server's own for what it writes on the way. */
      dir: string;
      /** Whether the bot, or the person at its desktop, is in the middle of something there. */
      busy: (botId: string) => boolean;
      everyMs?: number;
      patienceMs?: number;
    },
  ) {}

  /** The sketch of this room changed. Returns when it is on the screen (nobody has to wait). */
  changed(chatId: string, news: SketchNews): Promise<void> {
    // The lead drew it: its own work, so its screen shows it, also when it is off so far.
    return this.want(chatId, {
      stale: true,
      front: news === 'drawn' ? 'now' : news === 'real' ? 'free' : null,
      wake: news === 'drawn',
    });
  }

  /** A computer came on: what its bot leads is brought up to date there. */
  async started(botId: string): Promise<void> {
    for (const chatId of await this.deps.board.openOf(botId)) {
      for (const key of [...this.seen.keys()])
        if (key.startsWith(`${botId} `)) this.seen.delete(key);
      await this.want(chatId, { stale: true, front: 'free', wake: false });
    }
  }

  close(): void {
    this.closed = true;
  }

  private async want(chatId: string, more: Turn): Promise<void> {
    const going = this.turns.get(chatId);
    if (going) {
      going.stale ||= more.stale;
      going.wake ||= more.wake;
      if (more.front && going.front !== 'now') going.front = more.front;
      return;
    }
    const turn = { ...more };
    this.turns.set(chatId, turn);
    try {
      await this.run(chatId, turn);
    } catch {
      // The screen is a view: what goes wrong on it stops nobody's work.
    } finally {
      this.turns.delete(chatId);
    }
  }

  private async run(chatId: string, turn: Turn): Promise<void> {
    const until = Date.now() + (this.deps.patienceMs ?? 20 * 60_000);
    while (!this.closed && Date.now() < until) {
      if (turn.stale) {
        turn.stale = false;
        if (!(await this.bring(chatId, turn))) return;
        continue;
      }
      if (!turn.front) return;
      const at = await this.deps.board.bundle(chatId);
      if (!at || !this.deps.screen.isOn(at.botId)) return;
      if (await this.front(at.botId, benchFolder(at.title, chatId), turn)) continue;
      await new Promise((r) => setTimeout(r, this.deps.everyMs ?? 2000).unref());
    }
  }

  /** Brings the window forward if that is wanted and disturbs nobody. */
  private async front(botId: string, bench: string, turn: Turn): Promise<boolean> {
    if (!turn.front || (turn.front === 'free' && this.deps.busy(botId))) return false;
    turn.front = null;
    await this.deps.screen.show(botId, 'provebench', bench);
    return true;
  }

  /** Copies what changed; false when there is no screen to bring it to. */
  private async bring(chatId: string, turn: Turn): Promise<boolean> {
    const at = await this.deps.board.bundle(chatId);
    if (!at) return false;
    const { screen } = this.deps;
    const { wake } = turn;
    turn.wake = false;
    if (!screen.isOn(at.botId)) {
      if (!wake) return false;
      await screen.ensure(at.botId);
    }
    const bench = benchFolder(at.title, chatId);
    const folder = `~/workspace/lab/${bench}`;
    const liveKey = `${at.botId} ${folder}/live.json`;
    const put = async (name: string) => {
      const path = join(at.dir, name);
      const s = await stat(path).catch(() => null);
      if (!s) return;
      const key = `${at.botId} ${folder}/${name}`;
      const mark = `${path}:${s.size}:${s.mtimeMs}`;
      if (this.seen.get(key) === mark) return;
      await screen.copyIn(at.botId, path, `${folder}/${name}`);
      this.seen.set(key, mark);
    };
    await Promise.all(SHOWN.map(put));
    // A window that is open already comes forward first: the part is seen flying in.
    if (this.seen.has(liveKey)) await this.front(at.botId, bench, turn);
    // The window loads the new files when it reads this.
    await mkdir(this.deps.dir, { recursive: true });
    const live = join(this.deps.dir, `${chatId}.json`);
    await writeFile(live, JSON.stringify(at.live), 'utf8');
    await screen.copyIn(at.botId, live, `${folder}/live.json`);
    this.seen.set(liveKey, String(at.live.rev));
    await this.front(at.botId, bench, turn);
    await Promise.all(BESIDE.map(put));
    return true;
  }
}
