import { useEffect, useMemo, useState } from 'react';
import type { LabBench, LabExample, LabFile } from '@reality/schemas';
import { api } from '../api.ts';
import { BenchView, benchSrc, benchState } from '../chat/BenchView.tsx';
import { Icon } from '../ui/Icon.tsx';
import { LabView } from './LabView.tsx';
import { relativeTime } from '../ui/status.ts';

/** A file size people read: 820 KB, 3.4 MB. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The build plan first, then the model, then the rest by name. */
const RANK: [RegExp, number][] = [
  [/\.pdf$/i, 0],
  [/\.(step|stp)$/i, 1],
  [/\.(glb|stl)$/i, 2],
  [/\.csv$/i, 3],
];
const rank = (f: Pick<LabFile, 'name'>) => RANK.find(([re]) => re.test(f.name))?.[1] ?? 9;
export const orderedFiles = <F extends Pick<LabFile, 'name'>>(files: F[]): F[] =>
  [...files].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

const STATE_LABEL = { working: 'at work', done: 'done', failed: 'stopped' } as const;

/** Where an example's files are served, one by one. */
const exampleSrc = (e: LabExample) => `/api/lab/examples/${e.id}/`;

/** The files under the picked bench, to take away. */
function Downloads({ files }: { files: { href: string; name: string; sizeBytes: number }[] }) {
  if (files.length === 0) return null;
  return (
    <ul className="plain lab-files" aria-label="Downloads">
      {orderedFiles(files).map((f) => (
        <li key={f.href}>
          <a className="chip" href={f.href} download={f.name}>
            <Icon name="file" /> {f.name} <small className="muted">{fileSize(f.sizeBytes)}</small>
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * The lab: every bench the person's bots built, from every chat, in one place. Pick one on the
 * left and it opens in the provebench viewer with its checks and parts; its build plan, model and
 * tables are there to download. A second tab holds the examples that ship with the app.
 */
export function LabPage({ openChat }: { openChat: (id: string) => void }) {
  const [benches, setBenches] = useState<LabBench[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [examples, setExamples] = useState<LabExample[]>([]);
  /** Null until the person picks a tab: their own work first, the examples while there is none. */
  const [tab, setTab] = useState<'bots' | 'examples' | null>(null);
  const [pickedExample, setPickedExample] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .labExamples()
      .then((list) => alive && setExamples(list))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      api
        .lab()
        .then((list) => {
          if (!alive) return;
          setBenches(list);
          setError(null);
          // While a bench works, its files and status change: look again.
          if (list.some((b) => benchState(b) === 'working')) timer = setTimeout(load, 8000);
        })
        .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  const needle = q.trim().toLowerCase();
  const shown = useMemo(
    () =>
      (benches ?? []).filter(
        (b) =>
          !needle ||
          `${b.title} ${b.chatTitle} ${b.botName ?? ''} ${b.card?.engine ?? ''}`
            .toLowerCase()
            .includes(needle),
      ),
    [benches, needle],
  );
  const bench = shown.find((b) => b.taskId === picked) ?? shown[0];
  const shownExamples = examples.filter(
    (e) => !needle || `${e.title} ${e.kind} ${e.description}`.toLowerCase().includes(needle),
  );
  const example = shownExamples.find((e) => e.id === pickedExample) ?? shownExamples[0];
  const view = tab ?? (benches?.length === 0 && examples.length > 0 ? 'examples' : 'bots');

  return (
    <div className="page lab-page">
      <header className="page-head">
        <div className="grow">
          <h1>Lab</h1>
          <p>
            Everything your bots built at the bench, from every chat: open a model in 3D with every
            number measured twice, and take its build plan, model and tables with you.
          </p>
        </div>
      </header>
      {error && (
        <p className="callout tone-bad" role="alert">
          <Icon name="alert" /> <span>{error}</span>
        </p>
      )}
      {benches && (
        <div className="lab-page-split">
          <aside className="lab-list" aria-label="Benches">
            <div className="seg" role="tablist" aria-label="What to show">
              <button
                className={view === 'bots' ? 'on' : ''}
                role="tab"
                aria-selected={view === 'bots'}
                onClick={() => setTab('bots')}
              >
                Your bots <small className="muted">{benches.length}</small>
              </button>
              <button
                role="tab"
                className={view === 'examples' ? 'on' : ''}
                aria-selected={view === 'examples'}
                onClick={() => setTab('examples')}
              >
                Examples <small className="muted">{examples.length}</small>
              </button>
            </div>
            <input
              aria-label="Find a bench"
              placeholder="Find…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {view === 'examples' ? (
              <ul className="plain">
                {shownExamples.map((e) => (
                  <li key={e.id}>
                    <button
                      className={`lab-row ${e === example ? 'active' : ''}`}
                      aria-current={e === example ? 'true' : undefined}
                      onClick={() => setPickedExample(e.id)}
                    >
                      <span className="grow">
                        <strong>{e.title}</strong>
                        <small className="muted">
                          {e.kind} · {e.checks} checks passed
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
                {shownExamples.length === 0 && <li className="muted">Nothing matches “{q}”.</li>}
              </ul>
            ) : (
              <ul className="plain">
                {shown.map((b) => {
                  const st = benchState(b);
                  return (
                    <li key={b.taskId}>
                      <button
                        className={`lab-row ${b === bench ? 'active' : ''}`}
                        aria-current={b === bench ? 'true' : undefined}
                        onClick={() => setPicked(b.taskId)}
                      >
                        <span className={`lab-dot ${st}`} title={STATE_LABEL[st]} />
                        <span className="grow">
                          {/* A result's own title is generic (Printed circuit board): its chat says which. */}
                          <strong>{b.card ? b.chatTitle : b.title}</strong>
                          <small className="muted">
                            {b.card ? `${b.title} · ` : ''}
                            {b.botName ?? 'Bot'} · {b.card ? '' : `${b.chatTitle} · `}
                            {relativeTime(b.createdAt)}
                          </small>
                        </span>
                      </button>
                    </li>
                  );
                })}
                {shown.length === 0 && needle && <li className="muted">Nothing matches “{q}”.</li>}
                {benches.length === 0 && (
                  <li className="muted">
                    Nothing built yet. Ask your lead for a part, a board or a whole build plan; when
                    a bot works at the bench, it shows up here.
                  </li>
                )}
              </ul>
            )}
          </aside>
          {view === 'examples' && example && (
            <section className="lab-bench" aria-label={example.title}>
              <div className="lab-bar">
                <strong>{example.title}</strong>
                <span className="muted grow">Example. {example.note}</span>
              </div>
              <div className="lab-viewer">
                <BenchView key={example.id} src={exampleSrc(example)} panel />
              </div>
              <Downloads
                files={example.files
                  .filter((f) => !/^(scene|checks)\.json$/.test(f.name))
                  .map((f) => ({ ...f, href: `${exampleSrc(example)}${f.name}?download=1` }))}
              />
            </section>
          )}
          {view === 'bots' && bench && (
            <section className="lab-bench" aria-label={bench.title}>
              <div className="lab-bar">
                <strong className="grow">{bench.title}</strong>
                <span className={`lab-state ${benchState(bench)}`}>
                  {STATE_LABEL[benchState(bench)]}
                </span>
                <button className="btn-ghost" onClick={() => openChat(bench.chatId)}>
                  <Icon name="message" /> Open chat
                </button>
              </div>
              <div className={`lab-viewer ${bench.card ? 'result' : ''}`}>
                {bench.card ? (
                  <LabView key={bench.taskId} card={bench.card} large />
                ) : (
                  <BenchView key={bench.taskId} src={benchSrc(bench)} panel />
                )}
              </div>
              <Downloads
                files={bench.files.map((f) => ({ ...f, href: `/api/files/${f.id}?download=1` }))}
              />
            </section>
          )}
        </div>
      )}
    </div>
  );
}
