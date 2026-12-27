import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { BotView, ChatSummary } from '@reality/schemas';
import { api, type Health } from './api.ts';
import { BotAvatar, ROLE } from './bots/BotAvatar.tsx';
import { nameOfPath, rememberProject } from './ProjectPicker.tsx';
import { BrandMark, Icon } from './ui/Icon.tsx';
import type { Route, ThemePref } from './ui/hooks.ts';
import { relativeTime } from './ui/status.ts';

/** The team and its chats, kept fresh while the sidebar is shown. */
function useTeam() {
  const [bots, setBots] = useState<BotView[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => {
      api
        .bots()
        .then((b) => live && setBots(Array.isArray(b) ? b : []))
        .catch(() => undefined)
        .finally(() => live && setLoaded(true));
      api
        .chats()
        .then((c) => live && setChats(Array.isArray(c) ? c : []))
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  return { bots, chats, loaded };
}

/** Chats by the project folder they work in, the most recently used project first. */
export function byProject(chats: ChatSummary[]): {
  projects: { path: string; name: string; chats: ChatSummary[] }[];
  loose: ChatSummary[];
} {
  const groups = new Map<string, ChatSummary[]>();
  const loose: ChatSummary[] = [];
  for (const c of chats) {
    if (!c.folder) {
      loose.push(c);
      continue;
    }
    groups.set(c.folder, [...(groups.get(c.folder) ?? []), c]);
  }
  return {
    // Chats come newest first, so a project's first chat is its newest.
    projects: [...groups.entries()].map(([path, list]) => ({
      path,
      name: nameOfPath(path),
      chats: list,
    })),
    loose,
  };
}

/** Projects stay folded (or not) across visits. */
const FOLDED_KEY = 'reality.folded-projects';
function foldedAtStart(): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(FOLDED_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Astra's sidebar: brand row, search, the chats by project (like Claude Code), a short
 * navigation and the person at the bottom.
 */
export function Sidebar({
  route,
  go,
  onNewTask,
  health,
  theme,
  setTheme,
  capabilityCount,
  open,
  user,
  onLogout,
  collapsed = false,
  onToggle,
}: {
  route: Route;
  go: (r: Route) => void;
  onNewTask: () => void;
  health: Health | null;
  theme: ThemePref;
  setTheme: (t: ThemePref) => void;
  capabilityCount: number | null;
  open: boolean;
  user?: { email: string; role: 'admin' | 'member' } | null | undefined;
  onLogout?: (() => void) | undefined;
  /** Narrow rail instead of the full sidebar (Ctrl+B). */
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const [q, setQ] = useState('');
  const [menu, setMenu] = useState<'more' | 'me' | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const { bots, chats, loaded: teamLoaded } = useTeam();
  const needle = q.trim().toLowerCase();
  // One entry per conversation: the title is the job, and the avatar stack is whoever
  // works on it — the lead alone, until it spawns specialists for the task. Spawned
  // bots never become entries of their own; they join the stack of their job.
  const leadId = bots.find((b) => b.isMain)?.id;
  const [gone, setGone] = useState<string[]>([]);
  const [menuChat, setMenuChat] = useState<string | null>(null);
  const [renamed, setRenamed] = useState<Record<string, string>>({});
  const [folded, setFolded] = useState<string[]>(foldedAtStart);
  const byId = new Map(bots.map((b) => [b.id, b]));
  // Every conversation with words in it belongs in the list, not only the lead's jobs:
  // a direct chat with one employee (opened from its bot page) has no lead in botIds
  // and used to vanish from the sidebar completely. Empty placeholders stay hidden.
  const leadChats = chats
    .filter(
      (c) =>
        !gone.includes(c.id) &&
        ((leadId !== undefined && c.botIds.includes(leadId)) || c.last.trim() !== ''),
    )
    .filter(
      (c) =>
        !needle ||
        c.title.toLowerCase().includes(needle) ||
        (c.last ?? '').toLowerCase().includes(needle) ||
        (c.folder ?? '').toLowerCase().includes(needle),
    )
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const { projects, loose } = byProject(leadChats);
  // Close the small menus on any click elsewhere.
  useEffect(() => {
    if (!menu && !menuChat) return;
    const close = () => {
      setMenu(null);
      setMenuChat(null);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menu, menuChat]);

  const fold = (path: string) =>
    setFolded((f) => {
      const next = f.includes(path) ? f.filter((x) => x !== path) : [...f, path];
      try {
        window.localStorage.setItem(FOLDED_KEY, JSON.stringify(next));
      } catch {
        // Private window: folding holds for this visit.
      }
      return next;
    });

  const nav = (
    page: Route['page'],
    icon: Parameters<typeof Icon>[0]['name'],
    label: string,
    active: boolean,
    extra?: ReactNode,
  ) => (
    <button className={`nav-link ${active ? 'active' : ''}`} onClick={() => go({ page } as Route)}>
      <Icon name={icon} /> {label}
      {extra}
    </button>
  );

  const who =
    user?.email ??
    (health?.planner === 'kimi'
      ? 'Kimi K3'
      : health?.planner === 'deepseek'
        ? 'DeepSeek'
        : health?.planner === 'meta'
          ? 'Meta Muse Spark'
          : health?.planner === 'anthropic'
            ? 'Claude'
            : health
              ? 'Built-in planner'
              : 'Connecting…');

  // Collapsed: a narrow rail with the essentials; the drawer on phones is always full.
  if (collapsed && !open) {
    const railNav: [Route['page'], Parameters<typeof Icon>[0]['name'], string][] = [
      ['lab', 'flask', 'Lab'],
      ['capabilities', 'puzzle', 'Capabilities'],
      ['knowledge', 'book', 'Knowledge'],
      ['pages', 'file', 'Pages'],
    ];
    return (
      <aside className="sidebar rail" aria-label="navigation">
        <button
          className="btn-ghost btn-icon rail-brand"
          title="Home"
          aria-label="Home"
          onClick={() => go({ page: 'home' })}
        >
          <BrandMark className="brand-mark" />
        </button>
        <button
          className="btn-ghost btn-icon"
          title="Expand sidebar (Ctrl B)"
          aria-label="Expand sidebar"
          onClick={onToggle}
        >
          <Icon name="panel" size={18} />
        </button>
        <button
          className="btn-ghost btn-icon"
          title="New chat"
          aria-label="New chat"
          onClick={onNewTask}
        >
          <Icon name="plus" size={18} />
        </button>
        <div className="rail-bots">
          {bots
            .filter((b) => b.isMain)
            .map((b) => {
              const active = route.page === 'bot' && route.id === b.id;
              return (
                <button
                  key={b.id}
                  className={`rail-bot ${active ? 'selected' : ''}`}
                  title={`${b.name} · ${ROLE[b.role].label}`}
                  aria-label={b.name}
                  onClick={() => go({ page: 'bot', id: b.id })}
                >
                  <BotAvatar bot={b} size={30} />
                  {b.status !== 'idle' && (
                    <span className={`dot tone-${b.status === 'waiting' ? 'warn' : 'info live'}`} />
                  )}
                </button>
              );
            })}
        </div>
        <span className="grow" />
        {railNav.map(([page, icon, label]) => (
          <button
            key={page}
            className={`btn-ghost btn-icon rail-nav ${route.page === page ? 'active' : ''}`}
            title={label}
            aria-label={label}
            onClick={() => go({ page } as Route)}
          >
            <Icon name={icon} size={18} />
          </button>
        ))}
        <span className="me-avatar rail-me" title={who}>
          {(user?.email ?? 'R').slice(0, 1).toUpperCase()}
        </span>
      </aside>
    );
  }

  const chatRow = (c: ChatSummary, inProject: boolean) => {
    const crew = c.botIds
      .map((id) => byId.get(id))
      .filter((b): b is BotView => b !== undefined)
      .sort((a, b) => Number(b.isMain) - Number(a.isMain));
    const title = renamed[c.id] ?? (c.title || c.last || 'New chat');
    const firstBot = crew[0];
    const sub =
      c.botIds.length > 1
        ? `${c.botIds.length} bots${c.last && c.last !== title ? ` · ${c.last}` : ''}`
        : firstBot && !firstBot.isMain
          ? `${firstBot.name} · direct`
          : 'Your lead';
    const chatActive = route.page === 'chat' && route.id === c.id;
    return (
      <li key={c.id} className={`chat-row ${inProject ? 'in-project' : ''}`}>
        <button
          className={`bot-row ${chatActive ? 'selected' : ''}`}
          aria-current={chatActive ? 'page' : undefined}
          onClick={() => go({ page: 'chat', id: c.id })}
          title={title}
        >
          {crew.length <= 1 ? (
            <span className="bot-row-fig">
              {crew[0] && <BotAvatar bot={crew[0]} size={inProject ? 30 : 40} />}
            </span>
          ) : (
            <span className="fig-stack" aria-hidden>
              {crew.slice(0, 3).map((b) => (
                <span key={b.id} className="fig-stack-item">
                  <BotAvatar bot={b} size={23} showStatus={false} />
                </span>
              ))}
              {crew.length > 3 && <span className="fig-stack-more">+{crew.length - 3}</span>}
            </span>
          )}
          <span className="bot-row-text">
            <span className="bot-row-name">
              <span className="bot-row-title">{title}</span>
            </span>
            <span className="bot-row-line">{sub}</span>
          </span>
          <span className="meta">{relativeTime(c.updatedAt)}</span>
        </button>
        <button
          className="chat-del"
          aria-label="Chat options"
          aria-expanded={menuChat === c.id}
          title="Rename, change the bot or delete"
          onClick={(e) => {
            e.stopPropagation();
            setMenuChat(menuChat === c.id ? null : c.id);
          }}
        >
          <span className="dots-glyph" aria-hidden>
            •••
          </span>
        </button>
        {menuChat === c.id && (
          <div className="chat-menu" role="menu" onClick={(e) => e.stopPropagation()}>
            <button
              role="menuitem"
              onClick={() => {
                setMenuChat(null);
                const next = window.prompt('Rename this chat', title);
                if (next?.trim() && next.trim() !== title) {
                  setRenamed((r) => ({ ...r, [c.id]: next.trim() }));
                  void api.renameChat(c.id, next.trim()).catch(() => undefined);
                }
              }}
            >
              <Icon name="edit" size={14} /> Rename chat
            </button>
            <button
              role="menuitem"
              className="danger"
              onClick={() => {
                setMenuChat(null);
                if (!window.confirm('Delete this chat?')) return;
                setGone((g) => [...g, c.id]);
                void api.deleteChat(c.id).catch(() => undefined);
                if (chatActive) go({ page: 'home' });
              }}
            >
              <Icon name="x" size={14} /> Delete chat
            </button>
          </div>
        )}
      </li>
    );
  };

  return (
    <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="navigation">
      <div className="side-top">
        <a
          className="brand grow"
          href="#/"
          onClick={(e) => {
            e.preventDefault();
            go({ page: 'home' });
          }}
        >
          <BrandMark className="brand-mark" />
          Reality
        </a>
        <button
          className="btn-ghost btn-icon"
          aria-label="New chat"
          title="New chat"
          onClick={onNewTask}
        >
          <Icon name="plus" size={18} />
        </button>
        {onToggle && (
          <button
            className="btn-ghost btn-icon side-collapse"
            aria-label="Collapse sidebar"
            title="Collapse sidebar (Ctrl B)"
            onClick={onToggle}
          >
            <Icon name="panel" size={17} />
          </button>
        )}
      </div>

      <label className="side-search">
        <Icon name="search" size={15} />
        <input
          ref={search}
          type="search"
          placeholder="Search"
          aria-label="Search bots and tasks"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <kbd title="Command palette">Ctrl K</kbd>
      </label>

      <nav className="task-list" aria-label="conversations">
        {projects.map((p) => {
          // A search opens every project that has a match.
          const shut = !needle && folded.includes(p.path);
          const shown = needle ? p.chats : p.chats.slice(0, 5);
          return (
            <section key={p.path} className="project-group" aria-label={`Project ${p.name}`}>
              <div className="project-head">
                <button
                  className="project-head-name"
                  aria-expanded={!shut}
                  title={p.path}
                  onClick={() => fold(p.path)}
                >
                  <span className={`project-head-caret ${shut ? 'shut' : ''}`} aria-hidden>
                    ▾
                  </span>
                  <Icon name="folder" size={14} />
                  <span className="project-head-title">{p.name}</span>
                </button>
                <button
                  className="btn-ghost btn-icon project-head-new"
                  aria-label={`New chat in ${p.name}`}
                  title={`New chat in ${p.name}`}
                  onClick={() => {
                    rememberProject(p.path);
                    onNewTask();
                  }}
                >
                  <Icon name="plus" size={14} />
                </button>
              </div>
              {!shut && (
                <ul aria-label={`Chats in ${p.name}`}>
                  {shown.map((c) => chatRow(c, true))}
                  {p.chats.length > shown.length && (
                    <li className="bot-tasks-more">+{p.chats.length - shown.length} more</li>
                  )}
                </ul>
              )}
            </section>
          );
        })}
        {projects.length > 0 && loose.length > 0 && (
          <span className="project-loose-head">Chats</span>
        )}
        <ul aria-label="Your conversations">
          {loose.slice(0, 12).map((c) => chatRow(c, false))}
          {loose.length > 12 && <li className="bot-tasks-more">+{loose.length - 12} more</li>}
        </ul>
        {teamLoaded && leadChats.length === 0 && !needle && (
          <p className="empty-list">No chats yet — start one with +.</p>
        )}
        {needle && leadChats.length === 0 && <p className="empty-list">Nothing matches “{q}”.</p>}
      </nav>

      <div className="sidebar-foot">
        {nav('lab', 'flask', 'Lab', route.page === 'lab')}
        {nav(
          'capabilities',
          'puzzle',
          'Capabilities',
          route.page === 'capabilities',
          capabilityCount !== null ? <span className="count">{capabilityCount}</span> : null,
        )}
        {nav('knowledge', 'book', 'Knowledge', route.page === 'knowledge')}
        {nav('pages', 'file', 'Pages', route.page === 'pages' || route.page === 'doc')}
        <div className="menu-anchor">
          <button
            className={`nav-link ${menu === 'more' ? 'active' : ''}`}
            aria-expanded={menu === 'more'}
            onClick={(e) => {
              e.stopPropagation();
              setMenu(menu === 'more' ? null : 'more');
            }}
          >
            <Icon name="menu" /> More
          </button>
          {menu === 'more' && (
            <div className="side-menu" role="menu">
              {nav('bots', 'user', 'Manage bots', route.page === 'bots')}
              {user?.role !== 'member' && nav('costs', 'chart', 'Costs', route.page === 'costs')}
              {user?.role === 'admin' && nav('team', 'lock', 'Accounts', route.page === 'team')}
            </div>
          )}
        </div>

        <div className="menu-anchor">
          <button
            className="me-row"
            aria-expanded={menu === 'me'}
            onClick={(e) => {
              e.stopPropagation();
              setMenu(menu === 'me' ? null : 'me');
            }}
            title={health?.sandboxProblem ?? 'Sandbox ready'}
          >
            <span className="me-avatar">{(user?.email ?? 'R').slice(0, 1).toUpperCase()}</span>
            <span className="me-text">
              <span className="me-name">{who}</span>
              <span className="me-sub">
                <span
                  className={`dot tone-${health ? (health.sandboxProblem ? 'bad' : 'ok') : 'neutral'}`}
                />
                {health ? (health.sandboxProblem ? 'Sandbox problem' : 'Sandbox ready') : '…'}
              </span>
            </span>
            <Icon name="command" size={15} />
          </button>
          {menu === 'me' && (
            <div className="side-menu" role="menu" onClick={(e) => e.stopPropagation()}>
              <div className="theme-switch" role="group" aria-label="Theme">
                {(
                  [
                    ['light', 'sun', 'Light'],
                    ['system', 'monitor', 'System'],
                    ['dark', 'moon', 'Dark'],
                  ] as const
                ).map(([t, icon, label]) => (
                  <button
                    key={t}
                    aria-pressed={theme === t}
                    aria-label={`${t} theme`}
                    title={`${label} theme`}
                    onClick={() => setTheme(t)}
                  >
                    <Icon name={icon} size={14} /> {label}
                  </button>
                ))}
              </div>
              {onLogout && <PasswordChange />}
              {onLogout && (
                <button className="nav-link" onClick={onLogout}>
                  <Icon name="logout" /> Sign out
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}

/** One's own password, in the account menu: the current one, then the new one twice. */
function PasswordChange() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  if (!open) {
    return (
      <button className="nav-link" onClick={() => setOpen(true)}>
        <Icon name="lock" /> Change password
      </button>
    );
  }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next !== again) {
      setNote({ ok: false, text: 'The two new passwords differ.' });
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      await api.changePassword(current, next);
      setCurrent('');
      setNext('');
      setAgain('');
      setNote({ ok: true, text: 'Changed. Other browsers are signed out.' });
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="password-change" onSubmit={(e) => void submit(e)}>
      <input
        type="password"
        aria-label="Current password"
        placeholder="Current password"
        autoComplete="current-password"
        required
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
      />
      <input
        type="password"
        aria-label="New password"
        placeholder="New password, 10+ chars"
        autoComplete="new-password"
        required
        minLength={10}
        value={next}
        onChange={(e) => setNext(e.target.value)}
      />
      <input
        type="password"
        aria-label="New password again"
        placeholder="New password again"
        autoComplete="new-password"
        required
        minLength={10}
        value={again}
        onChange={(e) => setAgain(e.target.value)}
      />
      {note && (
        <span className={`hint tone-${note.ok ? 'ok' : 'bad'}`} role={note.ok ? 'status' : 'alert'}>
          {note.text}
        </span>
      )}
      <div className="password-change-actions">
        <button type="button" onClick={() => setOpen(false)}>
          Close
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? 'Please wait…' : 'Change'}
        </button>
      </div>
    </form>
  );
}
