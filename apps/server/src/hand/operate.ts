import type { ToolSpec } from '../chat/model.ts';
import type { ToolOutcome } from '../chat/tools.ts';
import type { HandOutcome } from '../chat/desk-hand.ts';
import type { LittleModel } from './local-model.ts';
import { clauses, readDirect } from './on-screen.ts';
import { ProgramHand } from './programs.ts';
import { type Hands, low, quoted, type Screen } from './screen.ts';
import { type Job, type Result, WebHand } from './web.ts';

/**
 * Routine work on a bot's desktop by the little model on this machine, after the bot's plan and
 * without a model call that costs anything. It looks at the window in front: a page of the browser
 * or a program with menus. The bot judges the last picture itself, so a wrong "done" goes no
 * further than that.
 */
export const LOCAL_HAND_TOOL: ToolSpec = {
  name: 'operate_desktop',
  description:
    'A small model on this machine does a piece of clicking and typing after your plan, free of charge, and you get the last picture. Use it first for every routine piece: fill in and send a form, change settings on a page, find and edit an entry of a list, run menu commands of a program and fill the windows they open (new document, add a box with its sizes, export to a path). It works in the window that is in front, so open the page (computer_browse) or the program (computer_input open) before. It knows nothing of the job and decides nothing. One step per sentence, one command or field group each, in order; put every value, name and label in double quotes, letter by letter, and give whole paths. Steps that name one thing as the screen does (Set "X" to "Y", Press "Z", Tick "A", In "B" choose "C") are the fastest and surest. In a program name the menu command as the program does, and select what a command is to work on right before it: many programs export or save only what is selected. Example for a page: ["Set \\"Material\\" to \\"PETG\\" and \\"Quantity\\" to \\"3\\"", "Press \\"Send\\""]. Example for a program: ["Create a new document", "Create a cylinder with radius 5 and height 20", "Export to /home/gem/workspace/a.step"]. If the page will ask back in a small box of its own, the answer is a step too: "Confirm the question", or "Enter \\"Base v3\\" and confirm". It cannot point at a drawing (a 3D view, a board, a canvas) and never types a password: that stays with you or the person. Then judge the picture and the report yourself: it says "done" on its own word. To read something up, use search_web and computer_browse instead.',
  input_schema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: 20,
        description: 'What to do, in order, each with its exact values in double quotes.',
      },
      done_when: {
        type: 'string',
        description:
          'What the screen shows when all of it worked; words that must stand there in double quotes.',
      },
    },
    required: ['steps', 'done_when'],
  },
};

export interface LocalHandDeps {
  hands: Hands;
  /** The little model, started if need be; a text says why there is none now. */
  model(): Promise<LittleModel | string>;
  /** A picture of the desktop as it is now, with the text on it. */
  picture(): Promise<ToolOutcome>;
  /** Asked before every action; a text says why the work stops here. */
  mayGoOn(): Promise<string | null>;
  /** Tells the chat what is being done. */
  tell(action: string): Promise<void>;
}

/** The person, the limit or the review ended the work between two actions. */
class Halt extends Error {}

export async function operateLocally(
  deps: LocalHandDeps,
  steps: string[],
  doneWhen: string,
): Promise<HandOutcome> {
  const back = async (done: boolean, lines: string[]): Promise<HandOutcome> => {
    const now = await deps.picture().catch(() => null);
    const next = done
      ? `Judge by the picture whether it is: ${doneWhen}`
      : 'Look at the picture, then go on yourself with computer_input from here.';
    return {
      text: [...lines, next, now?.text ?? '(The screen could not be read: use computer_screen.)']
        .filter(Boolean)
        .join('\n'),
      ...(now?.image ? { image: now.image } : {}),
      gaveUp: !done,
    };
  };

  // Started only when a step needs it: plain steps go without, and it takes half a minute to load.
  const ready = async () => {
    const m = await deps.model();
    if (typeof m === 'string') throw new Error(m);
    return m;
  };
  // A step that is not plain will need it: it loads while the first ones are done.
  if (steps.flatMap(clauses).some((c) => !readDirect(c))) void deps.model().catch(() => undefined);
  const model: LittleModel = {
    steps: async (system, user) => (await ready()).steps(system, user),
    judge: async (system, user, fields, tokens) =>
      (await ready()).judge(system, user, fields, tokens),
    lines: async (system, user, line, most, tokens) =>
      (await ready()).lines(system, user, line, most, tokens),
  };
  let acts = 0;
  const did: string[] = [];
  const job: Job = {
    hands: deps.hands,
    model,
    steps,
    doneWhen,
    before: async (action) => {
      const stop = await deps.mayGoOn();
      if (stop) throw new Halt(stop);
      acts++;
      did.push(action);
      await deps.tell(action);
    },
  };
  try {
    const front = await deps.hands.call<{ kind?: string; title?: string; error?: string }>(
      '/front',
    );
    if (front.error) return await back(false, [`The local helper cannot work now: ${front.error}`]);
    if (front.kind !== 'web' && front.kind !== 'program')
      return await back(false, [
        'No page and no program is in front for the local helper. Open the one it should work in first, then call it again.',
      ]);
    const web = front.kind === 'web';
    const result = await (web ? new WebHand(job) : new ProgramHand(job)).run();
    const lines = report(result, acts);
    lines.push(...(await unseen(deps.hands, web, doneWhen)));
    return await back(result.end === 'done', lines);
  } catch (err) {
    const why = err instanceof Error ? err.message : 'error';
    return await back(false, [
      acts
        ? `The local helper stopped after ${acts} actions: ${why}`
        : `The local helper cannot work now: ${why}`,
      ...(did.length ? [`It did: ${did.slice(-12).join('; ')}.`] : []),
    ]);
  } finally {
    // The browser is the bot's again: nobody else answers its questions or holds its page.
    await deps.hands.call('/end').catch(() => undefined);
  }
}

function report(r: Result, acts: number): string[] {
  const failed = r.did.filter((d) => d.includes('-> failed'));
  return [
    r.end === 'done'
      ? `The local helper says it is done after ${acts} actions: ${r.says.slice(0, 300) || 'done.'}`
      : `The local helper stopped after ${acts} actions: ${r.says.slice(0, 400) || r.end}`,
    `What it did: ${r.did.slice(-16).join('; ').slice(0, 1500) || 'nothing'}.`,
    ...(r.end === 'done' && failed.length
      ? ['Something in that list failed on the way: check that it was made good.']
      : []),
    ...(r.came.length ? [`New on the screen: ${r.came.join(' | ').slice(0, 800)}`] : []),
  ];
}

/** Words that should stand on the screen now and do not: told to the bot, plainly. */
async function unseen(hands: Hands, web: boolean, doneWhen: string): Promise<string[]> {
  const want = quoted(doneWhen);
  if (!want.length) return [];
  const s = await hands.call<Screen>(web ? '/see' : '/n/see');
  if (!Array.isArray(s.els)) return [];
  const all = low([s.title, ...s.els.map((e) => `${e.name} ${e.value ?? ''}`)].join(' '));
  const gone = want.filter((w) => !all.includes(low(w)));
  return gone.length
    ? [`Not found among the elements of the window: ${gone.map((g) => `"${g}"`).join(', ')}.`]
    : [];
}
