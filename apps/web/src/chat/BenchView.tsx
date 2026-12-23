import { useEffect, useRef } from 'react';
import { ProvebenchViewer } from '@provebench/viewer';
import type { ChatBench } from '@reality/schemas';
import { useResolvedTheme } from '../ui/hooks.ts';

/** Where a bench's bundle is served, file by file: live while it works, then as stored. */
export const benchSrc = (b: Pick<ChatBench, 'taskId'>) => `/api/tasks/${b.taskId}/bench/simulate/`;

/** A bench at work or done: running while the task runs, else how it ended. */
export const benchState = (b: Pick<ChatBench, 'status'>): 'working' | 'done' | 'failed' =>
  b.status === 'completed'
    ? 'done'
    : b.status === 'failed' || b.status === 'cancelled'
      ? 'failed'
      : 'working';

/**
 * A lab bench in 3D, the provebench viewer: the parts, boards and results a bot builds, set in
 * place as it works, every number with both of its measurements. `panel` adds the side panel with
 * the checks and parts (the big window); the wall shows the model alone.
 */
export function BenchView({
  src,
  panel,
  look,
}: {
  src: string;
  panel: boolean;
  /** 'light' is provebench's own white bench; left out, it follows the app's theme. */
  look?: 'light' | 'dark';
}) {
  const host = useRef<HTMLDivElement>(null);
  const appTheme = useResolvedTheme();
  const theme = look ?? appTheme;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const viewer = new ProvebenchViewer(el, { src, panel, theme });
    return () => viewer.dispose();
  }, [src, panel, theme]);
  return <div ref={host} className="bench-view" />;
}
