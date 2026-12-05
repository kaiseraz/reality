import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TeamMemoryPanel } from './TeamMemoryPanel.tsx';
import { LearningPanel } from './LearningPanel.tsx';
import type { BotView, ChatSummary } from '@reality/schemas';
import { api } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';
import { relativeTime } from '../ui/status.ts';
import { BotAvatar, ROLE } from './BotAvatar.tsx';
import { BotBuilder } from './BotBuilder.tsx';
import { TeamBuilder } from './TeamBuilder.tsx';

const NAMES = ['Mila', 'Jonas', 'Ada', 'Theo', 'Noor', 'Lina', 'Emil', 'Zoe'];

export function statusText(b: BotView): string {
  if (b.status === 'working') return `Working on “${b.current?.request ?? ''}”`;
  if (b.status === 'waiting') return `Waiting for you: “${b.current?.request ?? ''}”`;
  return b.done > 0 ? `Free · ${b.done} done` : 'Free';
}

/** What a bot is, in the words that say most: its own title, its field, or its role. */
const subtitleOf = (b: BotView) => b.title ?? b.expertise?.field ?? ROLE[b.role].label;

/** A dialog over the page: closes on Escape and on a click beside it. */
function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="folder-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="folder-dialog team-dialog" role="dialog" aria-label={title}>
        <div className="team-dialog-head">
          <h2>{title}</h2>
          <button type="button" className="btn-ghost btn-icon" aria-label="Close" onClick={onClose}>
            <Icon name="x" size={16} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Your team: persistent bots you talk to, alone or in groups. */
export function BotsPage({
  openBot,
  openChat,
}: {
  openBot: (id: string) => void;
  openChat: (id: string) => void;
}) {
  const [bots, setBots] = useState<BotView[] | null>(null);
  const [groups, setGroups] = useState<ChatSummary[]>([]);
  const [dialog, setDialog] = useState<'bot' | 'group' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menuGroup, setMenuGroup] = useState<string | null>(null);

  // Close the group menu on any click elsewhere.
  useEffect(() => {
    if (!menuGroup) return;
    const close = () => setMenuGroup(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuGroup]);

  const load = useCallback(() => {
    api
      .bots()
      .then((b) => {
        setBots(b);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    api
      .chats()
      .then((c) => setGroups(c.filter((x) => x.kind === 'group')))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);

  const closeDialog = useCallback(() => {
    setDialog(null);
    setError(null);
  }, []);

  const suggestion = NAMES.find((n) => !(bots ?? []).some((b) => b.name === n)) ?? 'Bot';
  const all = bots ?? [];
  const working = all.filter((b) => b.status === 'working').length;

  return (
    <div className="page team-page">
      <header className="team-head">
        <div className="grow">
          <h1>Team</h1>
          <p className="muted">
            <strong className="team-count">{all.length}</strong> {all.length === 1 ? 'bot' : 'bots'}
            {working > 0 && ` · ${working} working right now`}
          </p>
        </div>
        <div className="team-actions">
          <button type="button" onClick={() => setDialog('group')}>
            <Icon name="users" size={16} /> New team
          </button>
          <button type="button" className="btn-primary" onClick={() => setDialog('bot')}>
            <Icon name="userPlus" size={16} /> Add bot
          </button>
        </div>
      </header>

      <div className="team-grid">
        {all.map((b) => (
          <div
            key={b.id}
            className="team-card"
            role="button"
            tabIndex={0}
            aria-label={`Open ${b.name}`}
            onClick={() => openBot(b.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openBot(b.id);
              }
            }}
          >
            <BotAvatar bot={b} size={104} />
            <div className="team-card-name">
              <strong>{b.name}</strong>
              {b.isMain && <span className="badge">Lead</span>}
              {b.resting && <span className="badge muted">Resting</span>}
            </div>
            <span className="team-card-role" title={subtitleOf(b)}>
              {subtitleOf(b)}
            </span>
            <span className={`team-card-status ${b.status}`}>{statusText(b)}</span>
            <button
              type="button"
              className="team-card-message"
              onClick={(e) => {
                e.stopPropagation();
                openBot(b.id);
              }}
            >
              <Icon name="message" size={14} /> Message
            </button>
          </div>
        ))}
        <button type="button" className="team-card add" onClick={() => setDialog('bot')}>
          <span className="team-card-add-icon">
            <Icon name="userPlus" size={22} />
          </span>
          <strong>Add bot</strong>
          <span className="muted small">Build it yourself: role, field, character</span>
        </button>
      </div>

      <section className="team-section">
        <h2>Teams</h2>
        {groups.length === 0 ? (
          <p className="muted small">
            No teams yet. A team is a chat where several bots work together and hand work to each
            other.{' '}
            <button type="button" className="link" onClick={() => setDialog('group')}>
              Start one
            </button>
          </p>
        ) : (
          <ul className="plain group-list">
            {groups.map((g) => (
              <li key={g.id} className="chat-row">
                <button className="task-item" onClick={() => openChat(g.id)}>
                  <span className="group-figs">
                    {g.botIds.slice(0, 4).map((id) => {
                      const b = all.find((x) => x.id === id);
                      return b ? <BotAvatar key={id} bot={b} size={22} /> : null;
                    })}
                  </span>
                  <span className="title">
                    {g.title}
                    {g.last && <small className="muted"> · {g.last}</small>}
                  </span>
                  <span className="meta">{relativeTime(g.updatedAt)}</span>
                </button>
                <button
                  className="chat-del"
                  aria-label="Team options"
                  aria-expanded={menuGroup === g.id}
                  title="Open, rename or delete this team"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuGroup(menuGroup === g.id ? null : g.id);
                  }}
                >
                  <span className="dots-glyph" aria-hidden>
                    •••
                  </span>
                </button>
                {menuGroup === g.id && (
                  <div className="chat-menu" role="menu" onClick={(e) => e.stopPropagation()}>
                    <button
                      role="menuitem"
                      onClick={() => {
                        setMenuGroup(null);
                        openChat(g.id);
                      }}
                    >
                      <Icon name="arrow" size={14} /> Open team
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => {
                        setMenuGroup(null);
                        const next = window.prompt('Rename this team', g.title);
                        if (next?.trim() && next.trim() !== g.title) {
                          const title = next.trim();
                          setGroups((gs) => gs.map((x) => (x.id === g.id ? { ...x, title } : x)));
                          void api.renameChat(g.id, title).catch(() => undefined);
                        }
                      }}
                    >
                      <Icon name="edit" size={14} /> Rename team
                    </button>
                    <button
                      role="menuitem"
                      className="danger"
                      onClick={() => {
                        setMenuGroup(null);
                        if (!window.confirm('Delete this team chat?')) return;
                        setGroups((gs) => gs.filter((x) => x.id !== g.id));
                        void api.deleteChat(g.id).catch(() => undefined);
                      }}
                    >
                      <Icon name="x" size={14} /> Delete team
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <TeamMemoryPanel />
      <LearningPanel />

      {error && !dialog && (
        <p className="callout tone-bad" role="alert" style={{ marginTop: 12 }}>
          <Icon name="alert" /> <span>{error}</span>
        </p>
      )}

      {dialog === 'bot' && (
        <Dialog title="Add bot" onClose={closeDialog}>
          <BotBuilder
            suggestion={suggestion}
            onCreated={(bot) => {
              setDialog(null);
              load();
              openBot(bot.id);
            }}
          />
        </Dialog>
      )}

      {dialog === 'group' && (
        <Dialog title="New team" onClose={closeDialog}>
          <TeamBuilder
            bots={all}
            onStarted={(chatId) => {
              setDialog(null);
              openChat(chatId);
            }}
          />
        </Dialog>
      )}
    </div>
  );
}
