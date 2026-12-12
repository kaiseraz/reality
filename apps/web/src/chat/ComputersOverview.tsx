import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BotView, Presence } from '@reality/schemas';
import { api } from '../api.ts';
import { BotAvatar } from '../bots/BotAvatar.tsx';
import { Icon } from '../ui/Icon.tsx';
import { ComputerPanel } from './ComputerPanel.tsx';

/** A bot mid-turn: anything a live turn sets except the end states. */
const BUSY: Presence[] = ['working', 'searching', 'reading', 'thinking', 'talking'];

/** The bots' screens are 1280 × 1024. */
const SCREEN_RATIO = 1024 / 1280;
const GAP = 12;
/** The name line under each screen. */
const FOOT = 38;

/**
 * How the wall of screens fills its space: every screen at once, as large as they can be, never
 * more than fits. Tries each number of columns and keeps the one with the widest screens.
 */
export function wallLayout(
  count: number,
  width: number,
  height: number,
): { cols: number; tileWidth: number } {
  let best = { cols: 1, tileWidth: 0 };
  for (let cols = 1; cols <= Math.max(1, count); cols++) {
    const rows = Math.ceil(count / cols);
    const byWidth = (width - GAP * (cols - 1)) / cols;
    const byHeight = ((height - GAP * (rows - 1)) / rows - FOOT) / SCREEN_RATIO;
    const tileWidth = Math.floor(Math.min(byWidth, byHeight));
    if (tileWidth > best.tileWidth) best = { cols, tileWidth };
  }
  return best;
}

/** The size of an element, kept current. */
function useSize<T extends HTMLElement>(): [(el: T | null) => void, { w: number; h: number }] {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const o = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize((s) =>
        Math.round(s.w) === Math.round(width) && Math.round(s.h) === Math.round(height)
          ? s
          : { w: width, h: height },
      );
    });
    o.observe(el);
    observer.current = o;
  }, []);
  return [ref, size];
}

/**
 * This chat's computers: every bot's screen side by side, all at once, as large as the panel
 * allows. A click makes one big, the same plain tile with its live desktop in it, and a computer
 * picked that way starts itself. The grid button or Escape goes back to the wall.
 */
export function ComputersOverview({
  team,
  presence,
  chatId,
}: {
  team: BotView[];
  presence: Record<string, { state: Presence; activity: string }>;
  chatId?: string;
}) {
  const [fresh, setFresh] = useState<BotView[]>([]);
  const [running, setRunning] = useState<string[]>([]);
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(true);
  const [waking, setWaking] = useState<string[]>([]);
  // The window bar of the big screen, where its live buttons go.
  const [actions, setActions] = useState<HTMLSpanElement | null>(null);
  const [wallRef, wallSize] = useSize<HTMLDivElement>();
  // Last auto-start attempt per bot, so a stopped machine is retried at most rarely.
  const startAttempt = useRef(new Map<string, number>());

  const busyOf = (b: BotView) => BUSY.includes(presence[b.id]?.state ?? 'idle');

  const load = useCallback(() => {
    api
      .bots()
      .then((b) => {
        if (Array.isArray(b)) setFresh(b);
      })
      .catch(() => undefined);
    api
      .computers()
      .then((c) => {
        setRunning(c.running);
        setTick((t) => t + 1);
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    // Small screens need to move while someone watches them.
    const frames = setInterval(() => setTick((n) => n + 1), 2000);
    return () => {
      clearInterval(t);
      clearInterval(frames);
    };
  }, [load]);

  // Strictly this chat's bots — never the whole fleet.
  const ordered = useMemo(() => {
    const byId = new Map(fresh.map((b) => [b.id, b]));
    return team.map((b) => byId.get(b.id) ?? b);
  }, [team, fresh]);

  const picked = selected ? ordered.find((b) => b.id === selected) : undefined;
  const shown = picked ?? ordered[0];

  // One bot alone has nothing to compare with: its screen is simply big.
  const wall = showAll && ordered.length > 1;

  // Escape goes back from one big screen to all of them.
  useEffect(() => {
    if (wall) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.vnc-overlay')) setShowAll(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wall]);

  const startOne = (b: BotView) => {
    startAttempt.current.set(b.id, Date.now());
    setWaking((w) => (w.includes(b.id) ? w : [...w, b.id]));
    api
      .startComputer(b.id)
      .catch(() => undefined)
      .finally(() => setWaking((w) => w.filter((x) => x !== b.id)));
  };

  // A computer starts itself only when its bot actually works (or the person
  // picked this bot's screen on purpose). Merely opening the panel must not boot
  // an idle lead machine that then sits on a start page.
  useEffect(() => {
    if (!shown || wall) return;
    if (running.includes(shown.id) || waking.includes(shown.id)) return;
    const shouldStart = busyOf(shown) || shown.id === selected;
    if (!shouldStart) return;
    if (Date.now() - (startAttempt.current.get(shown.id) ?? 0) < 20_000) return;
    startOne(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown?.id, running, selected, wall]);

  if (ordered.length === 0) return <p className="muted">No computers in this chat yet.</p>;
  if (!shown) return null;

  const stateOf = (b: BotView) => {
    const on = running.includes(b.id);
    const busy = busyOf(b);
    const needsYou = presence[b.id]?.state === 'waiting';
    return {
      on,
      busy,
      needsYou,
      tone: needsYou ? 'tone-warn' : busy ? 'tone-info live' : on ? 'tone-ok' : 'tone-neutral',
      off: waking.includes(b.id)
        ? 'Starting…'
        : busy
          ? `working: ${presence[b.id]?.activity || 'on it'}`
          : needsYou
            ? 'Waiting for you'
            : 'Computer off',
    };
  };

  const thumb = (b: BotView) => (
    <img
      src={`/api/bots/${b.id}/computer/thumb?t=${tick}`}
      alt={`${b.name}'s screen`}
      onError={(e) => (e.currentTarget.style.visibility = 'hidden')}
      onLoad={(e) => (e.currentTarget.style.visibility = 'visible')}
    />
  );

  // Only computers that are on (or waking, or whose bot works or waits) take a screen on the wall;
  // the others wait below as small chips instead of large empty tiles.
  const active = (b: BotView) => {
    const st = stateOf(b);
    return st.on || st.busy || st.needsYou || waking.includes(b.id);
  };
  const tiles = ordered.filter(active);
  const resting = ordered.filter((b) => !active(b));
  const wallNow = wall && tiles.length > 1;
  const one = (wallNow ? undefined : (picked ?? tiles[0])) ?? shown;

  // Measured: every screen (or the one picked) as large as the panel allows, never scrolling.
  const count = wallNow ? tiles.length : 1;
  const fit = wallSize.w > 0 && wallSize.h > 0 ? wallLayout(count, wallSize.w, wallSize.h) : null;

  /** The window bar over a screen: who, what it does now, and (big) what you can do. */
  const bar = (b: BotView, isBig: boolean) => {
    const st = stateOf(b);
    const act = st.busy
      ? presence[b.id]?.activity || 'working'
      : st.needsYou
        ? 'waiting for you'
        : waking.includes(b.id)
          ? 'starting…'
          : st.on
            ? 'idle'
            : 'off';
    return (
      <span className="pc-bar">
        {isBig && ordered.length > 1 && (
          <span
            role="button"
            tabIndex={0}
            className="pc-bar-back"
            onClick={() => setShowAll(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') setShowAll(true);
            }}
            title="All screens (Esc)"
            aria-label="All screens"
          >
            <Icon name="panel" size={14} />
          </span>
        )}
        <span className={`dot ${st.tone}`} />
        <strong className="pc-bar-name">{b.name}</strong>
        <span className="pc-bar-act" title={act}>
          {act}
        </span>
        {st.needsYou && <span className="pc-needs">needs you</span>}
        <span className="grow" />
        {isBig && <span ref={setActions} className="pc-bar-actions" />}
        {isBig && st.on && (
          <button
            type="button"
            className="btn-ghost small pc-bar-btn"
            onClick={() =>
              void api
                .stopComputer(b.id)
                .catch(() => undefined)
                .then(load)
            }
            title={`Turn ${b.name}'s computer off`}
            aria-label={`Turn ${b.name}'s computer off`}
          >
            <Icon name="power" size={13} />
          </button>
        )}
      </span>
    );
  };

  const restingRow =
    resting.length > 0 ? (
      <div className="pcs-resting" aria-label="Computers that are off">
        {resting.map((b) => (
          <button
            key={b.id}
            type="button"
            className="pcs-rest"
            onClick={() => {
              setSelected(b.id);
              setShowAll(false);
            }}
            title={`Start and watch ${b.name}'s computer`}
          >
            <BotAvatar bot={b} size={18} />
            <span>{b.name}</span>
            <span className="muted">off</span>
          </button>
        ))}
      </div>
    ) : null;

  const grid = (children: ReactNode) => (
    <div className="pcs-wrap">
      <div
        ref={wallRef}
        className={`pcs-grid ${fit ? 'fitted' : ''}`}
        style={fit ? { gridTemplateColumns: `repeat(${fit.cols}, ${fit.tileWidth}px)` } : undefined}
      >
        {children}
      </div>
      {restingRow}
    </div>
  );

  if (wallNow) {
    return grid(
      tiles.map((b) => {
        const st = stateOf(b);
        return (
          <button
            key={b.id}
            type="button"
            className={`pc-tile ${st.on ? 'on' : ''} ${st.busy ? 'busy' : ''} ${st.needsYou ? 'needs-you' : ''}`}
            onClick={() => {
              setSelected(b.id);
              setShowAll(false);
            }}
            title={`Watch ${b.name}'s computer`}
          >
            {bar(b, false)}
            <span className="pc-screen">
              {thumb(b)}
              {!st.on && (
                <span className="pc-off">
                  <BotAvatar bot={b} size={40} />
                  <span>{st.off}</span>
                </span>
              )}
            </span>
          </button>
        );
      }),
    );
  }

  // One computer big: the same window, with its live desktop in it.
  const s = stateOf(one);
  return grid(
    <div className={`pc-tile pc-big ${s.on ? 'on' : ''} ${s.needsYou ? 'needs-you' : ''}`}>
      {bar(one, true)}
      <span className="pc-screen">
        {thumb(one)}
        {s.on ? (
          <ComputerPanel
            key={one.id}
            bot={one}
            chatId={chatId}
            working={s.busy ? presence[one.id]?.activity : undefined}
            minimal
            actionsSlot={actions}
          />
        ) : (
          <span className="pc-off">
            <BotAvatar bot={one} size={56} />
            <span>{s.off}</span>
          </span>
        )}
      </span>
    </div>,
  );
}
