import { useState } from 'react';
import type { ChatCard } from '@reality/schemas';
import { Icon } from '../ui/Icon.tsx';

type Collected = Extract<ChatCard, { kind: 'collected' }>;
const SHOWN = 6;

const site = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};
/** Only the web: an address a page gave is never run. */
const safe = (url: string) => (/^https?:\/\//i.test(url) ? url : undefined);

/** What a bot took out of many pages: every value opens its page at the place it stands. */
export function CollectedCard({ card }: { card: Collected }) {
  const [all, setAll] = useState(false);
  const rows = all ? card.rows : card.rows.slice(0, SHOWN);
  return (
    <div className="chat-card collected">
      <div className="chat-card-head">
        <Icon name="search" size={15} />
        <strong>{card.about}</strong>
        <span className="muted small">{card.pages} pages read</span>
      </div>
      <div className="collected-table">
        <table>
          <thead>
            <tr>
              <th>Page</th>
              {card.columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.url}>
                <td>
                  <a href={safe(r.url)} target="_blank" rel="noreferrer">
                    {r.title}
                  </a>
                  <small>{site(r.url)}</small>
                </td>
                {r.values.map((v, i) => (
                  <td key={card.columns[i]}>
                    {v ? (
                      <a
                        className="collected-value"
                        href={safe(v.link)}
                        target="_blank"
                        rel="noreferrer"
                        title={
                          v.unsure ? `${v.quote} (the page names it differently: check)` : v.quote
                        }
                      >
                        {v.value}
                        {v.unsure && ' ?'}
                      </a>
                    ) : (
                      <span className="muted">–</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {card.rows.length > SHOWN && (
        <button onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${card.rows.length}`}
        </button>
      )}
    </div>
  );
}
