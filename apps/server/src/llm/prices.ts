import type { Usage } from './usage.ts';

/**
 * What a model call costs in US dollars, from the providers' own price lists. Checked on
 * 27 December 2026 against platform.claude.com and api-docs.deepseek.com; a price that changes
 * there has to be changed here. Every call keeps the price it was made at.
 */
export interface Rates {
  /** Dollars per million tokens sent and not cached. */
  input: number;
  /** Per million tokens written to the provider's cache. */
  cacheWrite: number;
  /** Per million tokens read from it. */
  cacheRead: number;
  output: number;
}

const rates = (input: number, cacheWrite: number, cacheRead: number, output: number): Rates => ({
  input,
  cacheWrite,
  cacheRead,
  output,
});

/** Claude Haiku 5.5 is dearer for a prompt longer than this, cached tokens included. */
const HAIKU_LONG = 100_000;

/**
 * DeepSeek charges double at its peak hours: 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday.
 * Chinese public holidays are off-peak there; they count as peak here, so never too cheap.
 */
export function deepseekPeak(at: Date): boolean {
  const day = at.getUTCDay();
  const hour = at.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}

const doubled = (r: Rates): Rates =>
  rates(r.input * 2, r.cacheWrite * 2, r.cacheRead * 2, r.output * 2);

/** The rates of one call, or null for a model whose price is not known here. */
export function ratesOf(model: string, promptTokens: number, at: Date): Rates | null {
  const m = model.toLowerCase();
  if (/^claude-haiku-5-5\b/.test(m)) {
    return promptTokens > HAIKU_LONG ? rates(0.5, 0.625, 0.05, 2.5) : rates(0.1, 0.125, 0.01, 0.5);
  }
  if (/^claude-sonnet-5-[56]\b/.test(m)) return rates(2, 2.5, 0.1, 10);
  if (/^claude-opus-5-[56]\b/.test(m)) return rates(4, 5, 0.2, 20);
  // DeepSeek has no price for writing to its cache: it is sent at the full one.
  const deepseek = /^deepseek\b.*flash/.test(m)
    ? rates(0.15, 0.15, 0.003, 0.6)
    : /^deepseek-v4-pro\b/.test(m)
      ? rates(0.66, 0.66, 0.022, 1.98)
      : null;
  return deepseek && deepseekPeak(at) ? doubled(deepseek) : deepseek;
}

/** Kept for an hour, a token costs twice the plain price to write (Anthropic, December 2026). */
const LONG_WRITE = 2;

/** What Anthropic charges for one web search, on top of the tokens. */
const WEB_SEARCH = 0.01;

/** What one call costs in dollars; null when the model's price is not known (never a guess). */
export function dollarsOf(model: string, u: Usage, at = new Date()): number | null {
  const read = u.cachedTokens ?? 0;
  const written = Math.min(u.cacheWriteTokens ?? 0, u.inputTokens);
  const long = Math.min(u.cacheWriteLongTokens ?? 0, written);
  const r = ratesOf(model, u.inputTokens + read, at);
  if (!r) return null;
  return (
    ((u.inputTokens - written) * r.input +
      (written - long) * r.cacheWrite +
      long * r.input * LONG_WRITE +
      read * r.cacheRead +
      u.outputTokens * r.output) /
      1_000_000 +
    (u.webSearches ?? 0) * WEB_SEARCH
  );
}
