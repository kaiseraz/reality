import { useEffect, useState } from 'react';
import type { LabCard } from '@reality/schemas';
import { api } from '../api.ts';
import { BenchView } from '../chat/BenchView.tsx';
import { Icon } from '../ui/Icon.tsx';
import { LabView } from './LabView.tsx';

/**
 * A result another engine made, on the bench: the first time it is opened its files are read onto
 * a provebench bench (parts, stack, checks of its own), and from then on it opens straight away.
 * Reading takes as long as building the model does — up to a minute for a board — so while it
 * runs the result says so plainly, with its own files there to take away. If the bench cannot
 * read it, it stays as its engine reported it, with the reason.
 */

/** One read per result for the life of the page: opening it again never reads it twice. */
const reads = new Map<string, Promise<unknown>>();

const readOnce = (taskId: string): Promise<unknown> => {
  const already = reads.get(taskId);
  if (already) return already;
  const work = api.adoptBench(taskId).catch((e: unknown) => {
    reads.delete(taskId);
    throw e;
  });
  reads.set(taskId, work);
  return work;
};

export function AdoptedBench({ taskId, card }: { taskId: string; card: LabCard }) {
  const [state, setState] = useState<'reading' | 'ready' | 'cannot'>('reading');
  const [why, setWhy] = useState('');

  // Each result has a component of its own (keyed by its task), so this runs once per result.
  useEffect(() => {
    let alive = true;
    readOnce(taskId)
      .then(() => alive && setState('ready'))
      .catch((e: unknown) => {
        if (!alive) return;
        setWhy(e instanceof Error ? e.message : String(e));
        setState('cannot');
      });
    return () => {
      alive = false;
    };
  }, [taskId]);

  if (state === 'ready')
    return <BenchView src={`/api/tasks/${taskId}/bench/adopted/`} panel look="light" />;
  if (state === 'reading')
    return (
      <div className="lab-reading">
        <Icon name="flask" />
        <b>{card.title} is going onto the bench</b>
        <p>
          Its parts are built from the files it left, and every number is measured here, twice. That
          takes about a minute the first time; afterwards it opens at once.
        </p>
        <span className="lab-reading-bar" />
      </div>
    );
  return (
    <div className="lab-adopting">
      <p className="callout tone-bad">
        <Icon name="alert" />
        <span>The bench cannot read this result: {why}</span>
      </p>
      <LabView card={card} large />
    </div>
  );
}
