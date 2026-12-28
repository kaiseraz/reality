/**
 * Stands in for the Claude API and is as strict: a request the real one would refuse is refused
 * here, with the reason. The scripted bots answer behind it, so the whole way of a job runs
 * through the real client and its real request shapes, without a model and without a cent. It
 * keeps the prompt cache as the real one does, so the Costs page shows what the job would cost.
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { SdkAgentModel, type AgentModel, type TurnRequest } from '../../src/chat/model.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = Record<string, any>;
const NAME = /^[a-zA-Z0-9_-]{1,128}$/;
const KEY = /^[a-zA-Z0-9_.-]{1,64}$/;

/**
 * With LOOSE=1 every input arrives as a careless model writes it: lists and objects as their JSON
 * text at every depth, numbers and yes or no as text. The job has to come out the same.
 */
function loose(schema: Any | undefined, v: unknown): unknown {
  if (!process.env.LOOSE || !schema || v === null || v === undefined) return v;
  if (schema.type === 'array' && Array.isArray(v))
    return JSON.stringify(v.map((x) => loose(schema.items as Any, x)));
  if (schema.type === 'object' && typeof v === 'object')
    return JSON.stringify(
      Object.fromEntries(Object.entries(v).map(([k, x]) => [k, loose(schema.properties?.[k], x)])),
    );
  return ['number', 'integer', 'boolean'].includes(schema.type as string) ? String(v) : v;
}

/**
 * With FLAKY=1 the endpoint has a bad day, as real ones do: overloaded, limited, broken off, down
 * for a moment, or an answer that runs out of room. The same calls fail in every run.
 */
function badDay(call: number): 'cut' | 'broken off' | 429 | 500 | 529 | undefined {
  if (!process.env.FLAKY) return undefined;
  if (call % 13 === 5) return 529;
  if (call % 29 === 7) return 429;
  if (call % 31 === 11) return 'broken off';
  if (call % 23 === 13) return 'cut';
  if (call % 41 === 17) return 500;
  return undefined;
}

/** What a thought is bound to: all that stood before it, as Sonnet 5.6 checks it. */
const bound = (req: Any, upTo: number) =>
  createHash('md5')
    .update(
      JSON.stringify([req.system, req.tools, req.messages.slice(0, upTo)], (k, v: unknown) =>
        k === 'cache_control' ? undefined : v,
      ),
    )
    .digest('hex');

/** What the endpoint would refuse, in its own words where they are known; empty when it is fine. */
export function refusal(raw: string, req: Any): string {
  if (/\\ud[89a-f][0-9a-f]{2}/i.test(raw))
    return 'The request body is not valid JSON: lone surrogate';
  if (raw.length > 32_000_000) return 'request_too_large';
  let marks = 0;
  JSON.stringify(req, (k, v: unknown) => {
    if (k === 'cache_control' && v) marks++;
    return v;
  });
  if (marks > 4) return `A maximum of 4 blocks with cache_control may be provided. Found ${marks}.`;
  if (req.max_tokens > 21_333 && !req.stream) return 'Streaming is required for long requests';
  for (const k of ['temperature', 'top_p', 'top_k']) if (k in req) return `${k} is not supported`;
  if (req.thinking?.type === 'disabled') return 'thinking.type.disabled is not supported';
  if (['any', 'tool'].includes(req.tool_choice?.type)) return 'tool_choice forces tool use';
  if (req.tool_choice && !req.tools)
    return 'tool_choice may only be specified while providing tools';
  for (const [i, b] of (Array.isArray(req.system) ? req.system : []).entries())
    if (!b.text?.trim()) return `system.${i}: text content blocks must be non-empty`;
  const names = new Set<string>();
  for (const [i, t] of (req.tools ?? []).entries()) {
    if (!NAME.test(t.name)) return `tools.${i}.custom.name: "${t.name}" does not match the pattern`;
    if (names.has(t.name)) return `tools: Tool names must be unique ("${t.name}")`;
    names.add(t.name);
    const s = t.input_schema;
    if (s?.type !== 'object')
      return `tools.${i}.custom.input_schema.type: Field required (${t.name})`;
    if (s.anyOf || s.oneOf || s.allOf)
      return `tools.${i}.custom.input_schema: no oneOf, allOf, or anyOf at the top level (${t.name})`;
    for (const k of Object.keys(s.properties ?? {}))
      if (!KEY.test(k)) return `tools.${i}.custom.input_schema.properties: "${k}" (${t.name})`;
  }
  const ms = req.messages as Any[];
  if (!ms?.length) return 'messages: at least one message is required';
  if (ms[0]?.role !== 'user') return 'messages: first message must use the "user" role';
  if (ms.at(-1)?.role === 'assistant')
    return 'This model does not support assistant message prefill';
  let owed: string[] = [];
  let pictures = 0;
  const calls = new Set<string>();
  for (const [i, m] of ms.entries()) {
    const blocks: Any[] =
      typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
    if (!blocks?.length) return `messages.${i}: all messages must have non-empty content`;
    for (const b of blocks)
      if (b.type === 'thinking' && (m.role !== 'assistant' || b.signature !== bound(req, i)))
        return `messages.${i}: thinking blocks cannot be used behind another conversation`;
    const results = blocks.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id);
    if (owed.some((id) => !results.includes(id)))
      return `messages.${i}: \`tool_use\` ids were found without \`tool_result\` blocks immediately after: ${owed.join()}`;
    if (results.some((id) => !owed.includes(id)))
      return `messages.${i}: unexpected \`tool_use_id\` found in \`tool_result\` blocks`;
    if (new Set(results).size !== results.length)
      return `messages.${i}: each tool_use must have a single result`;
    const firstOther = blocks.findIndex((b) => b.type !== 'tool_result');
    if (firstOther >= 0 && blocks.slice(firstOther).some((b) => b.type === 'tool_result'))
      return `messages.${i}: tool_result blocks must come first`;
    owed = [];
    for (const b of blocks.flatMap((x) => [x, ...(Array.isArray(x.content) ? x.content : [])])) {
      if (b.type === 'text' && !b.text?.trim())
        return `messages.${i}: text content blocks must contain non-whitespace text`;
      if (b.type === 'tool_use') {
        if (m.role !== 'assistant' || !NAME.test(b.name) || !NAME.test(b.id))
          return `messages.${i}: bad tool_use`;
        if (calls.has(b.id)) return `messages.${i}: \`tool_use\` ids must be unique`;
        if (!b.input || typeof b.input !== 'object' || Array.isArray(b.input))
          return `messages.${i}: tool_use.input must be an object`;
        calls.add(b.id);
        owed.push(b.id);
      }
      if (b.type === 'image') {
        pictures++;
        const bytes = Buffer.from(b.source.data, 'base64');
        const kind =
          bytes[0] === 0xff && bytes[1] === 0xd8
            ? 'image/jpeg'
            : bytes[0] === 0x89
              ? 'image/png'
              : 'unknown';
        if (kind !== b.source.media_type)
          return `messages.${i}: the image was specified as ${b.source.media_type}, but it appears to be ${kind}`;
        if (b.source.data.length > 10_000_000) return `messages.${i}: image exceeds 10 MB maximum`;
      }
    }
  }
  if (pictures > 100) return 'too many images';
  if (calls.size && !req.tools)
    return 'Requests which include `tool_use` or `tool_result` blocks must define tools';
  return '';
}

const TOKEN = 3.5;
/** The prompt cache: what of this request was sent, up to a marked block, in the last 5 minutes. */
class Cache {
  private readonly seen = new Map<string, number>();
  bill(req: Any) {
    const blocks: [unknown, boolean][] = [
      ...(req.tools ?? []).map((t: Any) => [t, !!t.cache_control]),
      ...(Array.isArray(req.system) ? req.system : [{ text: req.system }]).map((b: Any) => [
        b,
        !!b.cache_control,
      ]),
      ...req.messages.flatMap((m: Any) =>
        (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content).map(
          (b: Any) => [b, false],
        ),
      ),
    ] as [unknown, boolean][];
    const last = blocks.at(-1);
    if (req.cache_control && last) last[1] = true;
    const hash = createHash('md5');
    let size = 0;
    const at = blocks.map(([b, marked]) => {
      const text = JSON.stringify({ ...(b as Any), cache_control: undefined });
      // A picture costs by its size on the screen, not by its bytes.
      size += /"type":"image"/.test(text) ? 1500 : text.length / TOKEN;
      hash.update(text);
      return { key: hash.copy().digest('hex'), size, marked };
    });
    const now = Date.now();
    let read = 0;
    let end = 0;
    for (const [i, p] of at.entries()) {
      if (!p.marked) continue;
      end = p.size;
      for (let k = i; k >= Math.max(0, i - 19); k--) {
        const q = at[k];
        if (q && now - (this.seen.get(q.key) ?? 0) < 300_000) {
          read = Math.max(read, q.size);
          break;
        }
      }
    }
    for (const p of at) if (p.marked) this.seen.set(p.key, now);
    return {
      cache_read_input_tokens: Math.round(read),
      cache_creation_input_tokens: Math.round(Math.max(0, end - read)),
      input_tokens: Math.round(size - Math.max(end, read)),
    };
  }
}

/** The scripted bots behind the strict endpoint; the engine talks to it with its real client. */
export async function strictModel(cast: AgentModel, model = 'claude-sonnet-5-6') {
  const refused: string[] = [];
  const cache = new Cache();
  const thoughts = { kept: 0, steps: 0, loose: 0 };
  const faults: Record<string, number> = {};
  let call = 0;
  const server = createServer((q, s) => {
    const parts: Buffer[] = [];
    q.on('data', (d: Buffer) => parts.push(d));
    q.on('end', () => {
      const raw = Buffer.concat(parts).toString('utf8');
      const reply = (code: number, body: object) => {
        s.writeHead(code, { 'content-type': 'application/json' });
        s.end(JSON.stringify(body));
      };
      void (async () => {
        const req = JSON.parse(raw) as Any;
        const why = refusal(raw, req);
        if (why) {
          refused.push(why);
          console.log('API REFUSES', why);
          return reply(400, {
            type: 'error',
            error: { type: 'invalid_request_error', message: why },
          });
        }
        const fault = badDay(++call);
        if (fault) faults[fault] = (faults[fault] ?? 0) + 1;
        if (fault === 'broken off') return void q.socket.destroy();
        if (typeof fault === 'number') {
          if (fault === 429) s.setHeader('retry-after', '2');
          return reply(fault, { type: 'error', error: { type: 'overloaded', message: 'Busy' } });
        }
        if (fault === 'cut')
          return reply(200, {
            id: 'msg',
            type: 'message',
            role: 'assistant',
            model,
            content: [{ type: 'tool_use', id: `half${call}`, name: 'computer_write', input: {} }],
            stop_reason: 'max_tokens',
            stop_sequence: null,
            usage: { ...cache.bill(req), output_tokens: 21_000 },
          });
        // The scripts know nothing of an answer that was cut: they are asked again.
        const asked = [...(req.messages as Any[])];
        while (String(asked.at(-1)?.content).startsWith('Your last answer ran out of room'))
          asked.splice(-2);
        const answers = (req.messages as Any[]).filter((m) => m.role === 'assistant');
        thoughts.steps += answers.length;
        thoughts.kept += answers.filter((m) => m.content[0]?.type === 'thinking').length;
        const system = Array.isArray(req.system) ? req.system : [{ text: req.system }];
        const res = await cast.turn({
          system: system[0]?.text ?? '',
          volatile: system[1]?.text,
          messages: asked.map((m) => ({
            ...m,
            content: Array.isArray(m.content)
              ? m.content.filter(
                  (b: Any) =>
                    b.type !== 'thinking' && !String(b.id ?? b.tool_use_id).startsWith('beside'),
                )
              : m.content,
          })) as TurnRequest['messages'],
          tools: req.tools ?? [],
        });
        reply(200, {
          id: 'msg',
          type: 'message',
          role: 'assistant',
          model,
          content: [
            { type: 'thinking', thinking: '', signature: bound(req, req.messages.length) },
            ...res.content.map((b) => {
              if (b.type !== 'tool_use') return b;
              const asks = (req.tools as Any[]).find((x) => x.name === b.name)?.input_schema as Any;
              const input = Object.fromEntries(
                Object.entries(b.input).map(([k, v]) => [k, loose(asks?.properties?.[k], v)]),
              );
              if (JSON.stringify(input) !== JSON.stringify(b.input)) thoughts.loose++;
              return { ...b, input };
            }),
            // A careless one also calls two things at once, a harmless one after the real one.
            ...(process.env.LOOSE &&
            res.stop === 'tool_use' &&
            (req.tools as Any[]).some((x) => x.name === 'list_instruments')
              ? [{ type: 'tool_use', id: `beside${call}`, name: 'list_instruments', input: {} }]
              : []),
          ],
          stop_reason: res.stop === 'tool_use' ? 'tool_use' : 'end_turn',
          stop_sequence: null,
          usage: {
            ...cache.bill(req),
            output_tokens: Math.round(JSON.stringify(res.content).length / TOKEN) + 500,
          },
        });
      })().catch((err: unknown) =>
        reply(500, { type: 'error', error: { type: 'api_error', message: String(err) } }),
      );
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const before = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`;
  const agent = new SdkAgentModel({ provider: 'anthropic', model, apiKey: 'not-a-key' });
  if (before === undefined) delete process.env.ANTHROPIC_BASE_URL;
  else process.env.ANTHROPIC_BASE_URL = before;
  return { agent, refused, thoughts, faults, close: () => server.close() };
}
