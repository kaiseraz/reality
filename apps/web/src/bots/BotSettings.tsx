import { useEffect, useState } from 'react';
import { api, type BotDetail } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';
import { draftOf, ExpertiseEditor, expertiseOf } from './ExpertiseEditor.tsx';

/**
 * What makes a bot yours: its job title in your words, its character, how you want it to work,
 * and the model it thinks with. Its role stays what sets its tools.
 */
export function BotSettings({ bot, onSaved }: { bot: BotDetail; onSaved: () => void }) {
  const [title, setTitle] = useState(bot.title ?? '');
  const [persona, setPersona] = useState(bot.persona);
  const [instructions, setInstructions] = useState(bot.instructions ?? '');
  const [model, setModel] = useState(bot.model ?? '');
  const [draft, setDraft] = useState(() => draftOf(bot.expertise));
  const [models, setModels] = useState<{ id: string; label: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .models()
      .then((r) => setModels(r.models))
      .catch(() => setModels([]));
  }, []);

  const changed =
    title !== (bot.title ?? '') ||
    persona !== bot.persona ||
    instructions !== (bot.instructions ?? '') ||
    model !== (bot.model ?? '') ||
    JSON.stringify(expertiseOf(draft)) !== JSON.stringify(bot.expertise ?? null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.updateBot(bot.id, {
        title: title.trim() || null,
        persona: persona.trim(),
        instructions: instructions.trim(),
        model: model || null,
        expertise: expertiseOf(draft),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="bot-settings">
      <summary className="small">Job title, character, expertise, instructions, model</summary>
      <label className="small">
        Job title
        <input
          value={title}
          maxLength={60}
          placeholder="e.g. Head of research"
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label className="small">
        Character
        <textarea
          rows={2}
          value={persona}
          maxLength={600}
          placeholder="How it talks and works: dry and exact, warm and curious, blunt and fast …"
          onChange={(e) => setPersona(e.target.value)}
        />
      </label>
      <label className="small">
        How you want it to work
        <textarea
          rows={3}
          value={instructions}
          maxLength={4000}
          placeholder="Standing instructions it follows in every chat."
          onChange={(e) => setInstructions(e.target.value)}
        />
      </label>
      <details className="bot-builder-more">
        <summary className="small">
          Expert profile
          <span className="muted">
            {expertiseOf(draft) ? ` · ${expertiseOf(draft)?.field}` : ' · none yet'}
          </span>
        </summary>
        <ExpertiseEditor draft={draft} onChange={setDraft} />
      </details>
      {models.length > 0 && (
        <label className="small">
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">The one all bots run on</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="row">
        <button
          className="btn-primary small"
          disabled={busy || !changed}
          onClick={() => void save()}
        >
          Save
        </button>
        {error && <span className="small tone-bad">{error}</span>}
      </div>
    </details>
  );
}

/** A bot's own lasting notes, from all its chats; each can be taken back. */
export function BotNotes({ bot, onChange }: { bot: BotDetail; onChange: () => void }) {
  const notes = bot.notes ?? [];
  if (notes.length === 0) return null;
  return (
    <details>
      <summary className="small">Its own notes ({notes.length})</summary>
      <ul className="plain memory-list small">
        {notes.map((n) => (
          <li key={n.id}>
            <span>{n.text}</span>
            <button
              className="btn-ghost btn-icon"
              aria-label="Forget this note"
              title="Forget this"
              onClick={() =>
                void api
                  .deleteBotNote(bot.id, n.id)
                  .catch(() => undefined)
                  .then(onChange)
              }
            >
              <Icon name="x" size={12} />
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
