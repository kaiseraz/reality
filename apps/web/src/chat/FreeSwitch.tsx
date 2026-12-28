import { useEffect, useState } from 'react';
import type { ChatState } from '@reality/schemas';
import { Icon } from '../ui/Icon.tsx';

const dollars = (usd: number) =>
  `$${Number.isInteger(usd) ? usd : usd.toFixed(2).replace(/^0\.00$/, usd > 0 ? '0.01' : '0')}`;
const START_LIMIT = '5';

/**
 * "Everything allowed" for this chat: the bots no longer ask for permission, up to a limit in
 * dollars that is set when it is switched on.
 */
export function FreeSwitch({
  free,
  onSet,
}: {
  free: ChatState['free'];
  /** Dollars to switch it on or change the limit, null to switch it off. */
  onSet: (limitUsd: number | null) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(START_LIMIT);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const amount = Number(limit.replace(',', '.'));
  const valid = limit.trim() !== '' && amount >= 0.1 && amount <= 1000;
  const reached = !!free && free.spentUsd >= free.limitUsd;
  const set = async (value: number | null) => {
    setBusy(true);
    try {
      await onSet(value);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="project-picker free-switch">
      <button
        type="button"
        className={`project-chip ${free ? (reached ? 'free-reached' : 'free-on') : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          free
            ? 'The bots do what the job needs without asking, up to the limit'
            : 'The bots ask before web access, installs, a team or a sketch'
        }
        onClick={(e) => {
          e.stopPropagation();
          setLimit(free ? String(free.limitUsd) : START_LIMIT);
          setOpen(!open);
        }}
      >
        <Icon name={free ? 'sparkle' : 'shield'} size={14} />
        <span className="project-chip-name">
          {free
            ? `${dollars(free.spentUsd)} of ${dollars(free.limitUsd)} · ${reached ? 'Limit reached' : 'All allowed'}`
            : 'Asks first'}
        </span>
        <span className="project-chip-caret" aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <div
          className="project-menu free-menu"
          role="dialog"
          aria-label="Allow everything"
          onClick={(e) => e.stopPropagation()}
        >
          <strong>Allow everything in this chat</strong>
          <p className="muted small">
            The bots open websites, install programs, hire a team and approve their sketch without
            asking you. You see everything here and can stop it any time.
          </p>
          <label className="free-limit">
            <span>Stop at</span>
            <span className="free-amount">
              $
              <input
                type="text"
                inputMode="decimal"
                aria-label="Limit in dollars"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  // The switch sits in the message form: Enter here must not send the message.
                  e.preventDefault();
                  if (valid && !busy) void set(amount);
                }}
              />
            </span>
          </label>
          <p className="muted small">
            Passwords, keys and payments stay with you. Programs with known security problems are
            never installed.
          </p>
          <div className="free-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={!valid || busy}
              onClick={() => void set(amount)}
            >
              {free ? 'Change limit' : 'Allow everything'}
            </button>
            {free && (
              <button type="button" disabled={busy} onClick={() => void set(null)}>
                Ask first again
              </button>
            )}
          </div>
        </div>
      )}
    </span>
  );
}
