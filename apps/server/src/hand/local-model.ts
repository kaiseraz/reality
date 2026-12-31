/**
 * The little model on the person's own machine, behind llama.cpp's server. Two ways to ask it:
 * with its add-on for clicking it writes the next steps, and without it, as the plain model, it
 * answers one small question in a fixed form. Costs nothing and leaves the machine with nothing.
 */

export interface LittleModel {
  /** The next steps, one per line. */
  steps(system: string, user: string): Promise<string>;
  /** One small question, answered in the given fields. */
  judge<T extends Fields>(
    system: string,
    user: string,
    fields: T,
    tokens?: number,
  ): Promise<Partial<Answer<T>>>;
  /** Several short lines, each in the form of `line` (a GBNF rule body). */
  lines(
    system: string,
    user: string,
    line: string,
    most?: number,
    tokens?: number,
  ): Promise<string[]>;
}

type Kind = 'string' | 'integer' | 'boolean';
type Fields = Record<string, Kind>;
type Answer<T extends Fields> = {
  [K in keyof T]: T[K] extends 'string' ? string : T[K] extends 'integer' ? number : boolean;
};

/** A text starts with a letter, a number or a sign of quantity, and is never long. */
const RULES: Record<Kind, string> = {
  string: '"\\"" ( [A-Za-z0-9\u00c0-\u024f<>=~\u2265\u2264$\u20ac(+-] [^"\\\\\\n]{0,110} )? "\\""',
  integer: '[0-9]{1,2}',
  boolean: '"true" | "false"',
};

/** The form of an answer: these fields in this order, nothing else. */
export function answerForm(fields: Fields): string {
  const names = Object.keys(fields);
  const body = names.map((n, i) => `"${i ? ', ' : ''}\\"${n}\\": " f${i}`).join(' ');
  const rules = Object.values(fields).map((kind, i) => `f${i} ::= ${RULES[kind]}`);
  return [`root ::= "{" ${body} "}"`, ...rules].join('\n');
}

/** An answer takes a second or two; a machine that is busy with something else needs longer. */
const PATIENCE_MS = 45_000;

export class LlamaServer implements LittleModel {
  constructor(private readonly url: string) {}

  private async ask(
    messages: { role: 'system' | 'user'; content: string }[],
    more: Record<string, unknown>,
  ): Promise<string> {
    const res = await fetch(`${this.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(PATIENCE_MS),
      body: JSON.stringify({
        messages,
        temperature: 0,
        cache_prompt: true,
        chat_template_kwargs: { enable_thinking: false },
        ...more,
      }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      choices?: { message?: { content?: string | null } }[];
      error?: { message?: string };
    };
    if (!body.choices)
      throw new Error(`the local model: ${body.error?.message ?? `error ${res.status}`}`);
    return body.choices[0]?.message?.content ?? '';
  }

  steps(system: string, user: string): Promise<string> {
    return this.ask(both(system, user), { max_tokens: 300 });
  }

  async judge<T extends Fields>(
    system: string,
    user: string,
    fields: T,
    tokens = 120,
  ): Promise<Partial<Answer<T>>> {
    const text = await this.ask(both(system, user), {
      max_tokens: tokens,
      lora: WITHOUT_ADDON,
      grammar: answerForm(fields),
    });
    try {
      return JSON.parse(text) as Partial<Answer<T>>;
    } catch {
      return {}; // Cut off in the middle: no answer is better than half of one.
    }
  }

  async lines(system: string, user: string, line: string, most = 8, tokens = 200) {
    const text = await this.ask(both(system, user), {
      max_tokens: tokens,
      lora: WITHOUT_ADDON,
      grammar: `root ::= line{1,${most}}\nline ::= ${line} "\\n"`,
    });
    return text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  }
}

const WITHOUT_ADDON = [{ id: 0, scale: 0 }];
const both = (system: string, user: string) => [
  { role: 'system' as const, content: system },
  { role: 'user' as const, content: user },
];
