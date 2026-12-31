import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildStepCode, findAll, parseStep } from '../computer/desktop-input.ts';
import type { Hands } from './screen.ts';

/**
 * The way to the hands inside a bot's computer. They are a small service there that nothing else
 * can reach (its own loopback); it is brought along on first use and asked through the Python
 * session the desktop already has, about 50 ms a question.
 */

const FILES = ['hands.cjs', 'page.js', 'ax.py', 'desk.sh'] as const;
const files = Object.fromEntries(
  FILES.map((f) => [
    f,
    readFileSync(new URL(`./inside/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n'),
  ]),
);
/** Another version of the hands gets another folder and another port: an old one is never asked. */
const VERSION = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 10);
const PORT = 21_000 + (Number.parseInt(VERSION.slice(0, 6), 16) % 9000);
const DIR = `/tmp/reality-hands-${VERSION}`;

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** Asks once. The computer's own proxy settings are not for this: it stays on the machine. */
const askCode = (path: string, body: string, timeoutS: number) => `
import base64 as _b, http.client as _h, json as _j
def _ask():
    c = _h.HTTPConnection('127.0.0.1', ${PORT}, timeout=${timeoutS})
    try:
        c.request('POST', _b.b64decode('${b64(path)}').decode(), _b.b64decode('${b64(body)}'))
        return c.getresponse().read().decode('utf-8', 'replace')
    except ConnectionRefusedError:
        return '{"down": true}'
    except Exception as e:
        return _j.dumps({'error': 'the hands did not answer: ' + type(e).__name__})
    finally:
        c.close()
print('HANDS ' + _j.dumps(_j.loads(_ask())))
`;

const startCode = () => `
import base64 as _b, json as _j, os as _o, subprocess as _s, time as _t, socket as _k
_o.makedirs('${DIR}', exist_ok=True)
for _n, _c in _j.loads(_b.b64decode('${b64(JSON.stringify(files))}')).items():
    with open(_o.path.join('${DIR}', _n), 'w', newline='') as _f: _f.write(_c)
_s.Popen(['bash', '-c', 'exec "$(command -v node22 || command -v node)" ${DIR}/hands.cjs'],
         env=dict(_o.environ, HANDS_PORT='${PORT}', DISPLAY=':99', HOME='/home/gem'),
         stdin=_s.DEVNULL, stdout=open('${DIR}/log', 'w'), stderr=_s.STDOUT, start_new_session=True)
for _i in range(100):
    try:
        _k.create_connection(('127.0.0.1', ${PORT}), 1).close(); print('HANDS {"ok": true}'); break
    except OSError: _t.sleep(.1)
else: print('HANDS ' + _j.dumps({'error': 'the hands did not start: ' + open('${DIR}/log').read()[-300:]}))
`;

/** Runs Python on the bot's computer and returns what it printed. */
export type Desktop = (code: string, timeoutS: number) => Promise<string>;

function read<T>(printed: string): T {
  const line = printed.split('\n').find((l) => l.startsWith('HANDS '));
  if (!line) throw new Error(`the hands gave no answer: ${printed.slice(-200)}`);
  return JSON.parse(line.slice(6)) as T;
}

export class ComputerHands implements Hands {
  constructor(private readonly desktop: Desktop) {}

  async call<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
    const ask = async () =>
      read<T & { down?: boolean; error?: string }>(
        await this.desktop(askCode(path, JSON.stringify(body), 38), 42),
      );
    const out = await ask();
    if (!out.down) return out;
    const up = read<{ error?: string }>(await this.desktop(startCode(), 30));
    if (up.error) throw new Error(up.error);
    return ask();
  }

  async find(text: string): Promise<{ x: number; y: number }[]> {
    const code = buildStepCode({ actions: [], settle: false, read: true });
    return findAll(parseStep(await this.desktop(code, 30)).text, text);
  }
}
