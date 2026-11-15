import { useEffect, useState } from 'react';
import type { RecentFolder } from '@reality/schemas';
import { api } from './api.ts';
import { FolderChooser } from './chat/ProjectFolder.tsx';
import { Icon } from './ui/Icon.tsx';

const KEY = 'reality.project';
export const nameOfPath = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The project the start screen works in last time, or null for a new one. */
export function rememberedProject(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function rememberProject(path: string | null): void {
  try {
    if (path) window.localStorage.setItem(KEY, path);
    else window.localStorage.removeItem(KEY);
  } catch {
    // Private window: the choice holds for this visit only.
  }
}

/**
 * Like Claude Code: the project is chosen before the first words. A recent folder, another
 * folder from this computer, or a new project (a folder named after the job, made when there
 * is something to put in it).
 */
export function ProjectPicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (path: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [recent, setRecent] = useState<RecentFolder[]>([]);

  useEffect(() => {
    let live = true;
    api
      .recentFolders()
      .then((r) => live && setRecent(r))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [open]);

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

  const pick = (path: string | null) => {
    setOpen(false);
    rememberProject(path);
    onChange(path);
  };

  return (
    <span className="project-picker">
      <button
        type="button"
        className="project-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        title={value ?? 'A new folder is made for this job in Documents/Reality'}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        <Icon name="folder" size={14} />
        <span className="project-chip-name">{value ? nameOfPath(value) : 'New project'}</span>
        <span className="project-chip-caret" aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <div className="project-menu" role="menu" onClick={(e) => e.stopPropagation()}>
          <span className="project-menu-head">Work in</span>
          <button
            role="menuitemradio"
            aria-checked={value === null}
            className={value === null ? 'selected' : ''}
            onClick={() => pick(null)}
          >
            <Icon name="plus" size={14} />
            <span className="project-menu-text">
              <span>New project</span>
              <span className="muted small">A folder named after the job</span>
            </span>
          </button>
          {recent.length > 0 && <span className="project-menu-head">Recent</span>}
          {recent.map((f) => (
            <button
              key={f.path}
              role="menuitemradio"
              aria-checked={value === f.path}
              className={value === f.path ? 'selected' : ''}
              disabled={!f.exists}
              title={f.exists ? f.path : `${f.path} is no longer there`}
              onClick={() => pick(f.path)}
            >
              <Icon name="folder" size={14} />
              <span className="project-menu-text">
                <span>{f.name}</span>
                <span className="muted small project-menu-path">{f.path}</span>
              </span>
            </button>
          ))}
          <span className="project-menu-sep" />
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setChoosing(true);
            }}
          >
            <Icon name="folder" size={14} />
            <span className="project-menu-text">
              <span>Open folder…</span>
              <span className="muted small">An existing project on this computer</span>
            </span>
          </button>
        </div>
      )}
      {choosing && (
        <FolderChooser
          heading="Open a project"
          note="The bots get a copy of what is in it and work on that copy. What they change comes back here; a file you changed yourself is never overwritten, and nothing is deleted."
          confirm={(path) => {
            pick(path);
            return Promise.resolve();
          }}
          onConfirmed={() => setChoosing(false)}
          onClose={() => setChoosing(false)}
        />
      )}
    </span>
  );
}
