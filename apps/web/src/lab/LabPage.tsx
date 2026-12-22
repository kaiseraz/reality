import { useEffect, useMemo, useState } from 'react';
import type { LabBench, LabFile } from '@reality/schemas';
import { api } from '../api.ts';
import { BenchView, benchState } from '../chat/BenchView.tsx';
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
const rank = (f: LabFile) => RANK.find(([re]) => re.test(f.name))?.[1] ?? 9;
export const orderedFiles = (files: LabFile[]) =>
  [...files].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

const STATE_LABEL = { working: 'at work', done: 'done', failed: 'stopped' } as const;

/**
 * The lab: every bench the person's bots built, from every chat, in one place. Pick one on the
 * left and it opens in the provebench viewer with its checks and parts; its build plan, model and
 * tables are there to download.
 */
export function LabPage({ openChat }: { openChat: (id: string) => void }) {
  const [benches, setBenches] = useState<LabBench[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [q, setQ] = useState('');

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
      {benches && benches.length === 0 && (
        <p className="muted">
          Nothing built yet. Ask your lead for a part, a board or a whole build plan; when a bot
          works at the bench, it shows up here.
        </p>
      )}
      {benches && benches.length > 0 && (
        <div className="lab-page-split">
          <aside className="lab-list" aria-label="Benches">
            <input
              aria-label="Find a bench"
              placeholder="Find…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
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
              {shown.length === 0 && <li className="muted">Nothing matches “{q}”.</li>}
            </ul>
          </aside>
          {bench && (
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
                  <BenchView key={bench.taskId} bench={bench} panel />
                )}
              </div>
              {bench.files.length > 0 && (
                <ul className="plain lab-files" aria-label="Downloads">
                  {orderedFiles(bench.files).map((f) => (
                    <li key={f.id}>
                      <a className="chip" href={`/api/files/${f.id}?download=1`} download={f.name}>
                        <Icon name="file" /> {f.name}{' '}
                        <small className="muted">{fileSize(f.sizeBytes)}</small>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
