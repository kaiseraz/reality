import { Fragment, useCallback, useEffect, useState } from 'react';
import { api, type ProjectSpending, type Spending, type Spent } from './api.ts';
import { nameOfPath } from './ProjectPicker.tsx';
import { LocalHandCard } from './LocalHandCard.tsx';
import { Icon } from './ui/Icon.tsx';
import { relativeTime } from './ui/status.ts';

/** Dollars to the cent, and to a hundredth of a cent where a cent says too little. */
export function dollars(v: number): string {
  if (v === 0) return '$0.00';
  if (v < 0.0001) return '< $0.0001';
  return `$${v.toFixed(v < 1 ? 4 : 2)}`;
}

/** 1234 → 1.2k, 5600000 → 5.60M. */
export function tokens(v: number): string {
  if (v < 1000) return String(v);
  return v < 1_000_000 ? `${(v / 1000).toFixed(1)}k` : `${(v / 1_000_000).toFixed(2)}M`;
}

function lasted(p: ProjectSpending): string {
  const min = Math.round((Date.parse(p.lastAt) - Date.parse(p.firstAt)) / 60_000);
  if (min < 1) return '< 1 min';
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

export function titleOf(p: Pick<ProjectSpending, 'title' | 'kind'>): string {
  if (p.kind === 'other') return 'Not tied to a project';
  return p.title ?? 'Deleted since';
}

const RANGES = [
  ['today', 'Today'],
  ['week', '7 days'],
  ['month', '30 days'],
  ['all', 'All'],
] as const;
type RangeName = (typeof RANGES)[number][0];

/** Where a range starts; today is the person's own day. */
function startOf(range: RangeName): string | undefined {
  if (range === 'all') return undefined;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (range !== 'today') d.setDate(d.getDate() - (range === 'week' ? 6 : 29));
  return d.toISOString();
}

const REFRESH_MS = 4000;

function Counts({ s }: { s: Spent }) {
  return (
    <>
      <td className="number">
        <strong>{s.unpriced === s.calls ? 'unknown' : dollars(s.usd)}</strong>
        {s.unpriced > 0 && s.unpriced < s.calls && (
          <span title={`${s.unpriced} calls have no known price`}> +?</span>
        )}
      </td>
      <td className="number">{s.calls}</td>
      <td className="number">{tokens(s.inputTokens)}</td>
      <td className="number">{tokens(s.cachedTokens)}</td>
      <td className="number">{tokens(s.outputTokens)}</td>
    </>
  );
}

/** What the models cost, project by project, while it happens. */
export function CostsPage({ openChat }: { openChat: (id: string) => void }) {
  const [range, setRange] = useState<RangeName>('today');
  const [data, setData] = useState<Spending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      api
        .spending(startOf(range))
        .then((d) => {
          if (!live) return;
          setData(d);
          setError(null);
        })
        .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [range]);

  const toggle = useCallback((key: string) => setOpen((o) => (o === key ? null : key)), []);

  // Averages are for real jobs: what belongs to no project is not one.
  const jobs = data?.projects.filter((p) => p.kind !== 'other' && p.unpriced < p.calls) ?? [];
  const mean = jobs.length ? jobs.reduce((s, p) => s + p.usd, 0) / jobs.length : 0;
  const dearest = jobs[0];

  return (
    <div className="page costs">
      <header className="page-head">
        <div className="grow">
          <h1>Costs</h1>
          <p>What each project costs at the model provider, counted call by call. Live.</p>
        </div>
        <a className="btn" href={api.spendingCsv(startOf(range))} download>
          <Icon name="file" size={14} /> CSV
        </a>
      </header>
      <LocalHandCard />
      <div className="theme-switch costs-range" role="group" aria-label="Time">
        {RANGES.map(([id, label]) => (
          <button key={id} aria-pressed={range === id} onClick={() => setRange(id)}>
            {label}
          </button>
        ))}
      </div>
      {error && (
        <p className="callout tone-bad" role="alert">
          Costs could not be loaded: {error}
        </p>
      )}
      {data && (
        <>
          <dl className="costs-tiles">
            <div className="card">
              <dt>Total</dt>
              <dd>{dollars(data.total.usd)}</dd>
              <span className="muted">
                {data.total.calls} calls ·{' '}
                {tokens(data.total.inputTokens + data.total.outputTokens)} tokens
              </span>
            </div>
            <div className="card">
              <dt>Average per project</dt>
              <dd>{dollars(mean)}</dd>
              <span className="muted">
                {jobs.length} {jobs.length === 1 ? 'project' : 'projects'}
              </span>
            </div>
            <div className="card">
              <dt>Most expensive</dt>
              <dd>{dollars(dearest?.usd ?? 0)}</dd>
              <span className="muted costs-cut">{dearest ? titleOf(dearest) : 'none yet'}</span>
            </div>
          </dl>
          {data.unknownModels.length > 0 && (
            <p className="callout tone-warn" role="status">
              No price known for {data.unknownModels.join(', ')}: these calls are not in the total.
            </p>
          )}
          {data.total.unpriced > 0 && data.unknownModels.length === 0 && (
            <p className="muted">
              {data.total.unpriced} calls are from before costs were tracked and are not in the
              total.
            </p>
          )}
          {data.projects.length === 0 ? (
            <p className="muted">
              No model calls in this time. Start a project and it shows up here.
            </p>
          ) : (
            <div className="table-wrap card">
              <table>
                <thead>
                  <tr>
                    <th>Project</th>
                    <th className="number">Cost</th>
                    <th className="number">Calls</th>
                    <th className="number">Tokens in</th>
                    <th className="number">from cache</th>
                    <th className="number">Tokens out</th>
                    <th className="number">Active</th>
                  </tr>
                </thead>
                <tbody>
                  {data.projects.map((p) => {
                    const key = `${p.kind}:${p.id ?? ''}`;
                    return (
                      <Fragment key={key}>
                        <tr>
                          <td>
                            <button
                              className="costs-project"
                              aria-expanded={open === key}
                              title={titleOf(p)}
                              onClick={() => toggle(key)}
                            >
                              <span aria-hidden>{open === key ? '▾' : '▸'}</span>
                              <span className="costs-cut">{titleOf(p)}</span>
                            </button>
                            {(p.folder ?? p.owner) && (
                              <span className="muted costs-sub">
                                {[p.folder && nameOfPath(p.folder), p.owner]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            )}
                          </td>
                          <Counts s={p} />
                          <td className="number" title={`Last call ${relativeTime(p.lastAt)}`}>
                            {lasted(p)}
                          </td>
                        </tr>
                        {open === key && (
                          <>
                            {p.bots.map((b, i) => (
                              <tr key={`b${i}`} className="costs-detail">
                                <td>{b.name ?? 'Planning and checks'}</td>
                                <Counts s={b} />
                                <td />
                              </tr>
                            ))}
                            {p.models.map((m) => (
                              <tr key={m.model} className="costs-detail">
                                <td>Model: {m.model}</td>
                                <Counts s={m} />
                                <td />
                              </tr>
                            ))}
                            {p.kind === 'chat' && p.id && p.title !== null && (
                              <tr className="costs-detail">
                                <td colSpan={7}>
                                  <button
                                    className="btn-ghost"
                                    onClick={() => openChat(p.id ?? '')}
                                  >
                                    Open the chat <Icon name="arrow" size={13} />
                                  </button>
                                </td>
                              </tr>
                            )}
                          </>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {data.users.some((u) => u.email) && (
            <>
              <h2>By account</h2>
              <div className="table-wrap card">
                <table>
                  <thead>
                    <tr>
                      <th>Account</th>
                      <th className="number">Cost</th>
                      <th className="number">Calls</th>
                      <th className="number">Tokens in</th>
                      <th className="number">from cache</th>
                      <th className="number">Tokens out</th>
                      <th className="number">Projects</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.users.map((u) => (
                      <tr key={u.email ?? ''}>
                        <td>{u.email ?? 'No account'}</td>
                        <Counts s={u} />
                        <td className="number">{u.projects}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <p className="muted costs-note">
            List prices in US dollars, without tax and without the machines the bots work on. The
            provider&apos;s bill is what counts; its days are in UTC.
          </p>
        </>
      )}
    </div>
  );
}
