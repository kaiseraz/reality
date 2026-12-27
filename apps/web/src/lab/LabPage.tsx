import { useEffect, useMemo, useState } from 'react';
import type {
  LabBench,
  LabCard,
  LabExample,
  LabExperiment,
  LabFile,
  LabSketch,
  LabValidation,
} from '@reality/schemas';
import { api } from '../api.ts';
import { BenchView, benchSrc, benchState } from '../chat/BenchView.tsx';
import { SketchDecision, sketchLine } from '../chat/SketchCard.tsx';
import { Icon } from '../ui/Icon.tsx';
import { AdoptedBench } from './AdoptedBench.tsx';
import { NewExperiment } from './NewExperiment.tsx';
import { Programs } from './Programs.tsx';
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

/** The files under the picked bench, to take away. */
function Downloads({ files }: { files: { href: string; name: string; sizeBytes: number }[] }) {
  if (files.length === 0) return null;
  return (
    <ul className="plain lab-files" aria-label="Downloads">
      {orderedFiles(files).map((f) => (
        <li key={f.href}>
          <a className="chip" href={f.href} download={f.name}>
            <Icon name="file" /> {f.name}
            {f.sizeBytes > 0 && <small className="muted">{fileSize(f.sizeBytes)}</small>}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** One line of the lab's list, whether a bot of the person built it or it ships with the app. */
export interface LabItem {
  key: string;
  group: string;
  title: string;
  detail: string;
  state: 'working' | 'done' | 'failed' | 'unchecked';
  /** What the state means for this one, in words. */
  stateLabel: string;
  bench?: LabBench;
  example?: LabExample;
  /** An experiment this person started here, with what the bench concluded. */
  run?: LabExperiment;
  /** What a team of this person is going to build. */
  sketch?: LabSketch;
  /** Where its bundle is served, file by file. */
  src: string;
}

const GROUPS = [
  'Sketches',
  'Experiments',
  'Rockets and engines',
  'Circuits and boards',
  'Parts and assemblies',
  'Physics',
  'Chemistry',
  'Data',
] as const;
const GROUP_OF_DOMAIN: Partial<Record<LabCard['domain'], (typeof GROUPS)[number]>> = {
  aerospace: 'Rockets and engines',
  electronics: 'Circuits and boards',
  cad: 'Parts and assemblies',
  chemistry: 'Chemistry',
  instruments: 'Data',
};

/** Where an example's files are served, one by one. */
const exampleSrc = (e: LabExample) => `/api/lab/examples/${e.id}/`;

/** What a run was about: the file it was given. Sixteen runs of one chat are told apart by it. */
export function runSubject(card: LabCard): string {
  const { path, name } = (card.params ?? {}) as { path?: unknown; name?: unknown };
  const file = [path, name].find((x) => typeof x === 'string' && x.trim() !== '');
  return typeof file === 'string'
    ? (file.split(/[\\/]/).at(-1) ?? '').replace(/\.[a-z0-9_]{1,10}$/i, '').replace(/_/g, ' ')
    : '';
}

function ofBench(b: LabBench): LabItem {
  const { card } = b;
  const generic = card !== undefined && card.engine !== 'board_file';
  const subject = card && generic ? runSubject(card) : '';
  const state = card && card.verified === null ? 'unchecked' : benchState(b);
  return {
    key: b.taskId,
    group: card
      ? (GROUP_OF_DOMAIN[card.domain] ?? 'Physics')
      : // A bench whose title is a question is an experiment: that is how one starts.
        /\?\s*$/.test(b.title)
        ? 'Experiments'
        : /rocket|rakete/i.test(b.title)
          ? 'Rockets and engines'
          : 'Parts and assemblies',
    // A result's own title is generic (Printed circuit board): its chat says which.
    title: subject || (generic ? b.chatTitle : b.title),
    detail: [
      generic ? b.title : b.chatTitle,
      ...(subject ? [b.chatTitle] : []),
      b.botName ?? 'Bot',
      relativeTime(b.createdAt),
    ].join(' · '),
    state,
    stateLabel: card
      ? card.verified
        ? 'verified independently'
        : card.verified === false
          ? 'check failed'
          : 'not checked'
      : { working: 'at work', done: 'done', failed: 'stopped' }[benchState(b)],
    bench: b,
    src: benchSrc(b),
  };
}

/** The validation page in a handful of words; the page itself says the rest. */
export function heldLine(v: LabValidation): string {
  const h = v.headline;
  if (!h.cases) return 'No run of yours has been held against anything yet.';
  const bits = [`${h.agree} of ${h.against_world} inside both ranges, against the world`];
  if (h.elsewhere) bits.push(`${h.elsewhere_agree} of ${h.elsewhere} against a second program`);
  if (h.widest !== null) bits.push(`widest gap ${h.widest.toFixed(2)}% on ${h.widest_on}`);
  return bits.join(' · ');
}

/** What an experiment came to, in one line: the bench never says more than it measured. */
export function runVerdict(r: LabExperiment): string {
  const s = r.summary ?? {};
  const checks = `${s.checks_passed ?? 0} checks passed${s.checks_failed ? `, ${s.checks_failed} failed` : ''}`;
  if ((s.candidates ?? []).length > 0)
    return `${(s.candidates ?? []).join(', ')}: candidate · ${checks}`;
  if ((s.disagreements ?? []).length > 0)
    return `${(s.disagreements ?? []).join(', ')} disagrees with what is known · ${checks}`;
  if (s.leader)
    return `${s.leader} leads${s.clear_lead ? '' : ', but inside the error ranges'} · ${checks}`;
  return checks;
}

const ofRun = (r: LabExperiment): LabItem => ({
  key: `run:${r.id}`,
  group: 'Experiments',
  title: r.title,
  detail: [runVerdict(r), relativeTime(r.createdAt)].join(' · '),
  state: (r.summary?.checks_failed ?? 0) > 0 ? 'unchecked' : 'done',
  stateLabel: runVerdict(r),
  run: r,
  src: `/api/lab/experiments/${r.id}/`,
});

const SKETCH_STATE: Record<LabSketch['status'], [LabItem['state'], string]> = {
  draft: ['working', 'being drawn'],
  waiting: ['unchecked', 'waits for your yes'],
  approved: ['done', 'approved'],
  changes: ['working', 'you asked for changes'],
};
const ofSketch = (s: LabSketch): LabItem => ({
  key: `sketch:${s.chatId}`,
  group: 'Sketches',
  title: s.title,
  detail: [
    SKETCH_STATE[s.status][1],
    ...(s.real ? [`${s.real} of ${s.toBuild} parts real`] : []),
    sketchLine(s),
    relativeTime(s.updatedAt),
  ].join(' · '),
  state: SKETCH_STATE[s.status][0],
  stateLabel: `version ${s.version} · ${SKETCH_STATE[s.status][1]}`,
  sketch: s,
  // Follows the build by itself: versions and real parts come in without a new view.
  src: `/api/chats/${s.chatId}/sketch/latest/`,
});

/** Work of the person's own, not an example. */
const isOwn = (i: LabItem) => !i.example;

const ofExample = (e: LabExample): LabItem => ({
  key: `example:${e.id}`,
  group: e.kind,
  title: e.title,
  detail: `${e.checks} checks passed`,
  state: 'done',
  stateLabel: `${e.checks} checks passed`,
  example: e,
  src: exampleSrc(e),
});

export interface LabGroup {
  name: string;
  own: LabItem[];
  examples: LabItem[];
}

/**
 * Everything in the lab by subject, each with the person's own work first. The subject they worked
 * on last leads; those that hold only examples follow in a fixed order.
 */
export function labGroups(
  benches: LabBench[],
  examples: LabExample[],
  runs: LabExperiment[] = [],
  find = '',
  sketches: LabSketch[] = [],
): LabGroup[] {
  const needle = find.trim().toLowerCase();
  const items = [
    ...[...sketches].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(ofSketch),
    ...[...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(ofRun),
    ...[...benches].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(ofBench),
    ...examples.map(ofExample),
  ];
  const groups = new Map<string, LabGroup>();
  const group = (name: string) => {
    const g = groups.get(name) ?? { name, own: [], examples: [] };
    groups.set(name, g);
    return g;
  };
  for (const i of items) if (isOwn(i)) group(i.group);
  for (const name of GROUPS) group(name);
  for (const i of items) {
    const text = `${i.title} ${i.detail} ${i.group} ${i.example ? `example ${i.example.description}` : ''} ${i.bench?.card?.engine ?? ''}`;
    if (needle && !text.toLowerCase().includes(needle)) continue;
    group(i.group)[isOwn(i) ? 'own' : 'examples'].push(i);
  }
  return [...groups.values()].filter((g) => g.own.length + g.examples.length > 0);
}

/** So many of the person's own benches show in a subject before "Show all". */
const FIRST = 5;

/** The files of a bench, to take away; an example's own viewer data is left out. */
const downloadsOf = ({ bench, example, run, sketch, src }: LabItem) =>
  sketch
    ? [{ name: 'model.step', sizeBytes: 0, href: `${src}model.step` }]
    : bench
      ? bench.files.map((f) => ({ ...f, href: `/api/files/${f.id}?download=1` }))
      : run
        ? run.files
            .filter((n) => !/^(scene|checks|run)\.json$/.test(n))
            .map((name) => ({ name, sizeBytes: 0, href: `${src}${name}` }))
        : (example?.files ?? [])
            .filter((f) => !/^(scene|checks)\.json$/.test(f.name))
            .map((f) => ({ ...f, href: `${src}${f.name}?download=1` }));

/**
 * The lab: everything the person's bots built, from every chat, and the examples that ship with the
 * app, in one list by subject. Pick one and it opens on the right with its checks and its files to
 * download.
 */
export function LabPage({ openChat }: { openChat: (id: string) => void }) {
  const [benches, setBenches] = useState<LabBench[] | null>(null);
  const [examples, setExamples] = useState<LabExample[] | null>(null);
  const [runs, setRuns] = useState<LabExperiment[]>([]);
  const [sketches, setSketches] = useState<LabSketch[]>([]);
  const [deciding, setDeciding] = useState(false);
  const [asking, setAsking] = useState(false);
  const [holding, setHolding] = useState(false);
  const [held, setHeld] = useState<LabValidation | 'asking' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [q, setQ] = useState('');

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sketchTimer: ReturnType<typeof setTimeout> | undefined;
    const failed = (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e));
    const load = () =>
      api
        .lab()
        .then((list) => {
          if (!alive) return;
          setBenches(list);
          // While a bench works, its files and status change: look again.
          if (list.some((b) => benchState(b) === 'working')) timer = setTimeout(load, 8000);
        })
        .catch(failed);
    void load();
    // A sketch grows version by version while the lead works on it.
    const loadSketches = () =>
      api
        .labSketches()
        .then((list) => {
          if (!alive) return;
          setSketches(list);
          // ... and part by part while the team builds.
          if (list.some((s) => s.status !== 'approved' || s.real < s.toBuild))
            sketchTimer = setTimeout(loadSketches, 8000);
        })
        .catch(() => {
          // Sketches are extra: the rest of the lab still shows.
        });
    void loadSketches();
    api
      .labExperiments()
      .then((list) => alive && setRuns(list))
      .catch(() => {
        // Experiments of one's own are extra: the rest of the lab still shows.
      });
    api
      .labExamples()
      .then((list) => alive && setExamples(list))
      .catch((e: unknown) => {
        // The person's own work still shows.
        if (alive) setExamples([]);
        failed(e);
      });
    return () => {
      alive = false;
      clearTimeout(timer);
      clearTimeout(sketchTimer);
    };
  }, []);

  /** The page is built on the bench when it is asked for, so it is asked for on the click. */
  const holdUp = () => {
    setHolding(true);
    setAsking(false);
    if (held && held !== 'asking') return;
    setHeld('asking');
    api
      .labValidation()
      .then(setHeld)
      .catch(() => setHeld(null));
  };

  const groups = useMemo(
    () => labGroups(benches ?? [], examples ?? [], runs, q, sketches),
    [benches, examples, runs, q, sketches],
  );
  const all = groups.flatMap((g) => [...g.own, ...g.examples]);
  const item = all.find((i) => i.key === picked) ?? all[0];

  const chatId = item?.bench?.chatId ?? item?.sketch?.chatId;

  const decide = (s: LabSketch, ok: boolean, note = '') => {
    setDeciding(true);
    api
      .decideSketch(s.chatId, s.version, ok, note)
      .then((now) =>
        setSketches((all) => all.map((x) => (x.chatId === s.chatId ? { ...x, ...now } : x))),
      )
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setDeciding(false));
  };

  const row = (i: LabItem) => (
    <li key={i.key}>
      <button
        className={`lab-row ${i === item ? 'active' : ''}`}
        aria-current={i === item ? 'true' : undefined}
        onClick={() => setPicked(i.key)}
      >
        <span className={`lab-dot ${i.state}`} title={i.stateLabel} />
        <span className="grow">
          <strong>{i.title}</strong>
          <small className="muted">{i.detail}</small>
        </span>
        {i.example && <span className="lab-tag">Example</span>}
      </button>
    </li>
  );

  return (
    <div className="page lab-page">
      <header className="page-head">
        <div className="grow">
          <h1>Lab</h1>
          <p>
            Everything your bots built, from every chat, and examples of what the lab can do. Every
            result is on the bench: its parts in 3D, every number measured twice here, and its build
            plan, model and tables to take with you.
          </p>
        </div>
      </header>
      {error && (
        <p className="callout tone-bad" role="alert">
          <Icon name="alert" /> <span>{error}</span>
        </p>
      )}
      {benches && examples && (
        <div className="lab-page-split">
          <aside className="lab-list" aria-label="Benches">
            <button
              className="btn lab-ask"
              onClick={() => {
                setAsking(true);
                setHolding(false);
              }}
            >
              <Icon name="flask" /> Ask the bench something
            </button>
            <button className="btn-ghost lab-held" onClick={holdUp}>
              <Icon name="shield" /> How the bench holds up
            </button>
            <input
              aria-label="Find a bench"
              placeholder="Find…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <div className="lab-groups">
              {benches.length === 0 && (
                <p className="muted small">
                  Your bots have built nothing yet. Ask your lead for a part, a board or a whole
                  build plan, and it shows up here.
                </p>
              )}
              {groups.map((g) => {
                const whole = open.has(g.name) || q.trim() !== '';
                const own = whole ? g.own : g.own.filter((i, n) => n < FIRST || i.key === picked);
                return (
                  <section key={g.name} aria-label={g.name}>
                    <h2>
                      {g.name} <small>{g.own.length + g.examples.length}</small>
                    </h2>
                    <ul className="plain">
                      {own.map(row)}
                      {own.length < g.own.length && (
                        <li>
                          <button
                            className="lab-more"
                            onClick={() => setOpen(new Set([...open, g.name]))}
                          >
                            Show {g.own.length - own.length} more
                          </button>
                        </li>
                      )}
                      {g.examples.map(row)}
                    </ul>
                  </section>
                );
              })}
              {groups.length === 0 && q.trim() !== '' && (
                <p className="muted small">Nothing matches “{q}”.</p>
              )}
            </div>
          </aside>
          {asking && (
            <section className="lab-bench" aria-label="Ask the bench">
              <NewExperiment
                onClose={() => setAsking(false)}
                onDone={(run) => {
                  setRuns((all) => [run, ...all]);
                  setPicked(`run:${run.id}`);
                  setAsking(false);
                }}
              />
            </section>
          )}
          {holding && (
            <section className="lab-bench" aria-label="How the bench holds up">
              <div className="lab-bar">
                <strong>Validation</strong>
                <span className="grow muted lab-note">
                  {held === 'asking'
                    ? 'Reading the runs back…'
                    : held
                      ? heldLine(held)
                      : 'The bench could not be asked just now.'}
                </span>
                <a
                  className="btn-ghost"
                  href="/api/lab/validation.html"
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name="arrow" /> Open as a page
                </a>
                <button className="btn-ghost" onClick={() => setHolding(false)}>
                  <Icon name="x" /> Close
                </button>
              </div>
              <Programs />
              <div className="lab-viewer">
                <iframe
                  className="lab-held-page"
                  title="How the bench holds up"
                  src="/api/lab/validation.html"
                  sandbox=""
                />
              </div>
            </section>
          )}
          {!asking && !holding && item && (
            <section className="lab-bench" aria-label={item.title}>
              <div className="lab-bar">
                <strong>{item.title}</strong>
                {item.example && <span className="lab-tag">Example</span>}
                <span className="grow muted lab-note">{item.example?.note}</span>
                <span className={`lab-state ${item.state}`}>{item.stateLabel}</span>
                {item.bench?.card && (
                  <a className="muted" href={`#/task/${item.bench.taskId}`}>
                    Open task
                  </a>
                )}
                {chatId && (
                  <button className="btn-ghost" onClick={() => openChat(chatId)}>
                    <Icon name="message" /> Open chat
                  </button>
                )}
                {item.run && (
                  <button
                    className="btn-ghost"
                    onClick={() => {
                      const id = item.run?.id;
                      if (!id) return;
                      setRuns((all) => all.filter((r) => r.id !== id));
                      setPicked(null);
                      void api.deleteExperiment(id).catch(() => undefined);
                    }}
                  >
                    <Icon name="x" /> Throw away
                  </button>
                )}
              </div>
              {item.sketch?.status === 'waiting' && (
                <div className="lab-bar sketch-ask">
                  <span className="grow">
                    Is this right? Nobody builds before you say so. Click a part to see what it is.
                  </span>
                  <SketchDecision
                    key={`${item.src} ${item.sketch.version}`}
                    busy={deciding}
                    onApprove={() => item.sketch && decide(item.sketch, true)}
                    onChange={(what) => item.sketch && decide(item.sketch, false, what)}
                  />
                </div>
              )}
              <div className="lab-viewer">
                {item.bench?.card ? (
                  <AdoptedBench key={item.key} taskId={item.bench.taskId} card={item.bench.card} />
                ) : (
                  <BenchView key={item.src} src={item.src} panel look="light" />
                )}
              </div>
              <Downloads files={downloadsOf(item)} />
            </section>
          )}
        </div>
      )}
    </div>
  );
}
