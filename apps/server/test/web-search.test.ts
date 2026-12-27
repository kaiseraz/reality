import { describe, expect, it } from 'vitest';
import {
  hitsText,
  readHits,
  reaches,
  SearchLine,
  searchCommand,
  searchOpen,
} from '../src/computer/web-search.ts';

const hit = (href: string, title: string, snippet: string) => `
  <td><a rel="nofollow" href="${href}" class='result-link'>${title}</a></td></tr>
  <tr><td>&nbsp;</td><td class='result-snippet'>
    ${snippet}
  </td></tr><tr><td><span class='link-text'>shown address</span></td></tr>`;
const via = (url: string) =>
  `//duckduckgo.com/l/?uddg=${encodeURIComponent(url)}&amp;rut=b7b18b93cee1`;
const PAGE = `<html><table>
${hit('https://duckduckgo.com/y.js?ad_domain=shop.example', 'Buy rockets', 'An advertisement')}
${hit(via('https://en.wikipedia.org/wiki/Falcon_9'), 'Falcon 9 - Wikipedia', '<b>Falcon</b> <b>9</b> &amp; its two <b>stages</b>&#x27; sizes.')}
${hit(via('https://en.wikipedia.org/wiki/Falcon_9'), 'The same again', 'Twice')}
${hit(via('https://www.spacex.com/vehicles/falcon-9/'), 'SpaceX', 'Overview')}
</table></html>`;

describe('the web search of a bot', () => {
  it('reads the results of the page: addresses, titles and lines, no advertisement', () => {
    expect(readHits(PAGE)).toEqual([
      {
        url: 'https://en.wikipedia.org/wiki/Falcon_9',
        title: 'Falcon 9 - Wikipedia',
        snippet: "Falcon 9 & its two stages' sizes.",
      },
      { url: 'https://www.spacex.com/vehicles/falcon-9/', title: 'SpaceX', snippet: 'Overview' },
    ]);
    expect(readHits('<html>please wait</html>')).toEqual([]);
  });

  it('keeps a query inside its quotes, whatever is in it', () => {
    const c = searchCommand(`it's "$(reboot)"; rm -rf ~`);
    expect(c).toMatch(/^curl [^']*'https:\/\/lite\.duckduckgo\.com\/lite\/\?q=[^']*'$/);
    expect(c).not.toContain('$(');
  });

  it('asks one after the other, and nothing twice', async () => {
    const line = new SearchLine(20, 60);
    const asked: { q: string; at: number }[] = [];
    let open = 0;
    let most = 0;
    const get = (q: string, page: string) => () => {
      asked.push({ q, at: performance.now() });
      most = Math.max(most, ++open);
      return new Promise<string>((r) => setTimeout(() => r(page), 5)).finally(() => open--);
    };
    const [a, b, c, d] = await Promise.all([
      line.ask('Falcon 9', get('a', PAGE)),
      line.ask('falcon  9 ', get('b', PAGE)),
      line.ask('Starship', get('c', '<html>please wait</html>')),
      line.ask('Starship', get('d', PAGE)),
    ]);
    expect(b).toEqual(a);
    expect(a.hits).toHaveLength(2);
    // No answer is not "nothing found", and it is not kept.
    expect(c).toEqual({ hits: [], none: false });
    expect(d.hits).toHaveLength(2);
    expect(asked.map((x) => x.q)).toEqual(['a', 'c', 'd']);
    expect(most).toBe(1);
    expect(asked[1]!.at - asked[0]!.at).toBeGreaterThan(18);
    expect(asked[2]!.at - asked[1]!.at).toBeGreaterThan(55);
    // A search that broke off does not hold up the next one.
    const broken = line.ask('x', () => Promise.reject(new Error('gone')));
    await expect(broken).rejects.toThrow('gone');
    expect((await line.ask('y', async () => 'No more results.')).none).toBe(true);
  });

  it('leaves an engine alone that asks for a human, and turns to one open to programs', async () => {
    const line = new SearchLine(1, 1);
    let asked = 0;
    const page = async () => {
      asked++;
      return 'Please complete the following challenge to confirm this search was made by a human.';
    };
    expect(await line.ask('Falcon 9', page)).toEqual({ hits: [], none: false });
    expect(await line.ask('Starship', page)).toEqual({ hits: [], none: false });
    expect(asked).toBe(1);

    const urls: URL[] = [];
    const get = (async (url: URL) => {
      urls.push(url);
      const any = url.searchParams.get('srsearch')?.includes(' OR ');
      const search = any ? [{ title: 'Falcon 9', snippet: '<b>Falcon</b> &amp; stages' }] : [];
      return new Response(JSON.stringify({ query: { search } }));
    }) as unknown as typeof fetch;
    const hits = await searchOpen('Falcon 9 "length"?', get);
    expect(urls.map((u) => u.searchParams.get('srsearch'))).toEqual([
      'Falcon 9 length',
      'Falcon OR 9 OR length',
    ]);
    expect(hits).toEqual([
      {
        title: 'Falcon 9',
        url: 'https://en.wikipedia.org/wiki/Falcon_9',
        snippet: 'Falcon & stages',
      },
    ]);
    expect(hitsText('x', hits, ['wikipedia.org'], true)).toContain('lets no programs in');
  });

  it('says which sites are still closed, so that they are asked for together', () => {
    expect(reaches(['wikipedia.org'], 'https://en.wikipedia.org/wiki/X')).toBe(true);
    expect(reaches(['wikipedia.org'], 'https://notwikipedia.org/')).toBe(false);
    const text = hitsText('falcon 9', readHits(PAGE), ['wikipedia.org']);
    expect(text).toContain('Not open yet: spacex.com.');
    expect(text.match(/not open to your computer yet/g)).toHaveLength(1);
  });
});
