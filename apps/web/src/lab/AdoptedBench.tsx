import { useEffect, useState } from 'react';
import type { LabCard } from '@reality/schemas';
import { api } from '../api.ts';
import { BenchView } from '../chat/BenchView.tsx';
import { Icon } from '../ui/Icon.tsx';
import { LabView } from './LabView.tsx';

/**
 * A result another engine made, on the bench: the first time it is opened its files are read onto
 * a provebench bench (parts, stack, checks of its own), and from then on it opens straight away.
 * While that happens the result is shown as its engine reported it; if the bench cannot read it,
 * that stays, with the reason.
 */
export function AdoptedBench({ taskId, card }: { taskId: string; card: LabCard }) {
  const [state, setState] = useState<'reading' | 'ready' | 'cannot'>('reading');
  const [why, setWhy] = useState('');

  // Each result has a component of its own (keyed by its task), so this runs once per result.
  useEffect(() => {
    let alive = true;
    api
      .adoptBench(taskId)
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
  return (
    <div className="lab-adopting">
      <p className={`callout ${state === 'cannot' ? 'tone-bad' : ''}`}>
        <Icon name={state === 'cannot' ? 'alert' : 'flask'} />
        <span>
          {state === 'reading'
            ? 'Reading this result onto the bench: its parts and its checks, measured here.'
            : `The bench cannot read this result: ${why}`}
        </span>
      </p>
      <LabView card={card} large />
    </div>
  );
}
