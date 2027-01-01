import { useEffect, useState } from 'react';
import type {
  ChatCard,
  KnowledgeFinding,
  KnowledgeFolder,
  KnowledgeKind,
  KnowledgePart,
} from '@reality/schemas';
import { api } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';

const KIND: Record<KnowledgeKind, string> = {
  drawing: 'Drawing',
  cad: 'CAD file',
  rule: 'Rule',
  formula: 'Formula',
  value: 'Figure',
  lesson: 'What went wrong',
  basics: 'How it works',
};
/** Only the web: an address a page gave is never run. */
const safe = (url: string) => (/^https?:\/\//i.test(url) ? url : undefined);

type Shaped = { name: string; shapes: [number, number][][] };

/** The thing as a plan: every part with an outline is a button. */
export function Plan({
  parts,
  on,
  onPick,
}: {
  parts: Shaped[];
  on?: number;
  onPick?: (i: number) => void;
}) {
  const points = parts.flatMap((p) => p.shapes.flat());
  if (!points.length) return null;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  const [w, h] = [Math.max(...xs) - x || 1, Math.max(...ys) - y || 1];
  const pad = Math.max(w, h) * 0.02;
  return (
    <svg
      className="know-plan"
      viewBox={`${x - pad} ${y - pad} ${w + 2 * pad} ${h + 2 * pad}`}
      role={onPick ? 'group' : 'img'}
      aria-label="The thing and its parts"
    >
      {parts.map(
        (p, i) =>
          p.shapes.length > 0 && (
            <g
              key={p.name}
              className={on === i ? 'on' : ''}
              {...(onPick
                ? {
                    role: 'button',
                    tabIndex: 0,
                    'aria-label': p.name,
                    'aria-pressed': on === i,
                    onClick: () => onPick(i),
                    onKeyDown: (e: React.KeyboardEvent) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      onPick(i);
                    },
                  }
                : {})}
            >
              <title>{p.name}</title>
              {p.shapes.map((s, n) => (
                <polygon key={n} points={s.map((q) => q.join(',')).join(' ')} />
              ))}
            </g>
          ),
      )}
    </svg>
  );
}

function Find({
  f,
  src,
  on,
  onPick,
}: {
  f: KnowledgeFinding;
  src?: string | undefined;
  on: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      className={`know-find ${f.kind} ${on ? 'on' : ''}`}
      aria-pressed={on}
      onClick={onPick}
    >
      <span className="know-kind">{KIND[f.kind]}</span>
      {src && <img src={src} alt="" loading="lazy" />}
      {f.title !== f.source && <strong>{f.title}</strong>}
      {f.text && f.text !== f.title && !src && <span className="know-text">{f.text}</span>}
      <small>
        {f.source}
        {f.page ? `, page ${f.page}` : ''}
      </small>
    </button>
  );
}

/** Where the chosen find stands: the words of the page in a frame, and the way there. */
function Source({ f, src }: { f: KnowledgeFinding; src?: string | undefined }) {
  const at = f.text.indexOf(f.title);
  const quote =
    f.kind !== 'value' && at >= 0 ? (
      <>
        {f.text.slice(0, at)}
        <mark>{f.title}</mark>
        {f.text.slice(at + f.title.length)}
      </>
    ) : (
      <mark>{f.text || f.title}</mark>
    );
  return (
    <div className="know-source" aria-live="polite">
      <div className="know-source-head">
        <span>
          {f.source}
          {f.page ? `, page ${f.page}` : ''}
        </span>
        <a href={safe(f.link)} target="_blank" rel="noreferrer">
          Open at this place
        </a>
      </div>
      {src ? (
        <a href={src} target="_blank" rel="noreferrer">
          <img src={src} alt={f.title} />
        </a>
      ) : null}
      <p>{quote}</p>
    </div>
  );
}

export function FolderView({
  folder,
  pictureOf,
}: {
  folder: KnowledgeFolder;
  pictureOf: (name: string) => string;
}) {
  const [name, setName] = useState('');
  const [find, setFind] = useState(0);
  const at = Math.max(
    0,
    folder.parts.findIndex((p) => p.name === name),
  );
  const part: KnowledgePart | undefined = folder.parts[at];
  const pick = (i: number) => {
    setName(folder.parts[i]?.name ?? '');
    setFind(0);
  };
  if (!part) return null;
  const chosen = part.findings[find];
  const src = (f: KnowledgeFinding) => (f.picture ? pictureOf(f.picture) : undefined);
  const gaps = folder.parts.reduce((n, p) => n + p.gaps.length, 0);
  return (
    <div className="know">
      <div className="know-head">
        <strong>{folder.title}</strong>
        <span>
          {folder.pages} pages read, {gaps} {gaps === 1 ? 'gap' : 'gaps'}
        </span>
      </div>
      <Plan parts={folder.parts} on={at} onPick={pick} />
      <div className="know-parts" role="tablist" aria-label="Parts">
        {folder.parts.map((p, i) => (
          <button
            key={p.name}
            type="button"
            role="tab"
            aria-selected={i === at}
            className={i === at ? 'on' : ''}
            onClick={() => pick(i)}
          >
            {p.name} <span>{p.findings.length}</span>
          </button>
        ))}
      </div>
      <div className="know-body">
        <div className="know-finds">
          {part.findings.map((f, i) => (
            <Find
              key={`${f.kind}-${f.link}-${f.title}`}
              f={f}
              src={src(f)}
              on={i === find}
              onPick={() => setFind(i)}
            />
          ))}
          {part.gaps.map((g) => (
            <div key={g} className="know-find gap">
              <span className="know-kind">Gap</span>
              <strong>{g}</strong>
            </div>
          ))}
        </div>
        {chosen && <Source key={chosen.link + chosen.title} f={chosen} src={src(chosen)} />}
      </div>
    </div>
  );
}

/** What the team knows about what it builds, in the workbench. */
export function FolderPanel({ chatId, stamp }: { chatId: string; stamp: number }) {
  const [folder, setFolder] = useState<KnowledgeFolder | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    api.chatKnowledge(chatId).then(
      (f) => {
        if (gone) return;
        setFolder(f);
        setFailed(false);
      },
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [chatId, stamp]);
  if (!folder)
    return (
      <p className="muted know-none">{failed ? 'The folder could not be loaded.' : 'Loading …'}</p>
    );
  return <FolderView folder={folder} pictureOf={(n) => `/api/chats/${chatId}/knowledge/${n}`} />;
}

/** The folder in the chat: the thing, its parts, and the way in. */
export function FolderCard({
  card,
  onOpen,
}: {
  card: Extract<ChatCard, { kind: 'folder' }>;
  onOpen?: (() => void) | undefined;
}) {
  return (
    <div className="chat-card know know-card">
      <div className="know-head">
        <strong>{card.about}</strong>
        <span>{card.pages} pages read</span>
      </div>
      <Plan parts={card.parts} />
      <ul>
        {card.parts.map((p) => (
          <li key={p.name}>
            {p.name}
            <span>
              {p.found} found{p.gaps ? `, ${p.gaps} ${p.gaps === 1 ? 'gap' : 'gaps'}` : ''}
            </span>
          </li>
        ))}
      </ul>
      {onOpen && (
        <button type="button" className="know-open" onClick={onOpen}>
          <Icon name="book" size={14} /> Open the knowledge folder
        </button>
      )}
    </div>
  );
}
