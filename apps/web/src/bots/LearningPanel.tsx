import { useCallback, useEffect, useState } from 'react';
import { api, type CheckLesson, type InstrumentView, type SharedToolView } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';

/**
 * What the team learned by itself: the mistakes Reality's checks found, which every bot reads
 * before it works, and the tools bots built and shared once their check proved itself. Yours to
 * read, and to take back what should not keep steering the team.
 */
export function LearningPanel() {
  const [data, setData] = useState<{
    lessons: CheckLesson[];
    tools: SharedToolView[];
    instruments?: InstrumentView[];
  } | null>(null);

  const load = useCallback(() => {
    api
      .learning()
      .then(setData)
      .catch(() => setData({ lessons: [], tools: [], instruments: [] }));
  }, []);
  useEffect(load, [load]);

  if (!data) return null;
  const active = data.tools.filter((t) => t.status === 'active');
  const withdrawn = data.tools.filter((t) => t.status === 'withdrawn');
  return (
    <div className="card team-memory learning">
      <strong>What your team learned</strong>
      <p className="muted small">
        Written by code, not by a bot: a check that failed becomes a lesson, a tool counts as shared
        only once its check tells a right result from a wrong one.
      </p>

      <div>
        <strong className="small">Lessons from the checks</strong>
        {data.lessons.length === 0 ? (
          <p className="muted small">Nothing yet. Every finding of a check lands here.</p>
        ) : (
          <ul className="plain memory-list small">
            {data.lessons.map((l) => (
              <li key={`${l.domain}:${l.key}`}>
                <span>
                  <span className="learning-count" title="How often the checks found it">
                    {l.count}×
                  </span>{' '}
                  <span className="muted">{l.domain}:</span> {l.text}
                </span>
                <button
                  className="btn-ghost btn-icon"
                  aria-label="Forget this lesson"
                  title="Forget this"
                  onClick={() =>
                    void api
                      .forgetLesson(l.domain, l.key)
                      .catch(() => undefined)
                      .then(load)
                  }
                >
                  <Icon name="x" size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <strong className="small">Shared tools</strong>
        {active.length === 0 ? (
          <p className="muted small">None yet. A bot shares a tool once its check holds.</p>
        ) : (
          <ul className="plain memory-list small">
            {active.map((t) => (
              <li key={t.name}>
                <span>
                  <code>{t.name}</code> <span className="muted">by {t.author}</span>
                  <br />
                  {t.description}
                  <br />
                  <span className="muted">
                    used {t.uses}× · {t.checkFails} failed check{t.checkFails === 1 ? '' : 's'}
                  </span>
                </span>
                <button
                  className="btn-ghost btn-icon"
                  aria-label={`Withdraw ${t.name}`}
                  title="Withdraw for every bot"
                  onClick={() => {
                    if (!window.confirm(`Withdraw ${t.name} for every bot?`)) return;
                    void api
                      .withdrawTool(t.name)
                      .catch(() => undefined)
                      .then(load);
                  }}
                >
                  <Icon name="x" size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {withdrawn.length > 0 && (
          <details className="small">
            <summary className="muted">{withdrawn.length} withdrawn</summary>
            <ul className="plain memory-list">
              {withdrawn.map((t) => (
                <li key={t.name}>
                  <span>
                    <code>{t.name}</code>{' '}
                    <span className="muted">— {t.lastFailure || 'withdrawn'}</span>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      <InstrumentList instruments={data.instruments ?? []} reload={load} />
    </div>
  );
}

const num = (v: number | null) => (v === null ? '–' : Number(v.toPrecision(6)).toString());

/**
 * Programs Reality fetched for itself (a circuit simulator, a chemistry code) and how each did
 * on its calibration: what it computed against the answer known without it.
 */
function InstrumentList({
  instruments,
  reload,
}: {
  instruments: InstrumentView[];
  reload: () => void;
}) {
  return (
    <div>
      <strong className="small">Instruments</strong>
      {instruments.length === 0 ? (
        <p className="muted small">
          None yet. When a task needs a program no lab engine has, a bot fetches it from Debian; it
          counts once it hit three known answers.
        </p>
      ) : (
        <ul className="plain memory-list small">
          {instruments.map((i) => (
            <li key={i.id}>
              <span>
                <code>{i.id}</code>{' '}
                <span className={`instrument-status instrument-${i.status}`}>
                  {i.status === 'calibrated'
                    ? 'calibrated'
                    : i.status === 'failed'
                      ? 'not calibrated'
                      : 'fetched, not calibrated'}
                </span>{' '}
                <span className="muted">
                  by {i.author} · {i.pins.join(', ')} · {i.megabytes} MB · run {i.runs}×
                  {i.probes ? ` · looked into ${i.probes}×` : ''}
                </span>
                <br />
                {i.purpose}
                {i.cases.length > 0 && (
                  <table className="instrument-cases">
                    <tbody>
                      {i.cases.map((c) => (
                        <tr key={c.name} title={c.problem || c.source}>
                          <td>{c.ok ? '✓' : '✗'}</td>
                          <td>{c.name}</td>
                          <td className="muted">
                            {c.values
                              .map(
                                (v) =>
                                  `${v.key} ${num(v.instrument)} vs ${num(v.reference)}${v.devPct === null ? '' : ` (${v.devPct.toPrecision(2)} %)`}`,
                              )
                              .join(', ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {i.note && <span className="muted">{i.note}</span>}
              </span>
              {i.status !== 'failed' && (
                <button
                  className="btn-ghost btn-icon"
                  aria-label={`Withdraw ${i.id}`}
                  title="Withdraw: it runs again only after a new calibration"
                  onClick={() => {
                    if (
                      !window.confirm(
                        `Withdraw ${i.id}? It runs again only after a new calibration.`,
                      )
                    )
                      return;
                    void api
                      .withdrawInstrument(i.id)
                      .catch(() => undefined)
                      .then(reload);
                  }}
                >
                  <Icon name="x" size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
