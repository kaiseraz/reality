import { useEffect, useState, type FormEvent } from 'react';
import type { BotRole, BotView, Presence } from '@reality/schemas';
import { api } from '../api.ts';
import { Icon } from '../ui/Icon.tsx';
import { ROLE } from './BotAvatar.tsx';
import { BotFigure, PRESENCE_TEXT } from './BotFigure.tsx';
import { EMPTY_DRAFT, ExpertiseEditor, expertiseOf } from './ExpertiseEditor.tsx';

const PREVIEW: Presence[] = [
  'idle',
  'thinking',
  'talking',
  'working',
  'searching',
  'reading',
  'waiting',
  'celebrate',
];
const PERSONA: Record<BotRole, string> = {
  analyst: 'Precise and calm. Lets the data speak and says plainly what it cannot show.',
  researcher: 'Curious and thorough. Always names the source and how strong it is.',
  engineer: 'Practical. Builds the simplest thing that works and tests it.',
  reviewer: 'Friendly but sceptical. Asks for the evidence behind every claim.',
  lead: 'Organised. Splits work, hands it to the right person and keeps everyone moving.',
};
/** The roles a person gives a bot they make; the lead is the one Reality starts everyone with. */
const ROLES: BotRole[] = ['engineer', 'researcher', 'analyst', 'reviewer'];

/**
 * Making a bot by hand, all of it: who it is, what it is an expert in, how it should work,
 * what it thinks with and how much it may fetch by itself. Everything the lead sets when it
 * hires a specialist, a person can set here; only name and role are needed.
 */
export function BotBuilder({
  suggestion,
  onCreated,
}: {
  suggestion: string;
  onCreated: (bot: BotView) => void;
}) {
  const [name, setName] = useState('');
  const [role, setRole] = useState<BotRole>('engineer');
  const [title, setTitle] = useState('');
  const [persona, setPersona] = useState('');
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [instructions, setInstructions] = useState('');
  const [model, setModel] = useState('');
  const [autonomous, setAutonomous] = useState(false);
  const [models, setModels] = useState<{ id: string; label: string }[]>([]);
  const [preview, setPreview] = useState<Presence>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .models()
      .then((r) => setModels(r.models))
      .catch(() => setModels([]));
  }, []);

  const shown = name.trim() || suggestion;
  const expertise = expertiseOf(draft);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const bot = await api.createBot({
        name: shown,
        role,
        persona: persona.trim() || PERSONA[role],
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(expertise ? { expertise } : {}),
        ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
        ...(model ? { model } : {}),
        ...(autonomous ? { autonomy: 'autonomous' as const } : {}),
      });
      onCreated(bot);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="bot-builder" onSubmit={(e) => void create(e)}>
      <div className="bot-builder-top">
        <div className="bot-new-preview">
          <BotFigure name={shown} state={preview} size={96} />
          <div className="preview-states" role="radiogroup" aria-label="Try a state">
            {PREVIEW.map((p) => (
              <button
                key={p}
                type="button"
                role="radio"
                aria-checked={preview === p}
                className={preview === p ? 'on' : ''}
                onClick={() => setPreview(p)}
              >
                {PRESENCE_TEXT[p]}
              </button>
            ))}
          </div>
        </div>
        <div className="bot-builder-who">
          <label className="small">
            Name
            <input
              aria-label="Name"
              placeholder={suggestion}
              value={name}
              maxLength={40}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="small">
            Job title
            <input
              aria-label="Job title"
              placeholder="In your words, e.g. Head of research (optional)"
              value={title}
              maxLength={60}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
        </div>
      </div>

      <div className="small bot-builder-label">Role (sets its tools)</div>
      <div className="role-pick" role="radiogroup" aria-label="Role">
        {ROLES.map((r) => (
          <button
            key={r}
            type="button"
            role="radio"
            aria-checked={role === r}
            className={`role-option ${role === r ? 'on' : ''}`}
            onClick={() => setRole(r)}
          >
            <strong>{ROLE[r].label}</strong>
            <span className="muted small">{ROLE[r].about}</span>
          </button>
        ))}
      </div>

      <label className="small">
        Character
        <textarea
          aria-label="Personality"
          rows={2}
          placeholder={PERSONA[role]}
          value={persona}
          maxLength={600}
          onChange={(e) => setPersona(e.target.value)}
        />
      </label>

      <details className="bot-builder-more">
        <summary>
          Expert profile
          <span className="muted small">
            {expertise ? ` · ${expertise.field}` : ' · optional: make it an expert of a field'}
          </span>
        </summary>
        <ExpertiseEditor draft={draft} onChange={setDraft} />
      </details>

      <details className="bot-builder-more">
        <summary>
          How it works
          <span className="muted small"> · instructions, model, autonomy</span>
        </summary>
        <label className="small">
          Standing instructions
          <textarea
            rows={3}
            value={instructions}
            maxLength={4000}
            placeholder="What it follows in every chat, e.g. Always answer in German. Cite every number."
            onChange={(e) => setInstructions(e.target.value)}
          />
        </label>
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
        <label className="check">
          <input
            type="checkbox"
            checked={autonomous}
            onChange={(e) => setAutonomous(e.target.checked)}
          />
          <span>
            <strong>Autonomous</strong>
            <small className="muted">
              Fetches web access and tool servers without asking. Keys, costs and anything that
              fails a check always ask you.
            </small>
          </span>
        </label>
      </details>

      {error && (
        <p className="small tone-bad" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="btn-primary" disabled={busy}>
          <Icon name="userPlus" /> Add {shown}
        </button>
        <span className="muted small">
          It equips itself for its field before its first job, when it has a computer.
        </span>
      </div>
    </form>
  );
}
