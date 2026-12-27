import { useEffect, useState } from 'react';
import type { ChatCard, ContractCheck } from '@reality/schemas';
import { BotFigure } from '../bots/BotFigure.tsx';
import { ROLE } from '../bots/BotAvatar.tsx';
import { ExpertiseView } from '../bots/ExpertiseView.tsx';
import { Icon } from '../ui/Icon.tsx';

type TeamCard = Extract<ChatCard, { kind: 'team' }>;
type ContractCard = Extract<ChatCard, { kind: 'contract' }>;

function checkText(c: ContractCheck): string {
  switch (c.type) {
    case 'command':
      return `\`${c.command}\` succeeds on its computer`;
    case 'file':
      return `${c.path} exists${c.contains ? ` with "${c.contains}"` : ''}`;
    case 'task':
      return 'a Reality task passes independent verification';
    case 'part':
      return 'its parts are proven and in the sketch';
    case 'research':
      return 'sources linked, numbers confirmed by a second source';
    case 'review':
      return 'you accept it';
  }
}

const budget = (min: number) => (min < 60 ? `${min} min` : `${Math.round((min / 60) * 10) / 10} h`);

type Brief = NonNullable<TeamCard['brief']>;

/** A criterion of the brief in words: "apogee_m 700–900". */
function range(c: Brief['done'][number]): string {
  if (c.target !== undefined)
    return `= ${c.target}${c.tolerancePercent !== undefined ? ` ± ${c.tolerancePercent} %` : ''}`;
  if (c.min !== undefined && c.max !== undefined) return `${c.min}–${c.max}`;
  return c.min !== undefined ? `≥ ${c.min}` : `≤ ${String(c.max)}`;
}

/** The project brief: what the work is for and when it is done; hiring the team confirms it. */
function BriefView({ brief }: { brief: Brief }) {
  return (
    <div className="team-brief small">
      <div>
        <strong>Project brief</strong> <span className="muted">{brief.purpose}</span>
      </div>
      <dl className="team-terms">
        <dt>Done when</dt>
        <dd>
          {brief.done.length === 0 && 'Every job passed its own check'}
          <ul className="plain">
            {brief.done.map((c) => (
              <li key={c.field}>
                {c.note}{' '}
                <span className="muted">
                  ({c.field} {range(c)})
                </span>
              </li>
            ))}
          </ul>
        </dd>
        {brief.limits.length > 0 && (
          <>
            <dt>Limits</dt>
            <dd>{brief.limits.join('; ')}</dd>
          </>
        )}
        {brief.assumptions.length > 0 && (
          <>
            <dt>Assumed</dt>
            <dd>{brief.assumptions.join('; ')}</dd>
          </>
        )}
      </dl>
    </div>
  );
}

/** The lead's proposal: who it wants to hire, for what, and how each job is checked. */
export function TeamProposal({
  card,
  busy,
  onAnswer,
}: {
  card: TeamCard;
  busy: boolean;
  onAnswer: (answer: string) => void;
}) {
  return (
    <div className={`chat-card team ${card.status}`}>
      <div className="chat-card-head">
        <Icon name="user" size={15} />
        <strong>
          {card.status === 'open'
            ? 'Proposed team'
            : card.status === 'hired'
              ? 'Team hired'
              : 'Team not hired'}
        </strong>
        <span className="muted small">{card.goal}</span>
      </div>
      {card.brief && <BriefView brief={card.brief} />}
      <ul className="plain team-members">
        {card.members.map((m) => (
          <li key={m.name}>
            <BotFigure name={m.name} size={44} title={m.name} />
            <div className="team-member-body">
              <div>
                <strong>{m.name}</strong>{' '}
                <span className="muted small">
                  {ROLE[m.role].label}
                  {m.reuseBotId ? ' · hired again' : ' · new'} · {budget(m.budgetMinutes)}
                </span>
              </div>
              {m.expertise && <ExpertiseView expertise={m.expertise} name={m.name} />}
              <p className="small">{m.mission}</p>
              <dl className="team-terms small">
                <dt>Delivers</dt>
                <dd>{m.deliverable}</dd>
                <dt>Done when</dt>
                <dd>{checkText(m.check)}</dd>
                {m.after && m.after.length > 0 && (
                  <>
                    <dt>After</dt>
                    <dd>{m.after.join(', ')}</dd>
                  </>
                )}
                {m.domains.length > 0 && (
                  <>
                    <dt>Web</dt>
                    <dd>{m.domains.join(', ')}</dd>
                  </>
                )}
                {m.setup && (
                  <>
                    <dt>Setup</dt>
                    <dd>
                      <code>{m.setup}</code>
                    </dd>
                  </>
                )}
              </dl>
            </div>
          </li>
        ))}
      </ul>
      {card.status === 'open' && (
        <div className="row">
          <button className="btn-primary" disabled={busy} onClick={() => onAnswer('Hire')}>
            {card.brief ? 'Hire team and confirm the brief' : 'Hire team'}
          </button>
          <button disabled={busy} onClick={() => onAnswer('Decline')}>
            Not now
          </button>
          <span className="muted small">
            Each job is checked by code; nobody declares their own work done.
          </span>
        </div>
      )}
    </div>
  );
}

type EquipmentCard = Extract<ChatCard, { kind: 'equipment' }>;

/**
 * What a bot asks for at once after equipping itself: domains its computer would reach and tool
 * servers it would call. Each is ticked on its own; nothing is allowed without a tick.
 */
export function EquipmentRequest({
  card,
  busy,
  onAnswer,
}: {
  card: EquipmentCard;
  busy: boolean;
  onAnswer: (answer: string) => void;
}) {
  const [picked, setPicked] = useState<string[]>(() => card.items.map((i) => i.id));
  const open = card.status === 'open';
  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <div className={`chat-card equipment ${card.status}`}>
      <div className="chat-card-head">
        <Icon name="lock" size={15} />
        <strong>{open ? `${card.botName} asks for` : `${card.botName}'s request`}</strong>
        <span className="muted small">
          {open
            ? 'What reaches beyond its own computer. Everything else it fetched was checked and tested by code.'
            : `${card.approved?.length ?? 0} of ${card.items.length} allowed`}
        </span>
      </div>
      <ul className="plain equipment-items">
        {card.items.map((i) => {
          const allowed = card.approved?.includes(i.id);
          return (
            <li key={i.id}>
              <label className="equipment-item">
                {open ? (
                  <input
                    type="checkbox"
                    checked={picked.includes(i.id)}
                    onChange={() => toggle(i.id)}
                    disabled={busy}
                  />
                ) : (
                  <Icon name={allowed ? 'check' : 'x'} size={14} />
                )}
                <span>
                  <strong>{i.name}</strong>{' '}
                  <span className="muted small">
                    {i.kind === 'domain' ? 'web access' : 'tool server'}
                  </span>
                  <br />
                  <span className="small">{i.why}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {open && (
        <div className="row">
          <button
            className="btn-primary"
            disabled={busy || picked.length === 0}
            onClick={() => onAnswer(`Approve: ${picked.join('|')}`)}
          >
            Allow {picked.length === card.items.length ? 'all' : `${picked.length}`}
          </button>
          <button disabled={busy} onClick={() => onAnswer('Decline')}>
            None
          </button>
          <span className="muted small">
            A tool server still gets its own card if its inspection finds anything to judge.
          </span>
        </div>
      )}
    </div>
  );
}

/** Minutes or hours until the deadline, refreshed every half minute. */
function TimeLeft({ deadline }: { deadline: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const left = Math.round((Date.parse(deadline) - now) / 60_000);
  return (
    <span className="muted small">
      {left > 0 ? `${left < 60 ? `${left} min` : `${Math.round(left / 60)} h`} left` : 'due'}
    </span>
  );
}

const STATUS: Record<ContractCard['status'], [string, string]> = {
  active: ['Working', 'info'],
  review: ['For your review', 'warn'],
  met: ['Met', 'ok'],
  failed: ['Failed', 'bad'],
  released: ['Released', 'neutral'],
};

/** A specialist's contract and what code decided about it. */
export function ContractView({
  card,
  busy,
  onAnswer,
}: {
  card: ContractCard;
  busy: boolean;
  onAnswer: (answer: string) => void;
}) {
  const [label, tone] = STATUS[card.status];
  const head = (
    <>
      <Icon name="file" size={15} />
      <strong>Contract · {card.botName}</strong>
      <span className={`pill tone-${tone}`}>{label}</span>
      {card.status === 'active' && <TimeLeft deadline={card.deadline} />}
    </>
  );
  const body = (
    <>
      <p className="small">{card.deliverable}</p>
      <p className="muted small">Done when {card.check}.</p>
      {card.after && card.after.length > 0 && (
        <p className="muted small">Builds on {card.after.join(', ')}: starts once that is met.</p>
      )}
      {card.evidence && <p className={`small contract-evidence tone-${tone}`}>{card.evidence}</p>}
      {card.review && (
        <details className="self-review" open={!card.review.passed}>
          <summary className="small">
            Independent review, round {card.review.round}:{' '}
            {card.review.passed ? 'no faults' : `${card.review.faults.length} to fix`}
          </summary>
          {card.review.faults.length > 0 && (
            <ul className="plain lessons small">
              {card.review.faults.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
        </details>
      )}
      {card.selfReview && (
        <details className="self-review" open={card.status === 'review'}>
          <summary className="small">{card.botName}&rsquo;s own review</summary>
          <p className="small">{card.selfReview}</p>
        </details>
      )}
    </>
  );
  // A contract that waits for the person's verdict stays open; every other one is a
  // slim, expandable row, so the chat reads as conversation, not as a card wall.
  if (card.status === 'review') {
    return (
      <div className={`chat-card contract ${card.status}`}>
        <div className="chat-card-head">{head}</div>
        {body}
        <div className="row">
          <button className="btn-primary" disabled={busy} onClick={() => onAnswer('Accept')}>
            Accept
          </button>
          <button disabled={busy} onClick={() => onAnswer('Reject')}>
            Reject
          </button>
        </div>
      </div>
    );
  }
  return (
    <details className={`chat-card contract slim ${card.status}`}>
      <summary className="chat-card-head">{head}</summary>
      {body}
    </details>
  );
}
