import { useCallback, useEffect, useState } from 'react';
import { api, type TeamNote } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';

/**
 * What goes with the team into every chat: what your bots remember about you, and what the team
 * knows about the work. It is yours: read it, and take back whatever should not be kept.
 */
export function TeamMemoryPanel() {
  const [notes, setNotes] = useState<TeamNote[] | null>(null);

  const load = useCallback(() => {
    api
      .memory()
      .then((r) => setNotes(r.notes))
      .catch(() => setNotes([]));
  }, []);
  useEffect(load, [load]);

  if (!notes) return null;
  const section = (scope: TeamNote['scope'], heading: string, empty: string) => {
    const list = notes.filter((n) => n.scope === scope);
    return (
      <div>
        <strong className="small">{heading}</strong>
        {list.length === 0 ? (
          <p className="muted small">{empty}</p>
        ) : (
          <ul className="plain memory-list small">
            {list.map((n) => (
              <li key={n.id}>
                <span>{n.text}</span>
                <button
                  className="btn-ghost btn-icon"
                  aria-label="Forget this note"
                  title="Forget this"
                  onClick={() =>
                    void api
                      .deleteMemory(n.id)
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
    );
  };
  return (
    <div className="card team-memory">
      <strong>What your team remembers</strong>
      <p className="muted small">
        Kept across all chats and read by every bot. Bots write here when they learn something
        lasting; you can take any of it back.
      </p>
      {section(
        'person',
        'About you',
        'Nothing yet. Bots note how you like things and what you decided.',
      )}
      {section(
        'team',
        'Team knowledge',
        'Nothing yet. Bots note facts every teammate should know.',
      )}
    </div>
  );
}
