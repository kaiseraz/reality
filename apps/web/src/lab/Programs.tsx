import { useEffect, useState } from 'react';
import type { LabPrograms } from '@reality/schemas';
import { api } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';

const num = (v: number | null) => (v === null ? '–' : Number(v.toPrecision(5)).toString());
/** tip_deflection_mm reads as "tip deflection". */
export const plain = (quantity: string) =>
  quantity
    .replace(/__[0-9a-f]{6}$/, '')
    .replace(/_(mm|A|nm|eV|K|Hz|Pa|MPa|N)$/, '')
    .replace(/_/g, ' ');

/** What a program's word is worth here, in a few words. */
export function standing(o: LabPrograms['offers'][number]): string {
  const hit = o.cases.filter((c) => c.ok).length;
  if (o.status === 'new') return 'not examined yet';
  if (o.status === 'failed') return `did not pass, ${hit} of ${o.cases.length} known answers`;
  return `${hit} of ${o.cases.length} known answers${o.fittedTo ? ', but fitted: counts for nothing' : ''}`;
}

/**
 * Who computes on the bench, question by question: who passed the exam, on which cases, and
 * where one more program is missing. Nothing on this list was put there by hand.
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
  if (!data || (data.offers.length === 0 && data.needs.length === 0)) return null;
  const quantities = [...new Set([...data.needs, ...data.offers].map((x) => x.quantity))];
  return (
    <div className="lab-programs small">
      {quantities.map((q) => {
        const need = data.needs.find((n) => n.quantity === q);
        const offers = data.offers.filter((o) => o.quantity === q);
        const met = need?.status === 'met';
        return (
          <details key={q}>
            <summary title={need?.asks}>
              <Icon name={met ? 'check' : 'search'} /> <b>{plain(q)}</b>{' '}
              <span className="muted">
                {offers
                  .filter((o) => o.status === 'passed' && !o.fittedTo)
                  .map((o) => o.name)
                  .join(' and ') || 'nobody yet'}
                {met ? '' : ', one more program is missing'}
              </span>
            </summary>
            {offers.map((o) => (
              <div key={o.id}>
                <b>{o.name}</b> <span className="muted">{standing(o)}</span>
                <table className="instrument-cases">
                  <tbody>
                    {o.cases.map((c) => (
                      <tr key={c.name} title={c.source}>
                        <td>{c.ok ? '✓' : '✗'}</td>
                        <td>{c.name}</td>
                        <td className="muted">
                          {num(c.got)} against {num(c.expected)} {need?.unit}
                          {c.off_pct === null ? '' : `, ${c.off_pct.toFixed(2)}% off`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {need && !met && (
              <p className="muted">
                {need.note}
                {need.status === 'looking' || data.buying
                  ? ''
                  : ' Searching by itself is switched off, so nothing is downloaded.'}
              </p>
            )}
          </details>
        );
      })}
    </div>
  );
}
