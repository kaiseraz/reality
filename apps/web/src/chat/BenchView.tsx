import { useEffect, useRef } from 'react';
import { ProvebenchViewer } from '@provebench/viewer';
import type { ChatBench } from '@reality/schemas';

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
export function BenchView({ bench, panel }: { bench: ChatBench; panel: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const src = benchSrc(bench);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const viewer = new ProvebenchViewer(el, { src, panel });
    return () => viewer.dispose();
  }, [src, panel]);
  return <div ref={host} className="bench-view" />;
}
