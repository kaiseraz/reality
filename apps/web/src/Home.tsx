import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import type { BotView } from '@reality/schemas';
import { api, type Health } from './api.ts';
import { BotAvatar } from './bots/BotAvatar.tsx';
import { BotFigure } from './bots/BotFigure.tsx';
import { CommandMenu, matchingCommands, parseCommand, startMission } from './chat/commands.tsx';
import { FolderChooser } from './chat/ProjectFolder.tsx';
import { BrandMark, Icon } from './ui/Icon.tsx';

type FirstJob =
  { kind: 'start'; request: StartRequest } | { kind: 'mission'; goal: string; botIds: string[] };

export interface StartRequest {
  request: string;
  file?: File | undefined;
  sample?: string | undefined;
  /** Where the work is saved on this computer; chosen before anything starts. */
  folder?: string | undefined;
}

/** Grows with its content, up to the CSS max-height. */
export function autoGrow(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}

function plannerNote(health: Health): string | null {
  if (health.planner !== 'rules' && health.planner !== 'fake') return null;
  return health.planner === 'rules'
    ? 'No AI model configured: using the built-in rule-based planner and analysis recipes (no LLM). Add KIMI_API_KEY (Kimi K3) or ANTHROPIC_API_KEY to .env for AI planning.'
    : 'Offline fake planner active — plans are placeholders.';
}

/** Start screen: one question, one input, a few suggestions. */
/** Good morning / afternoon / evening, by the local clock. */
function greeting(now = new Date()): string {
  const h = now.getHours();
  return h < 5
    ? 'Good evening.'
    : h < 12
      ? 'Good morning.'
      : h < 18
        ? 'Good afternoon.'
        : 'Good evening.';
}

export function Home({
  health,
  healthError,
  onStart,
  focusKey,
}: {
  health: Health | null;
  healthError: string | null;
  onStart: (r: StartRequest) => Promise<void>;
  /** Changes when "New task" is chosen, to focus the input. */
  focusKey: number;
}) {
  const [draft, setDraft] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [lead, setLead] = useState<BotView | null>(null);
  // Like Claude Code: with the first message the explorer asks where the work is saved,
  // and the message waits (the draft stays) until the folder is chosen.
  const [awaitFolder, setAwaitFolder] = useState<FirstJob | null>(null);
  // Only where a folder can be chosen (not on a server, not for other accounts) is it
  // asked for; elsewhere the first message goes out at once. Until the server answers,
  // the old behaviour (ask) holds.
  const foldersCheck = useRef<Promise<boolean> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    foldersCheck.current = api.foldersAvailable().catch(() => true);
  }, []);

  useEffect(() => {
    api
      .bots()
      .then((b) => setLead(Array.isArray(b) ? (b.find((x) => x.isMain) ?? b[0] ?? null) : null))
      .catch(() => setLead(null));
  }, []);
  useEffect(() => {
    box.current?.focus();
  }, [focusKey]);

  const start = async (r: StartRequest, key: string) => {
    setSubmitting(key);
    setSubmitError(null);
    try {
      await onStart(r);
      setDraft('');
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
    } catch (err) {
      // Keep the draft so nothing typed is lost.
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(null);
    }
  };

  /** Starts the first job, with its folder when one was chosen. A failure is thrown. */
  const run = async (job: FirstJob, folder?: string) => {
    if (job.kind === 'mission') {
      setSubmitting('composer');
      setSubmitError(null);
      try {
        const m = await startMission(job.goal, job.botIds);
        if (folder) await api.setChatFolder(m.chatId, folder);
        setDraft('');
        window.location.hash = `#/chat/${m.chatId}`;
      } catch (err: unknown) {
        setSubmitting(null);
        throw err;
      }
      return;
    }
    // With a folder, the message waits until it is on the fresh chat, then goes out.
    await start(folder ? { ...job.request, folder } : job.request, 'composer');
  };

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!draft.trim() || submitting) return;
    const cmd = parseCommand(draft);
    const job: FirstJob =
      cmd?.name === 'mission'
        ? { kind: 'mission', goal: cmd.rest, botIds: lead ? [lead.id] : [] }
        : { kind: 'start', request: { request: draft.trim(), file: file ?? undefined } };
    // The first message asks for its folder first where one can be chosen; then it goes
    // out with it. Elsewhere it goes out at once.
    setSubmitting('composer');
    void (foldersCheck.current ?? Promise.resolve(true)).then((ask) => {
      if (ask) {
        setSubmitting(null);
        setAwaitFolder(job);
        return;
      }
      run(job).catch((err: unknown) =>
        setSubmitError(err instanceof Error ? err.message : String(err)),
      );
    });
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files[0];
    if (f) setFile(f);
  };

  const note = health ? plannerNote(health) : null;

  return (
    <div className="home">
      <div className="home-inner">
        <div className="home-hero">
          {lead ? (
            <BotFigure name={lead.name} main size={88} state="idle" />
          ) : (
            <BrandMark className="home-logo" />
          )}
          <span className="home-word">Reality</span>
        </div>
        <p className="home-sub">{greeting()} How can I help?</p>

        {awaitFolder && (
          <FolderChooser
            confirm={(path) => run(awaitFolder, path)}
            onConfirmed={() => setAwaitFolder(null)}
            onClose={() => setAwaitFolder(null)}
          />
        )}

        {healthError && (
          <p className="callout tone-bad home-notices" role="alert">
            <Icon name="alert" />
            <span>Server unreachable: {healthError}</span>
          </p>
        )}
        {health?.sandboxProblem && (
          <p className="callout tone-bad home-notices">
            <Icon name="alert" />
            <span>Sandbox unavailable — analysis steps will fail: {health.sandboxProblem}</span>
          </p>
        )}

        <form
          className={`composer ${dragging ? 'dragging' : ''}`}
          onSubmit={submit}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <CommandMenu draft={draft} onPick={setDraft} />
          <label htmlFor="request" className="sr-only">
            What do you want to accomplish?
          </label>
          <textarea
            id="request"
            ref={box}
            rows={1}
            value={draft}
            placeholder="Ask Reality anything…"
            onChange={(e) => {
              setDraft(e.target.value);
              autoGrow(e.target);
            }}
            onKeyDown={(e) => {
              const fits = matchingCommands(draft)[0];
              if (fits && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
                e.preventDefault();
                setDraft(`/${fits.name} `);
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="composer-foot">
            <label className="button round plain-icon" htmlFor="dataset" title="Attach a CSV file">
              <Icon name="plus" size={18} />
              <span className="sr-only">Attach CSV</span>
            </label>
            <input
              id="dataset"
              ref={fileInput}
              type="file"
              accept=".csv,text/csv"
              hidden
              aria-label="Dataset (CSV, optional)"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
            {file ? (
              <span className="file-chip">
                <Icon name="file" />
                <span>{file.name}</span>
                <button
                  type="button"
                  aria-label="Remove dataset"
                  onClick={() => {
                    setFile(null);
                    if (fileInput.current) fileInput.current.value = '';
                  }}
                >
                  <Icon name="x" size={14} />
                </button>
              </span>
            ) : (
              <span className="hint">Attach a CSV or drop it here</span>
            )}
            <span className="grow" />{' '}
            {lead && (
              <span
                className="hero-chip"
                title="Your lead: it decides what this needs and who works on it"
              >
                <BotAvatar bot={lead} size={18} showStatus={false} />
                {lead.name}
              </span>
            )}
            {health && (
              <span className="hero-chip">
                {health.planner === 'kimi'
                  ? 'Kimi K3'
                  : health.planner === 'meta'
                    ? 'Muse Spark'
                    : health.planner === 'anthropic'
                      ? 'Claude'
                      : 'Built-in planner'}
              </span>
            )}
            <button
              type="submit"
              className="round send"
              aria-label="Send to your lead"
              title="Send to your lead (Enter)"
              disabled={submitting !== null || !draft.trim()}
            >
              <Icon name="arrowUp" size={18} />
            </button>
          </div>
        </form>
        {submitError && (
          <p className="callout tone-bad" role="alert" style={{ marginTop: 12 }}>
            <Icon name="alert" />
            <span>Could not send that: {submitError}</span>
          </p>
        )}

        <p className="home-foot">
          {note ? (
            <span role="status">{note}</span>
          ) : (
            'Every result is checked independently before it is shown as verified.'
          )}
        </p>
      </div>
    </div>
  );
}
