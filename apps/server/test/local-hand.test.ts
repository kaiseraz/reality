import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answerForm, type LittleModel } from '../src/hand/local-model.ts';
import { clauses, place, readDirect } from '../src/hand/on-screen.ts';
import { LocalHand } from '../src/hand/local-hand.ts';
import { operateLocally } from '../src/hand/operate.ts';
import { candidates, isDialog, pathsIn, ProgramHand, valuePairs } from '../src/hand/programs.ts';
import {
  type Element,
  type Hands,
  quoted,
  readSteps,
  type Screen,
  screenLines,
} from '../src/hand/screen.ts';
import {
  answerTo,
  inRow,
  missingValues,
  monthOf,
  rightRow,
  rowNamed,
  unwanted,
} from '../src/hand/web.ts';

const screen = (els: Element[], more: Partial<Screen> = {}): Screen => ({
  title: 'Page',
  url: 'http://x/',
  els,
  ...more,
});
const button = (name: string): Element => ({ role: 'button', name, in: true });

describe('what the local hand reads', () => {
  it('shows the screen in the form the model was trained on', () => {
    const lines = screenLines(
      screen([
        { role: 'heading', name: 'Order' },
        { role: 'text_field', name: 'Name', value: 'a "b"', focused: true },
        { role: 'pop_up_button', name: 'Material', value: 'PLA', opts: ['PLA', 'PETG'] },
        { role: 'secure_text_field', name: 'Password' },
        { role: 'link', name: '' },
      ]),
      'order',
    );
    expect(lines).toEqual([
      '0 heading "Order"',
      '1 text_field "Name" ="a \\"b\\"" focused',
      '2 pop_up_button "Material" ="PLA" one of: PLA | PETG',
      '3 secure_text_field "Password" secure',
    ]);
  });

  it('keeps what the task speaks of when there is too much', () => {
    const many = Array.from({ length: 200 }, (_, i) => button(`Thing ${i}`));
    const lines = screenLines(screen([...many, button('Rocket nozzle')]), 'press "Rocket nozzle"');
    expect(lines).toHaveLength(71);
    expect(lines.some((l) => l.includes('Rocket nozzle'))).toBe(true);
    expect(lines.at(-1)).toBe('(131 more elements not shown)');
  });

  it('reads the steps it writes, and what is no step stays one that fails', () => {
    const steps = readSteps(
      'press 5 "Save"\nset 2 "Name" = "a \\"b\\""\nkey "Return"\nscroll down\ndone Saved.\nclick here',
    );
    expect(steps.map((s) => s.do)).toEqual(['press', 'set', 'key', 'scroll', 'done', 'bad']);
    expect(steps[1]).toMatchObject({ n: 2, label: 'Name', text: 'a "b"' });
  });
});

describe('what is caught before a page is touched', () => {
  it('knows what the plan does not want', () => {
    expect(unwanted('Send it with no newsletter.', 'Send me the newsletter')).toBe(true);
    expect(unwanted('Do not submit.', 'Submit order')).toBe(true);
    expect(unwanted('Tick "Newsletter".', 'Send me the newsletter')).toBe(false);
  });

  it('misses a value until a step or the screen shows it', () => {
    const plan = 'Set the name to "Volta" and the material to "PETG".';
    const now = screen([{ role: 'text_field', name: 'Name', value: 'Volta' }]);
    expect(missingValues(plan, [], now)).toEqual(['PETG']);
    expect(missingValues(plan, ['set "Material" = "PETG"'], now)).toEqual([]);
    expect(missingValues('Choose "PETG" or, if there is none, any other.', [], now)).toEqual([]);
    expect(missingValues(plan, ['set "Material" = "PETG" -> failed: gone'], now)).toEqual(['PETG']);
  });

  it('finds the button beside what the step names, and no other', () => {
    const step = 'Press "Edit" at the ticket "Door"';
    expect(inRow(screen([button('Edit (Fan)'), button('Edit (Door High)')]), step)).toBe(1);
    expect(inRow(screen([button('Edit (Door)'), button('Edit (Door 2)')]), step)).toBe(-1);
    const day = [button('Cancel (Ada 11:00)'), button('Cancel (Ada 15:00)')];
    expect(inRow(screen(day), 'Press "Cancel" for "Ada"')).toBe(-1);
    expect(inRow(screen(day), 'Press "Cancel" for "Ada" at "15:00"')).toBe(1);
    const jobs = [button('Stop (Bracket Ada)'), button('Stop (Bracket v2 Bo)')];
    const cells = ['Bracket', 'Ada', 'Bracket v2', 'Bo'].map((name) => ({
      role: 'static_text',
      name,
      disabled: false,
    }));
    expect(inRow(screen([...jobs, ...cells]), 'Press "Stop" for "Bracket"')).toBe(0);
    expect(inRow(screen([...jobs, ...cells]), 'Press "Stop" for "Bracket v2"')).toBe(1);
    const alone = (row: string) => screen([{ role: 'button', name: 'Edit', row }]);
    expect(inRow(alone('Door High Edit'), step)).toBe(0);
    expect(inRow(alone('Fan Low Edit'), step)).toBe(-1);
  });

  it('answers a question of the page only as the plan says', () => {
    const say = (...steps: string[]) => answerTo(steps, 'Remove (Lid v1)');
    expect(say('Press "Remove" for "Lid v1"', 'Confirm the question')).toEqual({ yes: true });
    expect(say('Press "Remove" for "Lid v1"')).toBeNull();
    expect(say('Press "Remove" for "Lid v1"', 'Do not confirm')).toBeNull();
    expect(say('Press "Remove"', 'Press "Next"', 'Confirm the question')).toBeNull();
    expect(say('Press "Remove"', 'Enter "Base v3" as the new name and confirm')).toEqual({
      text: 'Base v3',
      yes: true,
    });
    expect(say('Press "Remove"', 'Set "Reason" to "old"')).toEqual({ text: 'old' });
  });

  it('knows which month a calendar shows', () => {
    expect(monthOf('Go to March 2027')).toBe(2027 * 12 + 2);
    expect(monthOf('17. März 2027')).toBe(2027 * 12 + 2);
    expect(monthOf('Dezember 2026')).toBe(2026 * 12 + 11);
    expect(monthOf('Mark 2027 parts')).toBeNaN();
    expect(monthOf('17')).toBeNaN();
  });

  it('takes the button in the row the plan names', () => {
    const rows = screen([button('Edit (Fan is loud)'), button('Edit (Door is stuck)')]);
    expect(rightRow('Edit the ticket "Door is stuck".', rows, 0)).toBe(1);
    expect(rightRow('Edit the ticket "Door is stuck".', rows, 1)).toBe(1);
    expect(rightRow('Edit a ticket.', rows, 0)).toBe(0);
    // The one the step names counts for more than a value of another step.
    const jobs = screen([button('Move up (Bracket Waiting)'), button('Move up (Knob Waiting)')]);
    const steps = ['In "Show" choose "Waiting"', 'Press "Move up" in the row "Knob"'];
    expect(rowNamed(steps, 'Move up (Bracket Waiting)')).toBe('Knob');
    expect(rightRow(steps.join('. '), jobs, 0, 'Knob')).toBe(1);
    expect(rowNamed(['Delete the contact "Ada"'], 'Remove (Bo)')).toBe('Ada');
    expect(rowNamed(['Press "Edit"', 'Set "Phone" to "4"'], 'Edit (Bo)')).toBeUndefined();
  });
});

describe('what a plan says for a program', () => {
  it('finds values with their words, not the digits of a path', () => {
    expect(
      valuePairs('Create a box with length 60, width of 40 and height 8 mm in /tmp/a1/b2.step'),
    ).toEqual([
      { words: ['box', 'length'], value: '60', unit: undefined },
      { words: ['width'], value: '40', unit: undefined },
      { words: ['height'], value: '8', unit: 'mm' },
    ]);
    expect(valuePairs('a cone with radius 1 of 10, radius 2 of 2 and height 18')).toEqual([
      { words: ['cone', 'radius'], value: '10', unit: undefined, label: 'radius 1' },
      { words: ['radius'], value: '2', unit: undefined, label: 'radius 2' },
      { words: ['height'], value: '18', unit: undefined },
    ]);
    expect(pathsIn('Export to "~/workspace/a.step".')).toEqual(['/home/gem/workspace/a.step']);
    expect(quoted('Set "A" and „B“ and “C”')).toEqual(['A', 'B', 'C']);
  });

  it('puts the command that says what the step says first', () => {
    const commands = ['File > New', 'File > Export...', 'Part > Create Primitives > Cylinder'].map(
      (path) => ({ path, on: true }),
    );
    expect(candidates('create a cylinder', 'x', commands)[0]?.path).toContain('Cylinder');
    expect(candidates('export to /tmp/new.step', 'x', commands)[0]?.path).toBe('File > Export...');
  });

  it('tells a question of the program from its main window', () => {
    expect(isDialog(screen([button('OK')]))).toBe(true);
    expect(isDialog(screen([button('OK'), { role: 'menu_item', name: 'File' }]))).toBe(false);
  });
});

/** A page with one form, and a model that says these things in turn. */
function bench(says: string[], opts: { front?: string; stopAt?: number } = {}) {
  const state = { name: '', sent: false };
  const calls: string[] = [];
  const view = () =>
    screen([
      { role: 'text_field', name: 'Name', value: state.name },
      button('Send'),
      button('Delete all'),
      ...(state.sent ? [{ role: 'static_text', name: 'Sent as number 4471' }] : []),
    ]);
  const hands: Hands = {
    call: async <T>(path: string, body: Record<string, unknown> = {}) => {
      calls.push(path === '/act' ? `${String(body.do)} ${String(body.n)}` : path);
      if (path === '/front') return { kind: opts.front ?? 'web' } as T;
      if (path === '/act' && body.do === 'set') state.name = String(body.text);
      if (path === '/act' && body.do === 'press' && body.n === 1) state.sent = true;
      return (path === '/see' ? view() : { ok: true }) as T;
    },
  };
  const model: LittleModel = {
    steps: async () => says.shift() ?? 'done',
    judge: async () => ({}),
    lines: async () => [],
  };
  const told: string[] = [];
  let asked = 0;
  const run = (steps: string[], doneWhen = 'The page shows "Sent"') =>
    operateLocally(
      {
        hands,
        model: async () => model,
        picture: async () => ({ text: 'the screen', image: 'P' }),
        mayGoOn: async () =>
          ++asked > (opts.stopAt ?? Infinity) ? 'the person stopped the work.' : null,
        tell: async (a) => void told.push(a),
      },
      steps,
      doneWhen,
    );
  return { run, calls, told, state };
}

describe('the local hand at work', () => {
  it('works after the plan and gives the bot the picture and what came up', async () => {
    const b = bench(['set 0 "Name" = "Volta"\npress 1 "Send"', 'done It was sent.']);
    const out = await b.run(['Set "Name" to "Volta"', 'Press "Send"']);
    expect(out).toMatchObject({ gaveUp: false, image: 'P' });
    expect(out.text).toContain('Sent as number 4471');
    expect(b.told).toEqual(['sets "Name" to "Volta"', 'presses "Send"']);
    expect(b.calls.at(-1)).toBe('/end');
  });

  it('does not send before every value is in, and does not press what nobody asked for', async () => {
    const b = bench([
      'press 1 "Send"',
      'press 2 "Delete all"',
      'set 0 "Name" = "Volta"\npress 1 "Send"',
      'done',
    ]);
    const out = await b.run(['The sender is called "Volta"', 'Send it off']);
    expect(out.gaveUp).toBe(false);
    expect(b.calls.filter((c) => /^(set|press)/.test(c))).toEqual(['set 0', 'press 1']);
    expect(b.state).toEqual({ name: 'Volta', sent: true });
  });

  it('needs no model for steps that name what the page shows', async () => {
    const b = bench(Array(20).fill('press 2 "Delete all"'));
    const out = await b.run(['Set "Name" to "Volta" and press "Send"']);
    expect(out).toMatchObject({ gaveUp: false });
    expect(b.calls.filter((c) => /^(set|press)/.test(c))).toEqual(['set 0', 'press 1']);
  });

  it('takes a day the field writes in its own way for filled in', async () => {
    let day = '';
    let sent = false;
    const hands: Hands = {
      call: async <T>(path: string, body: Record<string, unknown> = {}) => {
        if (path === '/front') return { kind: 'web' } as T;
        const set = path === '/act' && body.do === 'set';
        if (set) day = body.text === '03/15/2027' ? '2027-03-15' : '';
        if (path === '/act' && body.do === 'press') sent = day === '2027-03-15';
        const page = screen([
          { role: 'text_field', name: 'First day', value: day },
          button('Send'),
          ...(sent ? [{ role: 'static_text', name: 'Sent' }] : []),
        ]);
        return (path === '/see' ? page : { ok: true, ...(set ? { value: day } : {}) }) as T;
      },
    };
    const out = await operateLocally(
      {
        hands,
        model: async () => 'no model is needed here',
        picture: async () => ({ text: '' }),
        mayGoOn: async () => null,
        tell: async () => {},
      },
      ['Set "First day" to "03/15/2027"', 'Press "Send"'],
      'The page shows "Sent"',
    );
    expect(out.gaveUp).toBe(false);
    expect(sent).toBe(true);
  });

  it('says so when a page asks something the plan does not answer, and answers when it does', async () => {
    const page = () => {
      const replies: unknown[] = [];
      const hands: Hands = {
        call: async <T>(path: string, body: Record<string, unknown> = {}) => {
          if (path === '/front') return { kind: 'web' } as T;
          if (path !== '/act') return screen([button('Remove')]) as T;
          replies.push(body.reply);
          return (
            body.reply
              ? { ok: true, answered: 'Really?' }
              : { error: 'the page asked "Really?" and got no for an answer' }
          ) as T;
        },
      };
      const run = (steps: string[]) =>
        operateLocally(
          {
            hands,
            model: async () => 'no model is needed here',
            picture: async () => ({ text: '' }),
            mayGoOn: async () => null,
            tell: async () => {},
          },
          steps,
          'It is gone',
        );
      return { replies, run };
    };
    const no = page();
    const out = await no.run(['Press "Remove"']);
    expect(out.gaveUp).toBe(true);
    expect(out.text).toContain('the page asked "Really?"');
    expect(no.replies).toEqual([undefined]);
    const yes = page();
    expect((await yes.run(['Press "Remove"', 'Confirm the question'])).gaveUp).toBe(false);
    expect(yes.replies).toEqual([{ yes: true }]);
  });

  it('waits for words and for a field to be switched on, and stops at a button that stays off', async () => {
    const run = async (steps: string[], at: (looks: number) => Element[], done = 'It is set') => {
      let looks = 0;
      const sent: unknown[] = [];
      const hands: Hands = {
        call: async <T>(path: string, body: Record<string, unknown> = {}) => {
          if (path === '/front') return { kind: 'web' } as T;
          if (path !== '/act') return screen(at(++looks)) as T;
          sent.push([body.do, body.text]);
          return { ok: true, value: body.text } as T;
        },
      };
      const out = await operateLocally(
        {
          hands,
          model: async () => {
            throw new Error('no model is needed here');
          },
          picture: async () => ({ text: '' }),
          mayGoOn: async () => null,
          tell: async () => {},
        },
        steps,
        done,
      );
      return { sent, out };
    };
    const text = (name: string): Element => ({ role: 'static_text', name, disabled: false });
    const box = (disabled: boolean): Element => ({ role: 'text_field', name: 'It is', disabled });
    const late = await run(['Wait until it says "Ready"', 'Set the text field to "x1"'], (n) => [
      text(n > 2 ? 'Ready' : 'Loading'),
      { ...box(n < 5), value: n > 5 ? 'x1' : '' },
    ]);
    expect(late.sent).toEqual([['set', 'x1']]);
    expect(late.out.gaveUp).toBe(false);
    const off = await run(['Press "Release"'], () => [
      { ...button('Release'), disabled: true },
      button('Cancel'),
    ]);
    expect(off.sent).toEqual([]);
    expect(off.out.text).toContain('"Release" is switched off');
  }, 20_000);

  it('never sends a second time because the page is slow to answer', async () => {
    const run = async (late: number, name = 'Save') => {
      let since = -1;
      let presses = 0;
      const hands: Hands = {
        call: async <T>(path: string) => {
          if (path === '/front') return { kind: 'web' } as T;
          if (path === '/act') {
            presses++;
            since = 0;
            return { ok: true } as T;
          }
          if (since >= 0) since++;
          const sent = since > late;
          return screen([
            button('Help'),
            button(name),
            ...(sent ? [{ role: 'static_text', name: 'Saved.', disabled: false }] : []),
          ]) as T;
        },
      };
      const out = await operateLocally(
        {
          hands,
          model: async () => ({
            steps: async () => `press 1 "${name}"`,
            judge: async () => ({}),
            lines: async () => [],
          }),
          picture: async () => ({ text: '' }),
          mayGoOn: async () => null,
          tell: async () => {},
        },
        [`Press "${name}"`],
        'It says "Saved."',
      );
      return { presses, out };
    };
    const slow = await run(4);
    expect(slow.presses).toBe(1);
    expect(slow.out.gaveUp).toBe(false);
    expect((await run(4, 'Place order')).presses).toBe(1);
    expect((await run(9, 'Go')).presses).toBe(1);
    const never = await run(1000);
    expect(never.presses).toBe(1);
    expect(never.out.gaveUp).toBe(true);
  }, 60_000);

  it('is not done while the words waited for do not stand there', async () => {
    const b = bench([]);
    const out = await b.run(['Set "Name" to "Volta"', 'Press "Send"'], 'It says "Paid"');
    expect(out.gaveUp).toBe(true);
    expect(out.text).toContain('"Paid" does not stand there');
    const gone = await bench([]).run(['Set "Name" to "Volta"', 'Press "Send"'], '"Paid" is gone');
    expect(gone.gaveUp).toBe(false);
  });

  it('does not call done what the page objects to', async () => {
    let sent = false;
    const hands: Hands = {
      call: async <T>(path: string, body: Record<string, unknown> = {}) => {
        if (path === '/front') return { kind: 'web' } as T;
        if (path === '/act') sent ||= body.do === 'press';
        const page = screen([
          button('Send'),
          ...(sent ? [{ role: 'static_text', name: 'The surname is too short' }] : []),
        ]);
        return (path === '/see' ? page : { ok: true }) as T;
      },
    };
    const out = await operateLocally(
      {
        hands,
        model: async () => ({
          steps: async () => 'done',
          judge: async () => ({}),
          lines: async () => [],
        }),
        picture: async () => ({ text: '' }),
        mayGoOn: async () => null,
        tell: async () => {},
      },
      ['Press "Send"'],
      'It is sent',
    );
    expect(out.gaveUp).toBe(true);
    expect(out.text).toContain('did not take it: "The surname is too short"');
  });

  it('presses no other row when the one named is not there', async () => {
    const pressed: unknown[] = [];
    const hands: Hands = {
      call: async <T>(path: string, body: Record<string, unknown> = {}) => {
        if (path === '/front') return { kind: 'web' } as T;
        if (path === '/act') pressed.push(body.n);
        const page = screen([button('Stop (Bracket Ada)'), button('Stop (Hinge Bo)')]);
        return (path === '/see' ? page : { ok: true }) as T;
      },
    };
    const out = await operateLocally(
      {
        hands,
        model: async () => ({
          steps: async () => 'press 0 "Stop (Bracket Ada)"',
          judge: async () => ({}),
          lines: async () => [],
        }),
        picture: async () => ({ text: '' }),
        mayGoOn: async () => null,
        tell: async () => {},
      },
      ['Stop the job "Lever"'],
      'It is stopped',
    );
    expect(pressed).toEqual([]);
    expect(out.gaveUp).toBe(true);
    expect(out.text).toContain('"Lever" is not on this screen');
  });

  it('presses the plus of the right counter as often as asked', async () => {
    const count = [0, 0];
    const hands: Hands = {
      call: async <T>(path: string, body: Record<string, unknown> = {}) => {
        if (path === '/front') return { kind: 'web' } as T;
        const n = Number(body.n);
        if (path === '/act') count[n >> 1] = (count[n >> 1] ?? 0) + (n % 2 ? 1 : -1);
        const page = screen(
          ['Caliper', 'Clamp'].flatMap((what, i) =>
            ['−', '+'].map((b) => button(`${b} (${what} ${count[i]})`)),
          ),
        );
        return (path === '/see' ? page : { ok: true }) as T;
      },
    };
    await operateLocally(
      {
        hands,
        model: async () => ({
          steps: async () => 'done',
          judge: async () => ({}),
          lines: async () => [],
        }),
        picture: async () => ({ text: '' }),
        mayGoOn: async () => null,
        tell: async () => {},
      },
      ['Add "2" of the "Clamp"'],
      'Two are chosen',
    );
    expect(count).toEqual([0, 2]);
  });

  it('starts the model only when a step needs it, and says when there is none', async () => {
    let asked = 0;
    let name = '';
    const hands: Hands = {
      call: async <T>(path: string, body: Record<string, unknown> = {}) => {
        if (path === '/front') return { kind: 'web' } as T;
        if (path === '/act') name = String(body.text);
        const page = screen([{ role: 'text_field', name: 'Name', value: name }]);
        return (path === '/see' ? page : { ok: true }) as T;
      },
    };
    const run = (step: string) =>
      operateLocally(
        {
          hands,
          model: async () => {
            asked++;
            return 'this machine has too little free memory now.';
          },
          picture: async () => ({ text: '' }),
          mayGoOn: async () => null,
          tell: async () => {},
        },
        [step],
        'It is filled in',
      );
    expect((await run('Set "Name" to "Volta"')).gaveUp).toBe(false);
    expect(asked).toBe(0);
    const out = await run('Give it a good name');
    expect(out.gaveUp).toBe(true);
    expect(out.text).toContain('cannot work now: this machine has too little free memory');
  });

  it('takes a step with a condition or a row for more than one plain act', () => {
    expect(readDirect('Press "Next" until the last page')).toBeNull();
    expect(readDirect('Press "OK" if it asks')).toBeNull();
    expect(readDirect('Press "Next"')).toEqual({ do: 'press', name: 'Next' });
    expect(readDirect('In "Country" choose "Austria"')).toEqual({
      do: 'choose',
      name: 'Austria',
      from: 'Country',
    });
    expect(clauses('Tick "A", "B" and "C"')).toEqual(['Tick "A"', 'Tick "B"', 'Tick "C"']);
    expect(clauses('In "Sensors" select "Left" and "Top"')).toEqual([
      'In "Sensors" select "Left"',
      'In "Sensors" select "Top"',
    ]);
    expect(clauses('On the tab "Fans" tick "A" and untick "B"')).toEqual([
      'Choose "Fans"',
      'tick "A"',
      'untick "B"',
    ]);
  });

  it('is not believed when it says done without the values', async () => {
    const b = bench(Array(20).fill('done All good.'));
    const out = await b.run(['The sender is called "Volta"']);
    expect(b.state.name).toBe('');
    // Given up or passed on: either way the bot reads that nothing was done.
    expect(out.text).toContain('the screen does not show it');
  });

  it('stops at once when the person stops', async () => {
    const b = bench(['set 0 "Name" = "Volta"\npress 1 "Send"'], { stopAt: 1 });
    const out = await b.run(['Set "Name" to "Volta"', 'Press "Send"']);
    expect(out.gaveUp).toBe(true);
    expect(out.text).toContain('the person stopped the work');
    expect(b.state.sent).toBe(false);
    expect(b.calls.at(-1)).toBe('/end');
  });

  it('says so when nothing is in front, and tells which awaited words are not there', async () => {
    const none = await bench([], { front: 'none' }).run(['Press "Send"']);
    expect(none.text).toContain('Open the one it should work in first');
    const b = bench(['press 1 "Send"', 'done']);
    expect((await b.run(['Press "Send"'], 'It says "Thank you"')).text).toContain(
      'Not found among the elements of the window: "Thank you"',
    );
  });
});

describe('a list that decides which row is meant', () => {
  it('chooses the day itself before it books', async () => {
    let day = 'Monday';
    let booked = '';
    const hands: Hands = {
      call: async <T>(path: string, body: Record<string, unknown> = {}) => {
        if (path === '/front') return { kind: 'web' } as T;
        if (path === '/act' && body.do === 'set') day = String(body.text);
        if (path === '/act' && body.do === 'press') booked = day;
        const page = screen([
          { role: 'pop_up_button', name: 'Day', value: day, opts: ['Monday', 'Tuesday'] },
          button('Book'),
          { role: 'static_text', name: `Lathe${booked && `, booked for ${booked}`}` },
        ]);
        return (path === '/see' ? page : { ok: true }) as T;
      },
    };
    const says = ['press 1 "Book"', 'press 1 "Book"', 'done'];
    await operateLocally(
      {
        hands,
        model: async () => ({
          steps: async () => says.shift() ?? 'done',
          judge: async () => ({}),
          lines: async () => [],
        }),
        picture: async () => ({ text: '' }),
        mayGoOn: async () => null,
        tell: async () => {},
      },
      ['Book the "Lathe" on "Tuesday"'],
      'It is booked',
    );
    expect(booked).toBe('Tuesday');
  });
});

/** A program with a tree of what was made; "Cube" asks for nothing, "Box..." for its length. */
function program(steps: string[], pick: (user: string) => number) {
  const tree: string[] = [];
  const ran: string[] = [];
  let open = false;
  let length = '10';
  const paths = ['File > New', 'Edit > Undo', 'Part > Cube', 'Part > Box...', 'View > Fit All'];
  const hands: Hands = {
    call: async <T>(path: string, body: Record<string, unknown> = {}) => {
      if (path === '/n/menus') return { cmds: paths.map((p) => ({ path: p, on: true })) } as T;
      if (path === '/n/command') {
        ran.push(String(body.path));
        if (body.path === 'Part > Cube') tree.push('Cube');
        if (body.path === 'Edit > Undo') tree.pop();
        if (body.path === 'Part > Box...') open = true;
      }
      if (path === '/n/act' && body.do === 'set') length = String(body.text);
      if (path === '/n/act' && body.do === 'press') {
        tree.push(`Box ${length}`);
        open = false;
      }
      if (path !== '/n/see') return { ok: true } as T;
      return (
        open
          ? screen([{ role: 'text_field', name: 'Length:', value: length }, button('OK')], {
              title: 'Box',
            })
          : screen(
              [
                { role: 'menu_item', name: 'File' },
                ...tree.map((name) => ({ role: 'cell', name })),
              ],
              { title: 'CAD' },
            )
      ) as T;
    },
  };
  const hand = new ProgramHand({
    hands,
    model: {
      steps: async () => '',
      judge: async (_s, user) => ({ command: pick(user) }) as never,
      lines: async () => [],
    },
    steps,
    doneWhen: 'it is there',
    before: async () => {},
  });
  return { hand, tree, ran };
}

describe('the local hand in a program', () => {
  it('takes back what came out with other values, and finds the command that asks for them', async () => {
    const p = program(['Add a part with length 60'], (user) =>
      Number(/(\d+)\. Part > Cube/.exec(user)?.[1] ?? /(\d+)\. Part > Box/.exec(user)?.[1] ?? 0),
    );
    const r = await p.hand.run();
    expect(p.ran).toEqual(['Part > Cube', 'Edit > Undo', 'Part > Box...']);
    expect(p.tree).toEqual(['Box 60']);
    expect(r.end).toBe('done');
  });

  it('runs a command the step names in quotes or by its whole name without a guess', async () => {
    const p = program(['Run "Cube"', 'Fit all in the view'], () => 0);
    expect((await p.hand.run()).end).toBe('done');
    expect(p.ran).toEqual(['Part > Cube', 'View > Fit All']);
  });
});

describe('the model on this machine', () => {
  let dir = '';
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reality-local-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('asks for answers in a fixed form', () => {
    expect(answerForm({ command: 'integer', done: 'boolean' })).toBe(
      'root ::= "{" "\\"command\\": " f0 ", \\"done\\": " f1 "}"\nf0 ::= [0-9]{1,2}\nf1 ::= "true" | "false"',
    );
  });

  it('is not there until it was fetched, and says why', async () => {
    const hand = new LocalHand({ dir, platform: 'win32-x64' });
    expect(hand.isReady()).toBe(false);
    expect(hand.status()).toMatchObject({ state: 'missing', bytes: 0 });
    expect(await hand.model()).toBe('the local model is not switched on.');
    expect(new LocalHand({ dir, platform: 'aix-ppc' }).status().state).toBe('unsupported');
    expect(new LocalHand({ dir, url: 'http://127.0.0.1:1' }).isReady()).toBe(true);
  });

  it('is used only while the person has it switched on, and keeps its files', async () => {
    await writeFile(join(dir, 'complete'), '');
    const hand = new LocalHand({ dir, platform: 'win32-x64' });
    expect(hand.isReady()).toBe(false);
    await hand.switchOn();
    expect(hand.isReady()).toBe(true);
    // Remembered over a restart.
    expect(new LocalHand({ dir, platform: 'win32-x64' }).isReady()).toBe(true);
    await hand.switchOff();
    expect(hand.status()).toMatchObject({ on: false, state: 'ready' });
    expect(new LocalHand({ dir, platform: 'win32-x64' }).isReady()).toBe(false);
  });

  it('keeps nothing that is not byte for byte what was tested', async () => {
    const bytes = Buffer.from('not the program');
    const fetchFn = (async () => new Response(bytes)) as unknown as typeof fetch;
    const hand = new LocalHand({ dir, platform: 'win32-x64', fetchFn });
    hand.load();
    expect(hand.status().state).toBe('loading');
    await hand.loaded();
    expect(hand.status()).toMatchObject({ state: 'missing' });
    expect(hand.status().error).toContain('damaged');
    await expect(readFile(join(dir, 'win-vulkan-x64.zip.part'))).rejects.toThrow();
    expect(createHash('sha256').update(bytes).digest('hex')).not.toBe('');
  });

  it('goes on with a broken download where it stopped', async () => {
    await writeFile(join(dir, 'win-vulkan-x64.zip.part'), 'half');
    let range = '';
    const fetchFn = (async (_url: string, init?: { headers?: Record<string, string> }) => {
      range = init?.headers?.range ?? '';
      return new Response('gone', { status: 503 });
    }) as unknown as typeof fetch;
    const hand = new LocalHand({ dir, platform: 'win32-x64', fetchFn });
    hand.load();
    await hand.loaded();
    expect(range).toBe('bytes=4-');
    expect(hand.status().error).toContain('503');
    expect(await readFile(join(dir, 'win-vulkan-x64.zip.part'), 'utf8')).toBe('half');
  });
});

describe('a step that speaks of the window itself', () => {
  it('is read word for word, several parts one by one', () => {
    expect(clauses('Set "A, b" to "1 and 2", tick "C" and press "OK"')).toEqual([
      'Set "A, b" to "1 and 2"',
      'tick "C"',
      'press "OK"',
    ]);
    expect(readDirect('Set the "Radius" to 5 mm')).toEqual({
      do: 'set',
      name: 'Radius',
      text: '5 mm',
    });
    expect(readDirect('Type "x" into "Name"')).toEqual({ do: 'set', name: 'Name', text: 'x' });
    expect(readDirect('Untick "Grid"')).toEqual({ do: 'tick', name: 'Grid', on: false });
    expect(readDirect('Press Ctrl + S')).toEqual({ do: 'key', key: 'ctrl+s' });
    expect(readDirect('Double-click "Cube"')).toEqual({ do: 'double', name: 'Cube' });
    expect(readDirect('Choose "PETG" in "Material"')).toEqual({
      do: 'choose',
      name: 'PETG',
      from: 'Material',
    });
    expect(readDirect('Create a new document')).toBeNull();
    expect(readDirect('Save the document as "/tmp/a.step"')).toBeNull();
  });

  it('finds the one thing of that name, and nothing that is only alike', () => {
    const els: Element[] = [
      button('Replace All'),
      { role: 'text_field', name: 'R1:', value: '', disabled: true },
      { role: 'text_field', name: 'R1', value: '0.2' },
      { role: 'combo_box', name: 'Plane', value: 'Plane', opts: ['Plane', 'Sphere'] },
      button('Close'),
      button('Close'),
    ];
    expect(place({ do: 'press', name: 'Replace' }, els)).toBeNull();
    expect(place({ do: 'set', name: 'R1', text: '5' }, els)?.step).toMatchObject({ n: 2 });
    expect(place({ do: 'choose', name: 'Sphere' }, els)?.step).toEqual({
      do: 'set',
      n: 3,
      text: 'Sphere',
    });
    expect(place({ do: 'press', name: 'Close' }, els)?.step).toMatchObject({ n: 5 });
  });
});
