import { useState, type FormEvent } from 'react';
import type { BotView } from '@reality/schemas';
import { api } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';
import { BotAvatar, ROLE } from './BotAvatar.tsx';

/** A team chat holds at most this many bots (the server refuses more). */
const MAX_TEAM = 6;

/**
 * Putting a team together by hand: pick who is in it, give it a name, and hand it its first
 * job. The team is a chat of its own where the bots work together and pass work to each other.
 */
export function TeamBuilder({
  bots,
  onStarted,
}: {
  bots: BotView[];
  onStarted: (chatId: string) => void;
}) {
  // The lead is in by default: it splits the work and keeps the others moving.
  const [members, setMembers] = useState<string[]>(() =>
    bots.filter((b) => b.isMain).map((b) => b.id),
  );
  const [title, setTitle] = useState('');
  const [task, setTask] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const full = members.length >= MAX_TEAM;
  const toggle = (id: string) =>
    setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : full ? m : [...m, id]));

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const chat = await api.createGroup(title.trim() || 'Team', members);
      // The first job goes out with the team, so it starts working at once.
      if (task.trim()) await api.sendChat(chat.id, task.trim());
      onStarted(chat.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="team-builder" onSubmit={(e) => void start(e)}>
      <label className="small">
        Team name
        <input
          aria-label="Group name"
          placeholder="e.g. Antenna study"
          value={title}
          maxLength={80}
          autoFocus
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>

      <div className="small bot-builder-label">
        Who is in it ({members.length} of {MAX_TEAM})
      </div>
      <div className="team-pick">
        {bots.map((b) => {
          const on = members.includes(b.id);
          return (
            <button
              key={b.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              aria-label={b.name}
              className={`team-pick-card ${on ? 'on' : ''}`}
              disabled={!on && full}
              onClick={() => toggle(b.id)}
            >
              <BotAvatar bot={b} size={48} showStatus={false} />
              <strong>{b.name}</strong>
              <span className="muted small">
                {b.title ?? b.expertise?.field ?? ROLE[b.role].label}
              </span>
              {on && (
                <span className="team-pick-check">
                  <Icon name="check" size={12} />
                </span>
              )}
            </button>
          );
        })}
      </div>
      {bots.length < 2 && (
        <p className="muted small">A team needs at least two bots. Add one first.</p>
      )}

      <label className="small">
        First job (optional)
        <textarea
          rows={3}
          value={task}
          maxLength={4000}
          placeholder="What the team should do. Leave empty to just open the team chat."
          onChange={(e) => setTask(e.target.value)}
        />
      </label>

      {error && (
        <p className="small tone-bad" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="btn-primary" disabled={busy || members.length < 2}>
          <Icon name="users" /> {task.trim() ? 'Start team with this job' : 'Start team chat'}
        </button>
        {members.length < 2 && <small className="muted">Pick at least two bots.</small>}
      </div>
    </form>
  );
}
