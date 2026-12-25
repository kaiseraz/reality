import { useEffect, useState } from 'react';
import type { LabPrograms } from '@reality/schemas';
import { api } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';

const num = (v: number | null) => (v === null ? '–' : Number(v.toPrecision(5)).toString());
/** tip_deflection_mm reads as "tip deflection". */
export const plain = (quantity: string) =>
  quantity.replace(/_(mm|A|nm|eV|K|Pa|MPa|N)$/, '').replace(/_/g, ' ');

/** What a program's word is worth here, in a few words. */
export function standing(o: LabPrograms['offers'][number]): string {
  const hit = o.cases.filter((c) => c.ok).length;
  if (o.status === 'new') return 'not examined yet';
  if (o.status === 'failed') return `did not pass, ${hit} of ${o.cases.length} known answers`;
  return `${hit} of ${o.cases.length} known answers${o.fittedTo ? ', but fitted: counts for nothing' : ''}`;
}

/**
 * The other programs on the bench: who passed the exam, on which cases, and which questions
 * nobody here can second yet. Nothing on this list was put there by hand.
 */
export function Programs() {
  const [data, setData] = useState<LabPrograms | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .labPrograms()
      .then((d) => alive && setData(d))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const missing = data?.needs.filter((n) => n.status !== 'met') ?? [];
  if (!data || (data.offers.length === 0 && missing.length === 0)) return null;
  return (
    <div className="lab-programs small">
      {data.offers.map((o) => (
        <details key={`${o.id}:${o.quantity}`}>
          <summary>
            <Icon name={o.status === 'passed' ? 'check' : 'alert'} /> <b>{o.name}</b> on{' '}
            {plain(o.quantity)} <span className="muted">{standing(o)}</span>
          </summary>
          <table className="instrument-cases">
            <tbody>
              {o.cases.map((c) => (
                <tr key={c.name} title={c.source}>
                  <td>{c.ok ? '✓' : '✗'}</td>
                  <td>{c.name}</td>
                  <td className="muted">
                    {num(c.got)} against {num(c.expected)}
                    {c.off_pct === null ? '' : `, ${c.off_pct.toFixed(2)}% off`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {o.status === 'failed' && <p className="muted">{o.note}</p>}
        </details>
      ))}
      {missing.map((n) => (
        <p key={n.quantity} title={n.asks}>
          <Icon name="search" /> <b>Missing:</b> a second program for {plain(n.quantity)}.{' '}
          <span className="muted">
            {n.note}{' '}
            {n.status === 'looking' || data.buying
              ? ''
              : 'Searching by itself is switched off, so nothing is downloaded.'}
          </span>
        </p>
      ))}
    </div>
  );
}
