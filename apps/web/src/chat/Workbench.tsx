import { useCallback, useEffect, useRef, useState } from 'react';
import type { BotView, ChatState } from '@reality/schemas';
import { api, type Mission } from '../api.ts';
import { MissionPanel } from '../missions/MissionPanel.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Card } from './Cards.tsx';
import { ComputersOverview } from './ComputersOverview.tsx';
import { FolderPanel } from './FolderPanel.tsx';
import { FilesPanel } from './ProjectFolder.tsx';
import { VisualPanel, type Visual, type VisualFocus } from './VisualPanel.tsx';

type Tab = 'mission' | 'computers' | 'folder' | 'visuals' | 'files' | 'results';

// v2: the work takes most of the window now, like a viewer beside a narrow chat.
const WIDTH_KEY = 'reality.workbench.width.v2';
/** The chat beside it stays at least this wide; the rest the workbench may take. */
const CHAT_MIN = 300;
const clampWidth = (w: number) => {
  // Where the chat starts: right of the sidebar, open or folded.
  const left = document.querySelector('.chat-main')?.getBoundingClientRect().left ?? 0;
  const most = Math.max(360, window.innerWidth - left - CHAT_MIN);
  return Math.round(Math.max(320, Math.min(w, most)));
};

/** The workbench's width, set by dragging its left edge and remembered. */
function useWidth(): [number, (e: React.PointerEvent) => void] {
  const [width, setWidth] = useState(() => {
    let saved: number;
    try {
      saved = Number(localStorage.getItem(WIDTH_KEY)) || 0;
    } catch {
      saved = 0;
    }
    return clampWidth(saved || window.innerWidth * 0.58);
  });
  const start = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = clampWidth(width);
    let last = w0;
    const move = (ev: PointerEvent) => {
      last = clampWidth(w0 + (x0 - ev.clientX));
      setWidth(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      try {
        localStorage.setItem(WIDTH_KEY, String(last));
      } catch {
        // Storage unavailable: the width lasts for this page only.
      }
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  // A smaller window keeps the chat in view: the width shrinks with it, the saved one stays.
  const [, setWindowWidth] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return [clampWidth(width), start];
}

/**
 * The workbench beside the chat, reduced to what the person watches: the bots'
 * computers, live. Mission chats get a mission tab; a plan still opens for
 * approval in the chat itself. Once there are checked results they get a tab too,
 * since the chat keeps only decisions: the 3D views, checks and files live there. What a bot
 * draws for the person gets one as well, and that one does come to the front.
 */
const noop = () => undefined;

export function Workbench({
  state,
  team,
  header,
  focusVisual = null,
  focusComputers = null,
  focusFolder = null,
  onFolderChange = noop,
  maximized = false,
  onMaximize = noop,
  onClose,
}: {
  state: ChatState;
  team: BotView[];
  header?: React.ReactNode;
  /** The message of a visual to bring to the front. */
  focusVisual?: VisualFocus | null;
  /** The job whose screens come to the front, once per job; the newer of the two wins. */
  focusComputers?: { job: string } | null;
  /** The knowledge folder was asked for. */
  focusFolder?: object | null;
  onFolderChange?: () => void;
  /** Filling the window: the chat and the sidebar step aside. */
  maximized?: boolean;
  onMaximize?: (max: boolean) => void;
  onClose?: () => void;
}) {
  // A tab chosen by hand holds until the next visual, or the screens of a new job, ask to be seen.
  const front = focusFolder ?? focusComputers ?? focusVisual;
  const [pick, setPick] = useState<{ tab: Tab; under: typeof front }>({
    tab: 'computers',
    under: null,
  });
  const tab =
    pick.under === front
      ? pick.tab
      : focusFolder
        ? 'folder'
        : focusComputers
          ? 'computers'
          : 'visuals';
  const setTab = (t: Tab) => setPick({ tab: t, under: front });
  const [width, startResize] = useWidth();
  const [mission, setMission] = useState<Mission | null>(null);
  const messageCount = state.messages.length;
  // Newest first; the computers stay in front, a new result does not pull the view away.
  const results = state.messages
    .flatMap((m) => (m.role === 'card' && m.card ? [{ id: m.id, card: m.card }] : []))
    .filter(
      (r) =>
        r.card.kind === 'lab' ||
        r.card.kind === 'result' ||
        // A contract someone looked at: the specialist itself, or an independent senior.
        (r.card.kind === 'contract' && Boolean(r.card.review ?? r.card.selfReview)),
    )
    .reverse();
  const visuals: Visual[] = state.messages.flatMap((m) =>
    m.role === 'card' && m.card?.kind === 'visual'
      ? [
          {
            id: m.id,
            botName: team.find((b) => b.id === m.botId)?.name ?? 'A bot',
            card: m.card,
          },
        ]
      : [],
  );
  // The newest card says when the folder changed.
  const folder = state.messages.findLast((m) => m.card?.kind === 'folder')?.id;
  const tabs: Tab[] = [
    ...(mission ? (['mission'] as const) : []),
    'computers',
    ...(folder ? (['folder'] as const) : []),
    ...(visuals.length > 0 ? (['visuals'] as const) : []),
    ...(state.hostFolder ? (['files'] as const) : []),
    ...(results.length > 0 ? (['results'] as const) : []),
  ];
  const loadMission = useCallback(() => {
    api
      .chatMission(state.id)
      .then((m) => {
        setMission(m);
        // A mission chat opens on its mission tab the first time.
        if (m && !seenMission.current) {
          seenMission.current = true;
          setPick({ tab: 'mission', under: null });
        }
      })
      .catch(() => setMission(null));
  }, [state.id]);
  const seenMission = useRef(false);
  useEffect(() => {
    loadMission();
  }, [loadMission, messageCount]);

  return (
    <aside
      className={`chat-side workbench ${maximized ? 'maximized' : ''}`}
      aria-label="Workbench"
      style={maximized ? undefined : { width }}
    >
      {!maximized && (
        <div
          className="workbench-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Drag to resize the workbench"
          onPointerDown={startResize}
        />
      )}
      {header}
      <div className="bench-bar">
        {tabs.length > 1 && (
          <div className="seg" role="tablist" aria-label="Workbench">
            {tabs.map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                className={tab === t ? 'on' : ''}
                onClick={() => setTab(t)}
              >
                {t === 'mission'
                  ? 'Mission'
                  : t === 'computers'
                    ? state.benches?.length
                      ? 'Computers & lab'
                      : 'Computers'
                    : t === 'folder'
                      ? 'Knowledge'
                      : t === 'files'
                        ? 'Files'
                        : t === 'visuals'
                          ? `Visuals (${new Set(visuals.map((v) => v.card.title)).size})`
                          : `Checks (${results.length})`}
              </button>
            ))}
          </div>
        )}
        <span className="grow" />
        <button
          type="button"
          className="btn-ghost btn-icon bench-size"
          aria-pressed={maximized}
          aria-label={maximized ? 'Back beside the chat' : 'Maximize the workbench'}
          title={maximized ? 'Back beside the chat' : 'Maximize: fill the window'}
          onClick={() => onMaximize(!maximized)}
        >
          <Icon name={maximized ? 'minimize' : 'maximize'} size={16} />
        </button>
        {onClose && (
          <button
            type="button"
            className="btn-ghost btn-icon bench-size"
            aria-label="Close the workbench"
            title="Close the workbench"
            onClick={onClose}
          >
            <Icon name="x" size={16} />
          </button>
        )}
      </div>

      {tab === 'mission' && mission && <MissionPanel mission={mission} onChange={loadMission} />}

      {tab === 'computers' && (
        <ComputersOverview
          team={team}
          presence={state.presence}
          chatId={state.id}
          benches={state.benches ?? []}
        />
      )}

      {tab === 'folder' && <FolderPanel chatId={state.id} stamp={folder ?? 0} />}

      {tab === 'visuals' && <VisualPanel visuals={visuals} focus={focusVisual} />}

      {tab === 'files' && <FilesPanel chatId={state.id} onChange={onFolderChange} />}

      {tab === 'results' && (
        <div className="workbench-results">
          {results.map((r) => (
            <Card key={r.id} card={r.card} busy={false} onPlan={noop} onAnswer={noop} />
          ))}
        </div>
      )}
    </aside>
  );
}
