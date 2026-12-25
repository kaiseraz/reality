import { useState } from 'react';
import type { ChatCard } from '@reality/schemas';
import { Icon } from '../ui/Icon.tsx';

type Sketch = Extract<ChatCard, { kind: 'sketch' }>;

/** What a sketch comes to, in one line: 46 slots · 57 interfaces · at most 35.1 kg · 3.38 m tall. */
export function sketchLine(s: Pick<Sketch, 'slots' | 'interfaces' | 'massG' | 'sizeMm'>): string {
  const kg = s.massG >= 1000 ? `${(s.massG / 1000).toFixed(1)} kg` : `${Math.round(s.massG)} g`;
  const tall = s.sizeMm[2] ?? 0;
  const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
  return [
    many(s.slots, 'slot'),
    many(s.interfaces, 'interface'),
    `at most ${kg}`,
    tall >= 1000 ? `${(tall / 1000).toFixed(2)} m tall` : `${Math.round(tall)} mm tall`,
  ].join(' · ');
}

/** Yes, or what should be different: the same two answers in the chat and on the lab page. */
export function SketchDecision({
  busy,
  onApprove,
  onChange,
}: {
  busy: boolean;
  onApprove: () => void;
  onChange: (what: string) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const what = text?.trim() ?? '';
  if (text === null)
    return (
      <div className="row">
        <button className="btn-primary" disabled={busy} onClick={onApprove}>
          Looks right
        </button>
        <button disabled={busy} onClick={() => setText('')}>
          Change something
        </button>
      </div>
    );
  return (
    <form
      className="row sketch-change"
      onSubmit={(e) => {
        e.preventDefault();
        if (what) onChange(what);
      }}
    >
      <input
        autoFocus
        aria-label="What should be different"
        placeholder="What should be different?"
        maxLength={1000}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button className="btn-primary" disabled={busy || !what}>
        Send
      </button>
      <button type="button" onClick={() => setText(null)}>
        Back
      </button>
    </form>
  );
}

const HEAD: Record<Sketch['status'], string> = {
  open: 'Is this sketch right?',
  approved: 'Sketch approved',
  changes: 'Sketch: changes asked for',
  replaced: 'Sketch, replaced by a newer one',
};

/** The sketch of what the team will build; nobody builds before the person says it is right. */
export function SketchCard({
  card,
  busy,
  onAnswer,
}: {
  card: Sketch;
  busy: boolean;
  onAnswer: (answer: string) => void;
}) {
  return (
    <div className={`chat-card sketch ${card.status}`}>
      <div className="chat-card-head">
        <Icon name="flask" size={15} />
        <strong className="grow">{HEAD[card.status]}</strong>
        <a className="muted" href="#/lab">
          see it in 3D
        </a>
      </div>
      <p>
        <strong>{card.title}</strong>{' '}
        <span className="muted small">
          version {card.version} · {sketchLine(card)}
        </span>
      </p>
      {card.note && <p className="small">{card.note}</p>}
      <p className="muted small">
        {card.checks} checks passed: nothing overlaps, everything joins.
      </p>
      {card.status === 'open' && (
        <SketchDecision busy={busy} onApprove={() => onAnswer('Approve')} onChange={onAnswer} />
      )}
    </div>
  );
}
